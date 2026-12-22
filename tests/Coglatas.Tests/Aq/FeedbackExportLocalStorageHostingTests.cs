using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Files;
using Coglatas.Web.SurveyFeedback;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportLocalStorageHostingTests
{
    [Fact]
    public void DedicatedBindingSharesClaimAdapterAndPreservesGeneralStorageAcrossScopes()
    {
        var services = new ServiceCollection();
        var generalStorage = new LocalFileStorageService(Options.Create(new FileStorageOptions
        {
            RootPath = Path.Combine(Path.GetTempPath(), "synthetic-general-storage")
        }));
        services.AddSingleton<IFileStorageService>(generalStorage);
        services.AddSingleton<IClock>(new FixedClock());

        Assert.Same(services, FeedbackExportLocalStorageHosting.Add(services, DedicatedRoot()));
        using var provider = services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });
        using var first = provider.CreateScope();
        using var second = provider.CreateScope();

        var adapter = provider.GetRequiredService<LocalFeedbackExportClaimStorage>();
        Assert.Same(adapter, first.ServiceProvider.GetRequiredService<IFeedbackExportClaimStorage>());
        Assert.Same(adapter, second.ServiceProvider.GetRequiredService<IFeedbackExportClaimStorage>());
        Assert.Same(adapter, first.ServiceProvider.GetRequiredService<LocalFeedbackExportClaimStorage>());
        Assert.Same(generalStorage, first.ServiceProvider.GetRequiredService<IFileStorageService>());
        Assert.Same(generalStorage, second.ServiceProvider.GetRequiredService<IFileStorageService>());

        var firstArtifacts = first.ServiceProvider.GetRequiredService<FeedbackExportArtifactStorage>();
        Assert.Same(firstArtifacts, first.ServiceProvider.GetRequiredService<FeedbackExportArtifactStorage>());
        Assert.NotSame(firstArtifacts, second.ServiceProvider.GetRequiredService<FeedbackExportArtifactStorage>());
    }

    [Fact]
    public void InvalidRootsAndRepeatedBindingDoNotModifyRegistrations()
    {
        var services = new ServiceCollection();
        Assert.Throws<ArgumentException>(() => FeedbackExportLocalStorageHosting.Add(services, "relative-storage"));
        Assert.Throws<ArgumentException>(() =>
            FeedbackExportLocalStorageHosting.Add(services, Path.GetPathRoot(Path.GetTempPath())!));
        Assert.Empty(services);

        FeedbackExportLocalStorageHosting.Add(services, DedicatedRoot());
        var count = services.Count;
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportLocalStorageHosting.Add(services, DedicatedRoot()));
        Assert.Equal(count, services.Count);
        Assert.Single(services, item => item.ServiceType == typeof(IFeedbackExportClaimStorage));
        Assert.Single(services, item => item.ServiceType == typeof(FeedbackExportArtifactStorage));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFileStorageService));
    }

    [Fact]
    public void RejectsAnExistingClaimAdapterBindingBeforeAddingAnyServices()
    {
        var services = new ServiceCollection();
        var existing = new LocalFeedbackExportClaimStorage(Options.Create(new FileStorageOptions
        {
            RootPath = DedicatedRoot()
        }));
        services.AddSingleton<IFeedbackExportClaimStorage>(existing);

        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportLocalStorageHosting.Add(services, DedicatedRoot()));
        Assert.Single(services);
        Assert.Same(existing, services[0].ImplementationInstance);
    }

    private static string DedicatedRoot() => Path.Combine(Path.GetTempPath(), "synthetic-durable-export-storage");

    private sealed class FixedClock : IClock
    {
        public DateTimeOffset UtcNow => DateTimeOffset.UnixEpoch;
    }
}
