using System.Text.Json;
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

    [Fact]
    public void BranchPublicationPersistsOnlyAnswersOnTheApplicableRoute()
    {
        var workspace = new Workspace { TenantId = Guid.NewGuid() };
        var definition = CreateForm(workspace, FormPurpose.Survey);
        var rating = new SurveyField("rating", "Rating", SurveyFieldType.Number, true, []);
        SurveyField[] fields = [rating, Question];
        var metadata = """
            {"version":1,"questions":[
              {"fieldKey":"rating","transitions":[
                {"condition":{"kind":"comparison","fieldKey":"rating","comparison":"atLeast","operand":3.0000000000000001},
                 "destination":{"kind":"complete"}}
              ]},
              {"fieldKey":"feedback","transitions":[]}
            ]}
            """;
        var branches = SurveyBranchSnapshot.ReadForReviewedDraft(metadata, fields);
        var version = FormVersion.Publish(definition, 1, fields, DateTimeOffset.UtcNow, workspaceBranches: branches);
        var publication = WorkspaceSurveyPublication.Publish(workspace, definition, version);
        Assert.Equal(branches.Json, version.ReadWorkspaceBranches()?.Json);
        Assert.Equal(branches.Json, SurveyQuestionDraft.CreateFromPublication(definition, version)
            .CompileSavedBranchRules()?.Json);

        var answers = new Dictionary<string, JsonElement>
        {
            ["rating"] = JsonSerializer.SerializeToElement(3.0000000000000001m)
        };
        var accepted = FormSubmission.SubmitWorkspaceSurvey(publication, version, answers, DateTimeOffset.UtcNow);
        Assert.Equal(version.Fields[0].Id, Assert.Single(accepted.Values).FormFieldDefinitionId);
        answers["feedback"] = JsonSerializer.SerializeToElement("More details");
        Assert.Throws<ArgumentException>(() =>
            FormSubmission.SubmitWorkspaceSurvey(publication, version, answers, DateTimeOffset.UtcNow));
        answers["rating"] = JsonSerializer.SerializeToElement(3m);
        Assert.Equal(2, FormSubmission.SubmitWorkspaceSurvey(publication, version, answers, DateTimeOffset.UtcNow).Values.Count);
        answers.Remove("feedback");
        Assert.Throws<ArgumentException>(() =>
            FormSubmission.SubmitWorkspaceSurvey(publication, version, answers, DateTimeOffset.UtcNow));
    }

    private static FormDefinition CreateForm(Workspace workspace, FormPurpose purpose) =>
        FormDefinition.Create(workspace.TenantId, Guid.NewGuid(), workspace.Id, null, null, purpose, "Synthetic form");

    private static FormVersion Publish(FormDefinition definition, int number) =>
        FormVersion.Publish(definition, number, [Question], DateTimeOffset.UtcNow);
}
