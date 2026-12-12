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

    private static IConfiguration Configuration(string? flag) => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?> { ["AQ:SyntheticSubmissionQueue"] = flag })
        .Build();
}
