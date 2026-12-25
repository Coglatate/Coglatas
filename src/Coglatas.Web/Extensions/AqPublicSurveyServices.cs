using Coglatas.Application.Forms.PublicSurveys;
using Coglatas.Infrastructure.Persistence;
using Coglatas.Web.Security;

namespace Coglatas.Web.Extensions;

public static class AqPublicSurveyServices
{
    public static void AddAqPublicSurveys(this IServiceCollection services)
    {
        services.AddSingleton(provider => new AqPublicAttemptPolicy(
            provider.GetRequiredService<IHostEnvironment>().IsEnvironment("Test") &&
            provider.GetRequiredService<IConfiguration>().GetValue<bool>("AQ:EnableSyntheticAttemptReferences")));
        services.AddSingleton<IAqPublicAttemptCodec, AqPublicAttemptCodec>();
        services.AddScoped<AqPublicSurveyService>();
        services.AddScoped<EfAqPublicSurveyStore>();
        services.AddScoped<IAqPublicSurveyStore>(provider => provider.GetRequiredService<EfAqPublicSurveyStore>());
        services.AddScoped<IAqWorkspacePublicSurveyStore>(provider => provider.GetRequiredService<EfAqPublicSurveyStore>());
        services.AddSingleton<IAqPublicProjectionCodec, AqPublicProjectionCodec>();
    }
}
