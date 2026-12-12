using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Web.SurveyFeedback;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportRequestHostingTests
{
    [Fact]
    public void RequestCompositionIsScopedAndDoesNotEnrollOrSchedule()
    {
        var services = new ServiceCollection();
        Assert.Same(services, FeedbackExportRequestHosting.Add(services, DedicatedRoot()));

        AssertScoped<IFeedbackExportExecutionStore, EfFeedbackExportExecutionStore>(services);
        AssertScoped<IFeedbackExportReservationStore, EfFeedbackExportReservationStore>(services);
        AssertScoped<IFeedbackExportStoredGrantBoundary, EfFeedbackExportStoredGrantBoundary>(services);
        AssertScoped<IFeedbackExportStoredDeliveryBoundary, EfFeedbackExportStoredDeliveryBoundary>(services);
        AssertScoped<IFeedbackExportStoredMutationBoundary, EfFeedbackExportStoredMutationBoundary>(services);
        var source = Assert.Single(services, item => item.ServiceType == typeof(IFeedbackExportWorkSource));
        Assert.Equal(ServiceLifetime.Scoped, source.Lifetime);
        Assert.NotNull(source.ImplementationFactory);

        AssertScoped<FeedbackExportStoredGrantIssuer, FeedbackExportStoredGrantIssuer>(services);
        AssertScoped<FeedbackExportStoredDelivery, FeedbackExportStoredDelivery>(services);
        AssertScoped<FeedbackExportArtifactRenderer, FeedbackExportArtifactRenderer>(services);
        AssertScoped<FeedbackExportWorkExecutor, FeedbackExportWorkExecutor>(services);
        AssertScoped<FeedbackExportSessionWorkRunner, FeedbackExportSessionWorkRunner>(services);

        var storage = Assert.Single(services, item => item.ServiceType == typeof(IFeedbackExportClaimStorage));
        Assert.Equal(ServiceLifetime.Singleton, storage.Lifetime);
        Assert.Single(services, item => item.ServiceType == typeof(LocalFeedbackExportClaimStorage));
        var artifacts = Assert.Single(services, item => item.ServiceType == typeof(FeedbackExportArtifactStorage));
        Assert.Equal(ServiceLifetime.Scoped, artifacts.Lifetime);

        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFeedbackExportEnrollment));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(FeedbackExportRequestRuntime));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IHostedService));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFeedbackExportMaintenanceAuthority));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFileStorageService));
    }

    [Theory]
    [InlineData(typeof(IFeedbackExportWorkSource))]
    [InlineData(typeof(IFeedbackExportExecutionStore))]
    [InlineData(typeof(IFeedbackExportReservationStore))]
    [InlineData(typeof(IFeedbackExportStoredGrantBoundary))]
    [InlineData(typeof(IFeedbackExportStoredDeliveryBoundary))]
    [InlineData(typeof(IFeedbackExportStoredMutationBoundary))]
    [InlineData(typeof(FeedbackExportStoredGrantIssuer))]
    [InlineData(typeof(FeedbackExportStoredDelivery))]
    [InlineData(typeof(FeedbackExportArtifactRenderer))]
    [InlineData(typeof(FeedbackExportWorkExecutor))]
    [InlineData(typeof(FeedbackExportSessionWorkRunner))]
    [InlineData(typeof(IFeedbackExportClaimStorage))]
    [InlineData(typeof(FeedbackExportArtifactStorage))]
    [InlineData(typeof(LocalFeedbackExportClaimStorage))]
    public void RejectsCompetingBindingsWithoutPartialRegistration(Type serviceType)
    {
        IServiceCollection services = new ServiceCollection();
        var existing = ServiceDescriptor.Scoped(serviceType, _ => throw new InvalidOperationException());
        services.Add(existing);

        Assert.Throws<InvalidOperationException>(() => FeedbackExportRequestHosting.Add(services, DedicatedRoot()));
        Assert.Same(existing, Assert.Single(services));
    }

    [Fact]
    public void InvalidRootAndRepeatedCompositionLeaveTheCollectionUnchanged()
    {
        var services = new ServiceCollection();
        Assert.Throws<ArgumentException>(() => FeedbackExportRequestHosting.Add(services, "relative-root"));
        Assert.Empty(services);

        FeedbackExportRequestHosting.Add(services, DedicatedRoot());
        var count = services.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportRequestHosting.Add(services, DedicatedRoot()));
        Assert.Equal(count, services.Count);
    }

    private static void AssertScoped<TService, TImplementation>(IServiceCollection services)
    {
        var descriptor = Assert.Single(services, item => item.ServiceType == typeof(TService));
        Assert.Equal(ServiceLifetime.Scoped, descriptor.Lifetime);
        Assert.Equal(typeof(TImplementation), descriptor.ImplementationType);
    }

    private static string DedicatedRoot() => Path.Combine(Path.GetTempPath(), "synthetic-feedback-request-storage");
}
