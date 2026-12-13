using System.Diagnostics.Metrics;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Coglatas.Tests.Aq;

public sealed class AqSyntheticSubmissionQueueHostingTests
{
    [Theory]
    [InlineData("Test", true, "true", true)]
    [InlineData("test", true, "true", true)]
    [InlineData("Test", true, "false", false)]
    [InlineData("Test", true, null, false)]
    [InlineData("Test", false, "true", false)]
    [InlineData("Production", true, "true", false)]
    [InlineData("Development", true, "true", false)]
    [InlineData("Staging", true, "true", false)]
    public void OnlyExplicitTestFixtureFlagRegistersTheQueue(string environmentName,
        bool browserSmokeSeedEnabled, string? flag, bool expected)
    {
        var services = new ServiceCollection();
        var configuration = Configuration(flag);

        Assert.Same(services, AqSyntheticSubmissionQueueHosting.AddIfEnabled(services,
            environmentName, browserSmokeSeedEnabled, configuration));
        using var provider = services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });
        using var first = provider.CreateScope();
        using var second = provider.CreateScope();

        if (expected)
        {
            var registration = Assert.Single(services);
            Assert.Equal(typeof(IAqSyntheticSubmissionQueue), registration.ServiceType);
            Assert.Equal(ServiceLifetime.Singleton, registration.Lifetime);
            var queue = Assert.IsType<AqSyntheticSubmissionQueue>(
                first.ServiceProvider.GetRequiredService<IAqSyntheticSubmissionQueue>());
            Assert.Same(queue, second.ServiceProvider.GetRequiredService<IAqSyntheticSubmissionQueue>());
        }
        else
        {
            Assert.Empty(services);
            Assert.Null(first.ServiceProvider.GetService<IAqSyntheticSubmissionQueue>());
            Assert.Null(second.ServiceProvider.GetService<IAqSyntheticSubmissionQueue>());
        }
    }

    [Theory]
    [InlineData("Test", true)]
    [InlineData("Test", false)]
    [InlineData("Production", true)]
    public void ConflictingQueueBindingIsRejectedWithoutMutation(string environmentName, bool browserSmokeSeedEnabled)
    {
        var services = new ServiceCollection();
        services.AddSingleton<IAqSyntheticSubmissionQueue, AqSyntheticSubmissionQueue>();
        var existing = Assert.Single(services);

        Assert.Throws<InvalidOperationException>(() => AqSyntheticSubmissionQueueHosting.AddIfEnabled(
            services, environmentName, browserSmokeSeedEnabled, Configuration("true")));
        Assert.Same(existing, Assert.Single(services));
    }

    [Fact]
    public void InvalidQueueFlagCannotActivateAQueueOrChangeDisabledFixtureBehavior()
    {
        var services = new ServiceCollection();
        var configuration = Configuration("invalid");
        AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, "Production", true, configuration);
        AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, "Test", false, configuration);
        Assert.Empty(services);
        Assert.Throws<InvalidOperationException>(() => AqSyntheticSubmissionQueueHosting.AddIfEnabled(
            services, "Test", true, configuration));
        Assert.Empty(services);
    }

    [Theory]
    [InlineData("Test", true, "true", true, true)]
    [InlineData("Test", true, "false", false, true)]
    [InlineData("Test", true, null, false, true)]
    [InlineData("Test", false, "true", false, false)]
    [InlineData("Production", true, "true", false, false)]
    public void ObservationIsIndependentlyEnabledForBothQueueModes(string environmentName,
        bool fixture, string? queueFlag, bool expectedQueue, bool expectedObserver)
    {
        var services = new ServiceCollection();
        var config = Configuration(queueFlag);
        config["AQ:SyntheticSubmissionRouteObservation"] = "true";

        AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, environmentName, fixture, config);
        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        Assert.Equal(expectedQueue, scope.ServiceProvider.GetService<IAqSyntheticSubmissionQueue>() is not null);
        var observer = scope.ServiceProvider.GetService<IAqSyntheticSubmissionRouteObserver>();
        Assert.Equal(expectedObserver, observer is not null);
        if (expectedObserver)
            Assert.Same(observer, provider.GetRequiredService<IAqSyntheticSubmissionRouteObserver>());
    }

    [Fact]
    public void InvalidObservationFlagAndCompetingObserverLeaveRegistrationsUnchanged()
    {
        var services = new ServiceCollection();
        var config = Configuration("true");
        config["AQ:SyntheticSubmissionRouteObservation"] = "invalid";
        Assert.Throws<InvalidOperationException>(() =>
            AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, "Test", true, config));
        Assert.Empty(services);

        services.AddSingleton<IAqSyntheticSubmissionRouteObserver, AqSyntheticSubmissionRouteMetrics>();
        var existing = Assert.Single(services);
        Assert.Throws<InvalidOperationException>(() =>
            AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, "Test", true, Configuration("true")));
        Assert.Same(existing, Assert.Single(services));
    }

    [Fact]
    public void RouteMeterPublishesOnlyUnitCountsWithoutTags()
    {
        using var listener = new MeterListener();
        listener.InstrumentPublished = (instrument, subscriber) =>
        {
            if (instrument.Meter.Name == "Coglatas.Aq.SyntheticSubmissionRoute")
                subscriber.EnableMeasurementEvents(instrument);
        };
        var observed = new List<(string Name, long Value, int TagCount)>();
        listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) =>
            observed.Add((instrument.Name, value, tags.Length)));
        listener.Start();
        using var metrics = new AqSyntheticSubmissionRouteMetrics();
        metrics.RecordDirectAdmission();
        metrics.RecordQueueAcquisition();
        metrics.RecordQueueAcquisition();
        Assert.Equal(new[]
        {
            ("coglatas.aq.synthetic_submission.direct", 1L, 0),
            ("coglatas.aq.synthetic_submission.queue_acquisition", 1L, 0),
            ("coglatas.aq.synthetic_submission.queue_acquisition", 1L, 0)
        }, observed);
    }

    [Theory]
    [InlineData("Test", true, "true", true, "enabled")]
    [InlineData("Test", true, "false", true, "disabled")]
    [InlineData("Test", true, null, true, "disabled")]
    [InlineData("Test", true, "true", false, null)]
    [InlineData("Test", false, "true", true, null)]
    [InlineData("Production", true, "true", true, null)]
    public void RuntimeRegistrationMarkerRequiresTheActualResolvedTestFixture(
        string environment, bool fixture, string? flag, bool observe, string? marker)
    {
        using var listener = new MeterListener();
        listener.InstrumentPublished = (instrument, subscriber) =>
        {
            if (instrument.Meter.Name == "Coglatas.Aq.SyntheticSubmissionRoute" &&
                instrument.Name.StartsWith("coglatas.aq.synthetic_submission.registration.", StringComparison.Ordinal))
                subscriber.EnableMeasurementEvents(instrument);
        };
        var observed = new List<(string Name, long Value, int TagCount)>();
        listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) =>
            observed.Add((instrument.Name, value, tags.Length)));
        listener.Start();
        var services = new ServiceCollection();
        var config = Configuration(flag);
        config["AQ:SyntheticSubmissionRouteObservation"] = observe.ToString();
        AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, environment, fixture, config);
        using var provider = services.BuildServiceProvider();

        AqSyntheticSubmissionQueueHosting.ObserveRegistration(provider, environment, fixture, config);

        if (marker is null)
        {
            Assert.Empty(observed);
            return;
        }

        Assert.Equal(("coglatas.aq.synthetic_submission.registration." + marker, 1L, 0), Assert.Single(observed));
        Assert.Throws<InvalidOperationException>(() =>
            AqSyntheticSubmissionQueueHosting.ObserveRegistration(provider, environment, fixture, config));
        Assert.Single(observed);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void ChangedEffectiveQueueFlagCannotProduceARegistrationMarker(bool registered, bool currentFlag)
    {
        var services = new ServiceCollection();
        var config = Configuration(registered.ToString());
        config["AQ:SyntheticSubmissionRouteObservation"] = "true";
        AqSyntheticSubmissionQueueHosting.AddIfEnabled(services, "Test", true, config);
        using var provider = services.BuildServiceProvider();
        config["AQ:SyntheticSubmissionQueue"] = currentFlag.ToString();

        Assert.Throws<InvalidOperationException>(() =>
            AqSyntheticSubmissionQueueHosting.ObserveRegistration(provider, "Test", true, config));
    }

    [Fact]
    public void MissingResolvedObserverCannotProduceARegistrationMarker()
    {
        var config = Configuration("false");
        config["AQ:SyntheticSubmissionRouteObservation"] = "true";
        using var provider = new ServiceCollection().BuildServiceProvider();

        Assert.Throws<InvalidOperationException>(() =>
            AqSyntheticSubmissionQueueHosting.ObserveRegistration(provider, "Test", true, config));
    }

    private static IConfiguration Configuration(string? flag) => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?> { ["AQ:SyntheticSubmissionQueue"] = flag })
        .Build();
}
