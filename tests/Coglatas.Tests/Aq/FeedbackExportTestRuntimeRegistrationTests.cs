using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Infrastructure.Persistence.SurveyFeedback;
using Coglatas.Web.SurveyFeedback;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportTestRuntimeRegistrationTests
{
    private const string FixtureDatabase = "coglatas_taskv1_migration_0123456789abcdef0123456789abcdef";

    [Theory]
    [InlineData("Production", FixtureDatabase, true)]
    [InlineData("Development", FixtureDatabase, true)]
    [InlineData("Test", "coglatas", true)]
    [InlineData("Test", "coglatas_taskv1_migration_invalid", true)]
    [InlineData("Test", FixtureDatabase, false)]
    public void FixtureEnrollmentRejectsUnapprovedHostShapesWithoutRegistration(
        string environment, string database, bool absoluteRoot)
    {
        var services = new ServiceCollection();
        var root = absoluteRoot ? FixtureRoot() : "relative-root";

        Assert.Throws<InvalidOperationException>(() => FeedbackExportTestRuntime.Add(
            services, new TestEnvironment(environment), Configuration(database), root));
        Assert.Empty(services);
    }

    [LinuxTheory]
    [InlineData(typeof(IFeedbackExportEnrollment))]
    [InlineData(typeof(FeedbackExportRequestRuntime))]
    public void FixtureEnrollmentRejectsExistingOwnerWithoutChangingRegistration(Type serviceType)
    {
        IServiceCollection services = new ServiceCollection();
        var existing = ServiceDescriptor.Scoped(serviceType, _ => throw new InvalidOperationException());
        services.Add(existing);

        Assert.Throws<InvalidOperationException>(() => FeedbackExportTestRuntime.Add(
            services, new TestEnvironment("Test"), Configuration(FixtureDatabase), FixtureRoot()));
        Assert.Same(existing, Assert.Single(services));
    }

    [Fact]
    public void OnlyExplicitCompatibleFixtureRegistersTheRequestFacadeAndEnrollment()
    {
        var services = new ServiceCollection();
        if (!OperatingSystem.IsLinux())
        {
            Assert.Throws<InvalidOperationException>(() => FeedbackExportTestRuntime.Add(
                services, new TestEnvironment("Test"), Configuration(FixtureDatabase), FixtureRoot()));
            Assert.Empty(services);
            return;
        }

        FeedbackExportTestRuntime.Add(
            services, new TestEnvironment("Test"), Configuration(FixtureDatabase), FixtureRoot());

        var runtime = Assert.Single(services, item => item.ServiceType == typeof(FeedbackExportRequestRuntime));
        Assert.Equal(ServiceLifetime.Scoped, runtime.Lifetime);
        Assert.NotNull(runtime.ImplementationFactory);
        var enrollment = Assert.Single(services, item => item.ServiceType == typeof(IFeedbackExportEnrollment));
        Assert.Equal(ServiceLifetime.Scoped, enrollment.Lifetime);
        Assert.Equal(typeof(EfFeedbackExportEnrollment), enrollment.ImplementationType);
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IHostedService));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFeedbackExportMaintenanceAuthority));

        var count = services.Count;
        Assert.Throws<InvalidOperationException>(() => FeedbackExportTestRuntime.Add(
            services, new TestEnvironment("Test"), Configuration(FixtureDatabase), FixtureRoot()));
        Assert.Equal(count, services.Count);
    }

    [LinuxFact]
    public void CompatibleLegacyCreationRegistersFacadeWithoutEnrollment()
    {
        var services = new ServiceCollection();
        FeedbackExportTestRuntime.Add(services, new TestEnvironment("Test"), Configuration(FixtureDatabase),
            FixtureRoot(), FeedbackExportCreationMode.Legacy);

        var runtime = Assert.Single(services, item => item.ServiceType == typeof(FeedbackExportRequestRuntime));
        Assert.Equal(ServiceLifetime.Scoped, runtime.Lifetime);
        Assert.NotNull(runtime.ImplementationFactory);
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFeedbackExportEnrollment));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IHostedService));
        Assert.DoesNotContain(services, item => item.ServiceType == typeof(IFeedbackExportMaintenanceAuthority));
    }

    private sealed class LinuxFactAttribute : FactAttribute
    {
        public LinuxFactAttribute()
        {
            if (!OperatingSystem.IsLinux())
                Skip = "Export fixture registration requires Linux.";
        }
    }

    private sealed class LinuxTheoryAttribute : TheoryAttribute
    {
        public LinuxTheoryAttribute()
        {
            if (!OperatingSystem.IsLinux())
                Skip = "Export fixture registration requires Linux.";
        }
    }

    [Fact]
    public void RuntimeCompositionRejectsMissingUnexpectedAndAmbiguousEnrollment()
    {
        IServiceCollection services = new ServiceCollection();
        Assert.Throws<ArgumentOutOfRangeException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, (FeedbackExportCreationMode)100));
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Durable));
        Assert.Empty(services);

        services.AddScoped<IFeedbackExportEnrollment, EfFeedbackExportEnrollment>();
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Legacy));
        Assert.Single(services);

        services.AddScoped<IFeedbackExportEnrollment, EfFeedbackExportEnrollment>();
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Durable));
        Assert.Equal(2, services.Count);
    }

    [Fact]
    public void RuntimeCompositionCannotBeRepeatedOrSwitchCreationModeInPlace()
    {
        var services = new ServiceCollection();
        Assert.Same(services, FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Legacy));
        var existing = Assert.Single(services);
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Legacy));
        Assert.Throws<InvalidOperationException>(() =>
            FeedbackExportRequestHosting.AddRuntime(services, FeedbackExportCreationMode.Durable));
        Assert.Same(existing, Assert.Single(services));
    }

    private static IConfiguration Configuration(string database) => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:DefaultConnection"] = "Host=localhost;Database=" + database
        }).Build();

    private static string FixtureRoot() => Path.Combine(Path.GetTempPath(), "synthetic-feedback-fixture");

    private sealed class TestEnvironment(string environment) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = environment;
        public string ApplicationName { get; set; } = nameof(FeedbackExportTestRuntimeRegistrationTests);
        public string ContentRootPath { get; set; } = Path.GetTempPath();
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
