using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Web.Extensions;
using Coglatas.Web.Notifications;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

namespace Coglatas.Tests.Notifications;

public sealed class AqReceptionStopNoticeWorkerTests
{
    [Theory]
    [InlineData("Production", true, false)]
    [InlineData("Development", true, false)]
    [InlineData("Test", false, false)]
    [InlineData("Test", true, true)]
    public async Task ReceptionStopPolicyRequiresBothTestEnvironmentAndExplicitSetting(
        string environment, bool configured, bool expected)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            [AqReceptionStopNoticePolicy.ConfigurationKey] = configured.ToString()
        });
        builder.Services.AddAqSurveyManagement();

        await using var provider = builder.Services.BuildServiceProvider();
        Assert.Equal(expected, provider.GetRequiredService<AqReceptionStopNoticePolicy>().Enabled);
    }

    [Fact]
    public async Task DisabledReceptionStopWorkerCompletesWithoutOpeningAnyScope()
    {
        var factory = new UnavailableScopeFactory();
        using var worker = new AqReceptionStopNoticeWorker(new(Enabled: false), factory,
            NullLogger<AqReceptionStopNoticeWorker>.Instance);

        await worker.StartAsync(CancellationToken.None);
        await worker.RunOnceAsync(CancellationToken.None);
        await worker.ExecuteTask!.WaitAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(0, factory.Attempts);
    }

    private sealed class UnavailableScopeFactory : IServiceScopeFactory
    {
        public int Attempts { get; private set; }

        public IServiceScope CreateScope()
        {
            Attempts++;
            throw new InvalidOperationException("The disabled worker must not open a scope.");
        }
    }
}
