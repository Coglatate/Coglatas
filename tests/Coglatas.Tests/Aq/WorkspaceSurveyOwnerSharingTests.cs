using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Xunit;

namespace Coglatas.Tests.Aq;

public sealed class WorkspaceSurveyOwnerSharingTests
{
    [Fact]
    public void OnlyCreatorCanChangeCurrentSharingAndStaleRequestsFail()
    {
        var owner = Guid.NewGuid();
        var form = FormDefinition.Create(Guid.NewGuid(), owner, Guid.NewGuid(), null, null, FormPurpose.Survey, "Survey");
        Assert.False(form.WorkspaceOwnerOnlySharing);
        Assert.Equal(1L, form.WorkspaceSharingRevision);

        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(Guid.NewGuid(), 1, true));
        form.ChangeWorkspaceSurveySharing(owner, 1, true);
        Assert.True(form.WorkspaceOwnerOnlySharing);
        Assert.Equal(2L, form.WorkspaceSharingRevision);
        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(owner, 1, false));
        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(Guid.NewGuid(), 2, false));

        form.ChangeWorkspaceSurveySharing(owner, 2, true);
        Assert.Equal(2L, form.WorkspaceSharingRevision);
        form.ChangeWorkspaceSurveySharing(owner, 2, false);
        Assert.False(form.WorkspaceOwnerOnlySharing);
        Assert.Equal(3L, form.WorkspaceSharingRevision);
    }

    [Fact]
    public void ProjectAndArchivedFormsCannotUseWorkspaceSharing()
    {
        var owner = Guid.NewGuid();
        var projectForm = FormDefinition.Create(Guid.NewGuid(), owner, null, null, Guid.NewGuid(), FormPurpose.Survey, "Survey");
        Assert.Throws<InvalidOperationException>(() => projectForm.ChangeWorkspaceSurveySharing(owner, 1, true));
        var archived = FormDefinition.Create(Guid.NewGuid(), owner, Guid.NewGuid(), null, null, FormPurpose.Survey, "Survey");
        archived.SetWorkspaceSurveyArchived(true);
        Assert.Throws<InvalidOperationException>(() => archived.ChangeWorkspaceSurveySharing(owner, 1, true));
    }
}
