using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

public sealed class WorkspaceSurveyOwnerSharingTests
{
    [Fact]
    public void OnlyCreatorCanChangeCurrentSharingAndStaleRequestsFail()
    {
        var owner = Guid.NewGuid();
        var form = FormDefinition.Create(Guid.NewGuid(), owner, Guid.NewGuid(), null, null, FormPurpose.Survey, "Survey");
        Assert.False(form.WorkspaceTeachersExcluded);
        Assert.False(form.WorkspaceAdministratorsExcluded);
        Assert.Equal(1L, form.WorkspaceSharingRevision);

        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(new(Guid.NewGuid(), 1, false, false)));
        form.ChangeWorkspaceSurveySharing(new(owner, 1, false, false));
        Assert.True(form.WorkspaceTeachersExcluded);
        Assert.True(form.WorkspaceAdministratorsExcluded);
        Assert.Equal(2L, form.WorkspaceSharingRevision);
        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(new(owner, 1, true, true)));
        Assert.Throws<InvalidOperationException>(() => form.ChangeWorkspaceSurveySharing(new(Guid.NewGuid(), 2, true, true)));

        form.ChangeWorkspaceSurveySharing(new(owner, 2, false, false));
        Assert.Equal(2L, form.WorkspaceSharingRevision);
        form.ChangeWorkspaceSurveySharing(new(owner, 2, true, false));
        Assert.False(form.WorkspaceTeachersExcluded);
        Assert.True(form.WorkspaceAdministratorsExcluded);
        Assert.Equal(3L, form.WorkspaceSharingRevision);
        form.ChangeWorkspaceSurveySharing(new(owner, 3, false, true));
        Assert.True(form.WorkspaceTeachersExcluded);
        Assert.False(form.WorkspaceAdministratorsExcluded);
        Assert.Equal(4L, form.WorkspaceSharingRevision);
        form.ChangeWorkspaceSurveySharing(new(owner, 4, true, true));
        Assert.False(form.WorkspaceTeachersExcluded);
        Assert.False(form.WorkspaceAdministratorsExcluded);
        Assert.Equal(5L, form.WorkspaceSharingRevision);
    }

    [Fact]
    public void ProjectAndArchivedFormsCannotUseWorkspaceSharing()
    {
        var owner = Guid.NewGuid();
        var projectForm = FormDefinition.Create(Guid.NewGuid(), owner, null, null, Guid.NewGuid(), FormPurpose.Survey, "Survey");
        Assert.Throws<InvalidOperationException>(() => projectForm.ChangeWorkspaceSurveySharing(new(owner, 1, false, false)));
        var archived = FormDefinition.Create(Guid.NewGuid(), owner, Guid.NewGuid(), null, null, FormPurpose.Survey, "Survey");
        archived.SetWorkspaceSurveyArchived(true);
        Assert.Throws<InvalidOperationException>(() => archived.ChangeWorkspaceSurveySharing(new(owner, 1, false, false)));
    }
}
