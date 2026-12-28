namespace Coglatas.Application.Forms.PublicSurveys;

public sealed partial class AqPublicSurveyService
{
    public async Task<byte[]?> ReadHeaderImageAsync(string code, Guid headerId, CancellationToken token)
    {
        if (headerId == Guid.Empty)
            return null;
        var digest = Hash(code);
        var workspaceHeader = workspaceSurveys is null ? null
            : await workspaceSurveys.ReadWorkspaceSurveyHeaderAsync(digest, headerId, token);
        return workspaceHeader ?? await store.ReadEventSurveyHeaderAsync(digest, headerId, GetSession(), token);
    }
}
