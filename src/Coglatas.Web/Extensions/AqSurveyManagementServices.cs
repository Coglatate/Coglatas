using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Infrastructure.Files;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Security;
using Coglatas.Web.Realtime;

namespace Coglatas.Web.Extensions;

public static class AqSurveyManagementServices
{
    public static void AddAqSurveyManagement(this IServiceCollection services)
    {
        services.AddSingleton(provider => new AqDraftArchivalPolicy(
            provider.GetRequiredService<IConfiguration>().GetValue<bool>("AQ:EnableQuestionDraftArchival")));
        services.AddScoped<IAqSurveyManagementStore, AqSurveyManagementRepository>();
        services.AddScoped<AqWorkspaceSurveyPrivacy>();
        services.AddScoped<IAqLinkedSurveyPrivacy>(provider => provider.GetRequiredService<AqWorkspaceSurveyPrivacy>());
        services.AddScoped<AqWorkspaceSurveyResultsService>();
        services.AddScoped<AqManagedEventAuthorization>();
        services.AddScoped<AqReceptionNoticeAuthorization>();
        services.AddSingleton(provider => new AqReceptionStopNoticePolicy(
            provider.GetService<IHostEnvironment>()?.IsEnvironment("Test") == true &&
            provider.GetRequiredService<IConfiguration>().GetValue<bool>(AqReceptionStopNoticePolicy.ConfigurationKey)));
        services.AddSingleton(provider => new AqTestPublicationPolicy(
            provider.GetService<IHostEnvironment>()?.IsEnvironment("Test") == true &&
            provider.GetRequiredService<IConfiguration>().GetValue<bool>(AqTestPublicationPolicy.ConfigurationKey)));
        services.AddScoped<AqReceptionStopNoticeProcessor>();
        services.AddScoped<AqSurveyManagementService>();
        services.AddSingleton<WorkspaceEditorPresenceRegistry>();
        services.AddScoped<WorkspaceEditorPresence>();
        services.AddSingleton<IAqPublishedHeaderNormalizer, AqPublishedHeaderNormalizer>();
        services.AddSingleton<IAqHeaderReviewCodec, AqHeaderReviewCodec>();
    }
}
