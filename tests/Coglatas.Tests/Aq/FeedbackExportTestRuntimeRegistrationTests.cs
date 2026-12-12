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

    [Theory]
    [InlineData(typeof(IFeedbackExportEnrollment))]
    [InlineData(typeof(FeedbackExportRequestRuntime))]
    public void FixtureEnrollmentRejectsExistingOwnerWithoutChangingRegistration(Type serviceType)
    {
        if (!OperatingSystem.IsLinux())
            return;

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
        Assert.Equal(typeof(FeedbackExportRequestRuntime), runtime.ImplementationType);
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
