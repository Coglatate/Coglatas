using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

public sealed class WorkspaceSurveyPublicationTests
{
    private static readonly SurveyField Question = new("feedback", "Feedback", SurveyFieldType.Text, true, []);

    [Fact]
    public void SelectingAReviewedVersionKeepsReceptionClosedAndRejectsStaleChanges()
    {
        var workspace = new Workspace { TenantId = Guid.NewGuid() };
        var definition = CreateForm(workspace, FormPurpose.Survey);
        var first = Publish(definition, 1);
        var second = Publish(definition, 2);

        var publication = WorkspaceSurveyPublication.Publish(workspace, definition, first);
        Assert.True(publication.IsReceptionOpen);
        Assert.Equal(first.Id, publication.FormVersionId);

        publication.SetReception(publication.VersionNo, open: false);
        Assert.Throws<InvalidOperationException>(() => publication.SelectVersion(1, definition, second));
        Assert.Equal(first.Id, publication.FormVersionId);
        publication.SelectVersion(publication.VersionNo, definition, second);

        Assert.Equal(second.Id, publication.FormVersionId);
        Assert.False(publication.IsReceptionOpen);
        Assert.Equal(3, publication.VersionNo);
        Assert.Throws<InvalidOperationException>(() => publication.SetReception(2, open: true));
    }

    [Fact]
    public void ReceptionWindowIncludesOpeningAndExcludesClosingAndHonorsManualStop()
    {
        var workspace = new Workspace { TenantId = Guid.NewGuid() };
        var form = CreateForm(workspace, FormPurpose.Survey);
        var publication = WorkspaceSurveyPublication.Publish(workspace, form, Publish(form, 1));
        var start = new DateTimeOffset(2099, 1, 2, 9, 0, 0, TimeSpan.FromHours(9));
        var end = start.AddHours(1);

        Assert.Throws<ArgumentException>(() => publication.SetReceptionWindow(1, end, start));
        Assert.Equal(1, publication.VersionNo);
        publication.SetReceptionWindow(1, start, end);
        Assert.Equal(TimeSpan.Zero, publication.ReceptionOpensAtUtc!.Value.Offset);
        Assert.Equal(WorkspaceSurveyReceptionState.NotStarted, publication.ReceptionAt(start.AddTicks(-1)));
        Assert.Equal(WorkspaceSurveyReceptionState.Open, publication.ReceptionAt(start));
        Assert.Equal(WorkspaceSurveyReceptionState.Open, publication.ReceptionAt(end.AddTicks(-1)));
        Assert.Equal(WorkspaceSurveyReceptionState.WindowExpired, publication.ReceptionAt(end));
        publication.SetReception(2, false);
        Assert.Equal(WorkspaceSurveyReceptionState.ManualStop, publication.ReceptionAt(start));
        publication.SetReception(3, true);
        Assert.Equal(WorkspaceSurveyReceptionState.WindowExpired, publication.ReceptionAt(end));
    }

    [Fact]
    public void PublicationRequiresItsOwnWorkspaceSurveyAndReviewedVersion()
    {
        var workspace = new Workspace { TenantId = Guid.NewGuid() };
        var otherWorkspace = new Workspace { TenantId = workspace.TenantId };
        var foreignWorkspace = new Workspace { TenantId = Guid.NewGuid() };
        var definition = CreateForm(workspace, FormPurpose.Survey);
        var ordinary = CreateForm(workspace, FormPurpose.Ordinary);
        var other = CreateForm(otherWorkspace, FormPurpose.Survey);
        var version = Publish(definition, 1);
        var otherVersion = Publish(other, 1);

        Assert.Throws<ArgumentException>(() => WorkspaceSurveyPublication.Publish(otherWorkspace, definition, version));
        Assert.Throws<ArgumentException>(() => WorkspaceSurveyPublication.Publish(foreignWorkspace, definition, version));
        Assert.Throws<ArgumentException>(() => WorkspaceSurveyPublication.Publish(workspace, ordinary, version));
        Assert.Throws<ArgumentException>(() => WorkspaceSurveyPublication.Publish(workspace, definition, otherVersion));

        var publication = WorkspaceSurveyPublication.Publish(workspace, definition, version);
        Assert.Throws<ArgumentException>(() => publication.SelectVersion(publication.VersionNo, other, otherVersion));
        Assert.Equal(version.Id, publication.FormVersionId);
        Assert.Equal(1, publication.VersionNo);
    }

    [Fact]
    public void PinsCustomAppearanceSeparatelyFromQuestionSchemaAndRestoresTheDraftChoice()
    {
        var workspace = new Workspace { TenantId = Guid.NewGuid() };
        var definition = CreateForm(workspace, FormPurpose.Survey);
        var theme = FormDesignSnapshot.Publish(null, null, null, FormDesignSnapshot.Preset(FormDesignPreset.Event)).Theme;
        var first = FormVersion.Publish(definition, 1, [Question], DateTimeOffset.UtcNow,
            workspaceAppearance: new WorkspaceFormAppearance(theme, null, Custom: true));
        var second = Publish(definition, 2);

        Assert.Equal(first.SnapshotJson, second.SnapshotJson);
        Assert.Equal(theme, first.ReadWorkspaceAppearance()?.Theme);
        Assert.Null(second.ReadWorkspaceAppearance());
        Assert.Equal(theme, SurveyQuestionDraft.CreateFromPublication(definition, first).ReadCustomTheme());
    }

    private static FormDefinition CreateForm(Workspace workspace, FormPurpose purpose) =>
        FormDefinition.Create(workspace.TenantId, Guid.NewGuid(), workspace.Id, null, null, purpose, "Synthetic form");

    private static FormVersion Publish(FormDefinition definition, int number) =>
        FormVersion.Publish(definition, number, [Question], DateTimeOffset.UtcNow);
}
