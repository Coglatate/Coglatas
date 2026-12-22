using System.Text.Json;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
public sealed class AqQuestionDraftTests
{
    // The original draft writer stored a bare array before draft envelopes were introduced.
    internal const string LegacyBareArray = """
        [
          { "Field": { "FieldKey": "first", "Label": "First", "Type": 0, "Required": false, "Options": [] }, "VersionNo": 2 },
          { "Field": { "FieldKey": "second", "Label": "Second", "Type": 0, "Required": false, "Options": [] }, "VersionNo": 4 }
        ]
        """;

    private static readonly SurveyField First = new("first", "First", SurveyFieldType.Text, false, []);
    private static readonly SurveyField Second = new("second", "Second", SurveyFieldType.Text, false, []);

    [Fact]
    public void OrderedDraftReplacementMatchesSharedEditorStates()
    {
        using var fixture = JsonDocument.Parse(File.ReadAllText(
            Path.Combine(AppContext.BaseDirectory, "aq-draft-order.vectors.json")));
        var draft = SurveyQuestionDraft.Create(CreateForm());

        ReplaceAndRead(fixture.RootElement.GetProperty("initial"));
        foreach (var state in fixture.RootElement.GetProperty("states").EnumerateArray())
            ReplaceAndRead(state.GetProperty("keys"));

        void ReplaceAndRead(JsonElement keys)
        {
            var expected = keys.EnumerateArray().Select(key => key.GetString()!).ToArray();
            draft.ReplaceQuestions(expected.Select(key => new SurveyField(
                key, key, SurveyFieldType.Text, false, [])).ToArray());
            Assert.Equal(expected, draft.ReadQuestions().Select(question => question.Field.FieldKey));
        }
    }

    [Fact]
    public void IndependentQuestionChangesCompareTheirOwnVersionsWithoutRewritingPublishedFields()
    {
        var form = CreateForm();
        var published = FormVersion.Publish(form, 1, [First, Second], DateTimeOffset.UtcNow);
        var draft = SurveyQuestionDraft.Create(form);
        draft.ReplaceQuestions([First, Second]);

        Assert.True(draft.TryUpdateQuestion(First with { Label = "One" }, 1));
        Assert.True(draft.TryUpdateQuestion(Second with { Label = "" }, 1));
        Assert.False(draft.TryUpdateQuestion(First with { Label = "Stale" }, 1));
        Assert.Equal(3, draft.Revision);
        Assert.Equal(["One", ""], draft.ReadQuestions().Select(question => question.Field.Label));
        Assert.Equal(["First", "Second"], published.Fields.OrderBy(field => field.SortOrder).Select(field => field.Label));
    }

    [Fact]
    public void ReintroducedKeysAndReorderingAdvanceAffectedVersions()
    {
        var draft = SurveyQuestionDraft.Create(CreateForm());
        draft.ReplaceQuestions([First, Second]);
        draft.ReplaceQuestions([Second]);
        draft.ReplaceQuestions([Second, First]);

        Assert.False(draft.TryUpdateQuestion(First with { Label = "Old proposal" }, 1));
        Assert.Equal([2L, 3L], draft.ReadQuestions().Select(question => question.VersionNo));
        var unchanged = draft.Revision;
        draft.ReplaceQuestions([Second, First]);
        Assert.Equal(unchanged, draft.Revision);
    }

    [Fact]
    public void EmptyDraftIsDistinctFromMissingDraftAndInvalidSaveIsAtomic()
    {
        var draft = SurveyQuestionDraft.Create(CreateForm());
        draft.ReplaceQuestions([]);
        Assert.Equal(1, draft.Revision);

        Assert.Throws<ArgumentException>(() => draft.ReplaceQuestions([First, First]));
        Assert.Equal(1, draft.Revision);
        Assert.Empty(draft.ReadQuestions());
    }

    [Fact]
    public void HeaderProposalRoundTripsWithItsExistingStorageShape()
    {
        var draft = SurveyQuestionDraft.Create(CreateForm());
        var asset = new FormDesignAsset(Guid.NewGuid(), new string('a', 64), false, "Campus crest",
            new FormDesignCrop(.25m, .25m, .5m, .5m), FormDesignImagePlacement.End);
        var header = new SurveyQuestionDraft.SurveyDraftHeader(Guid.NewGuid(), asset);

        draft.ReplaceQuestionsAndHeader([First], null, header);

        Assert.Equal(header, draft.ReadHeader());
        Assert.Equal(First.FieldKey, Assert.Single(draft.ReadQuestions()).Field.FieldKey);
        using var stored = JsonDocument.Parse(draft.QuestionsJson);
        Assert.Equal(1, stored.RootElement.GetProperty("HeaderDraftVersion").GetInt32());
        var storedHeader = stored.RootElement.GetProperty("Questions").GetProperty("Header");
        Assert.Equal(header.VersionId, storedHeader.GetProperty("VersionId").GetGuid());
        Assert.Equal(asset.FileObjectId, storedHeader.GetProperty("Asset").GetProperty("FileObjectId").GetGuid());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void DraftReplayPreservesOrderAndQuestionVersionsAcrossStorageReloads(bool reloadAfterEachWrite)
    {
        // Replay fixture v1. Use one continuous run and one rehydration between writes.
        var form = CreateForm();
        var draft = SurveyQuestionDraft.Create(form);
        draft.ReplaceQuestions([First, Second]);
        draft = ReloadIfRequested(draft);
        Assert.Equal(1, draft.Revision);

        Assert.True(draft.TryUpdateQuestion(First with { Label = "Edited first" }, 1));
        draft = ReloadIfRequested(draft);
        Assert.Equal(2, draft.Revision);
        Assert.Equal(("first", "Edited first", 2L), Project(draft.ReadQuestions()[0]));
        Assert.Equal(("second", "Second", 1L), Project(draft.ReadQuestions()[1]));

        draft.ReplaceQuestions([Second, First with { Label = "Edited first" }]);
        draft = ReloadIfRequested(draft);
        var persisted = draft.QuestionsJson;
        Assert.False(draft.TryUpdateQuestion(First with { Label = "Stale edit" }, 2));
        Assert.Equal(persisted, draft.QuestionsJson);
        Assert.Equal(3, draft.Revision);
        Assert.Equal(
            new[] { ("second", "Second", 3L), ("first", "Edited first", 3L) },
            draft.ReadQuestions().Select(Project));

        Assert.True(draft.TryUpdateQuestion(First with { Label = "Final first" }, 3));
        draft = ReloadIfRequested(draft);
        Assert.Equal(4, draft.Revision);
        Assert.Equal(
            new[] { ("second", "Second", 3L), ("first", "Final first", 4L) },
            draft.ReadQuestions().Select(Project));

        SurveyQuestionDraft ReloadIfRequested(SurveyQuestionDraft source)
        {
            if (!reloadAfterEachWrite)
                return source;

            var restored = SurveyQuestionDraft.Create(form);
            typeof(SurveyQuestionDraft).GetProperty(nameof(SurveyQuestionDraft.QuestionsJson))!
                .SetValue(restored, source.QuestionsJson);
            typeof(SurveyQuestionDraft).GetProperty(nameof(SurveyQuestionDraft.Revision))!
                .SetValue(restored, source.Revision);
            return restored;
        }

        static (string Key, string Label, long Version) Project(SurveyDraftQuestion question) =>
            (question.Field.FieldKey, question.Field.Label, question.VersionNo);
    }

    [Fact]
    public void LegacyBareArrayDraftRetainsQuestionVersionsAcrossSaveAndReload()
    {
        var form = CreateForm();
        SurveyQuestionDraft Load(string questionsJson, long revision)
        {
            var draft = SurveyQuestionDraft.Create(form);
            typeof(SurveyQuestionDraft).GetProperty(nameof(SurveyQuestionDraft.QuestionsJson))!.SetValue(draft, questionsJson);
            typeof(SurveyQuestionDraft).GetProperty(nameof(SurveyQuestionDraft.Revision))!.SetValue(draft, revision);
            return draft;
        }

        var legacyDraft = Load(LegacyBareArray, 4);
        Assert.Equal([("first", "First", 2L), ("second", "Second", 4L)],
            legacyDraft.ReadQuestions().Select(question => (question.Field.FieldKey, question.Field.Label, question.VersionNo)));
        Assert.False(legacyDraft.TryUpdateQuestion(First with { Label = "Stale edit" }, 1));
        Assert.Equal(LegacyBareArray, legacyDraft.QuestionsJson);
        Assert.Equal(4, legacyDraft.Revision);

        Assert.True(legacyDraft.TryUpdateQuestion(First with { Label = "Edited first" }, 2));
        var reloaded = Load(legacyDraft.QuestionsJson, legacyDraft.Revision);
        Assert.Equal(5, reloaded.Revision);
        Assert.Equal([("first", "Edited first", 5L), ("second", "Second", 4L)],
            reloaded.ReadQuestions().Select(question => (question.Field.FieldKey, question.Field.Label, question.VersionNo)));
    }

    [Fact]
    public void LegacyHeaderEnvelopeWithNullAssetFailsClosed()
    {
        var draft = SurveyQuestionDraft.Create(CreateForm());
        const string stored = """
            {
              "HeaderDraftVersion": 1,
              "Questions": {
                "Items": [],
                "Header": { "VersionId": "e7e3530a-b557-4d8a-a0c7-d714513ef4e7", "Asset": null },
                "RulesJson": null,
                "PublicThemePreset": null,
                "CustomTheme": null
              },
              "Sections": []
            }
            """;
        typeof(SurveyQuestionDraft).GetProperty(nameof(SurveyQuestionDraft.QuestionsJson))!.SetValue(draft, stored);

        Assert.Throws<InvalidOperationException>(draft.ReadHeader);
    }

    [Fact]
    public void EarlierCommonPublicationCreatesAnIndependentDraftWithStableKeysAndConstraints()
    {
        var form = CreateForm();
        var choice = new SurveyField("choice", "Choice", SurveyFieldType.SingleChoice, true,
            [new("older-key", "Older label"), new("retained-key", "Retained label")]);
        var number = new SurveyField("limit", "Limit", SurveyFieldType.Number, false, [],
            new SurveyFieldConstraints(Minimum: 1, Maximum: 5, Step: 1));
        var now = DateTimeOffset.UtcNow;
        var historical = FormVersion.Publish(form, 1, [choice, number], now);
        var current = FormVersion.Publish(form, 2, [number, choice with { Label = "Current choice" }], now);
        var originalSnapshot = historical.SnapshotJson;

        var draft = SurveyQuestionDraft.CreateFromPublication(form, historical);

        Assert.NotEqual(historical.Id, draft.Id);
        Assert.Equal(form.Id, draft.FormDefinitionId);
        Assert.Equal(1, draft.Revision);
        var questions = draft.ReadQuestions();
        Assert.Equal(["choice", "limit"], questions.Select(question => question.Field.FieldKey));
        Assert.All(questions, question => Assert.Equal(1, question.VersionNo));
        Assert.Equal(choice.Options, questions[0].Field.Options);
        Assert.Equal(number.Constraints, questions[1].Field.Constraints);
        Assert.True(draft.TryUpdateQuestion(choice with { Label = "Restored and edited" }, 1));
        Assert.Equal(originalSnapshot, historical.SnapshotJson);
        Assert.Equal("Choice", historical.Fields[0].Label);
        Assert.Equal("Current choice", current.Fields[1].Label);
        var unrelatedForm = FormDefinition.Create(form.TenantId, Guid.NewGuid(), form.WorkspaceId, null, null,
            FormPurpose.Survey, "Unrelated form");
        Assert.Throws<ArgumentException>(() => SurveyQuestionDraft.CreateFromPublication(unrelatedForm, historical));
    }

    [Fact]
    public void EmptyTargetPublicationCreatesARevisionedDraftOnlyForItsOwnTarget()
    {
        var project = new Project { TenantId = Guid.NewGuid(), WorkspaceId = Guid.NewGuid() };
        var form = FormDefinition.Create(project.TenantId, Guid.NewGuid(), null, null, project.Id,
            FormPurpose.Survey, "Synthetic form");
        var activity = new ActivityEvent { TenantId = project.TenantId, ProjectId = project.Id };
        var now = DateTimeOffset.UtcNow;
        var presentation = Presentation.Create(activity, "Synthetic talk", null, now, now.AddHours(1));
        var campaign = SurveyCampaign.Create(activity, project, form);
        var target = SurveyTarget.Create(campaign, presentation, "first");
        var anotherTarget = SurveyTarget.Create(campaign, presentation, "second");
        var publication = TargetQuestionSetVersion.Publish(target, 1, [], now);

        var draft = SurveyQuestionDraft.CreateFromPublication(target, publication);

        Assert.NotEqual(publication.Id, draft.Id);
        Assert.Equal(target.Id, draft.SurveyTargetId);
        Assert.Equal(1, draft.Revision);
        Assert.Empty(draft.ReadQuestions());
        Assert.Throws<ArgumentException>(() => SurveyQuestionDraft.CreateFromPublication(anotherTarget, publication));

        draft.ReplaceQuestions([First]);
        var savedQuestion = Assert.Single(draft.ReadQuestions());
        draft.ReplaceQuestions([First], null, FormDesignPreset.School);
        Assert.Equal(3, draft.Revision);
        Assert.Equal(savedQuestion.VersionNo, Assert.Single(draft.ReadQuestions()).VersionNo);
        Assert.Equal(FormDesignPreset.School, draft.ReadPublicThemePreset());
        Assert.True(draft.TryUpdateQuestion(First with { Label = "Edited" }, savedQuestion.VersionNo));
        Assert.Equal(FormDesignPreset.School, draft.ReadPublicThemePreset());
        var edited = Assert.Single(draft.ReadQuestions());
        draft.ReplaceQuestions([edited.Field], null, null);
        Assert.Equal(5, draft.Revision);
        Assert.Equal(edited.VersionNo, Assert.Single(draft.ReadQuestions()).VersionNo);
        Assert.Null(draft.ReadPublicThemePreset());
    }

    [Fact]
    public void CommonDraftAppearanceAndBranchingSurviveIndependentEdits()
    {
        var first = First with { Type = SurveyFieldType.Boolean };
        var fields = new[] { first, Second };
        var draft = SurveyQuestionDraft.Create(CreateForm());
        using var source = JsonDocument.Parse("""
            [{"fieldKey":"first","transitions":[
                {"condition":{"kind":"comparison","fieldKey":"first","comparison":"equal","operand":false},
                 "destination":{"kind":"complete"}}
            ]}]
            """);
        var theme = FormDesignSnapshot.Publish(null, null, null, FormDesignSnapshot.Preset(FormDesignPreset.Business)).Theme;

        draft.ReplaceQuestionsAndBranchRules(fields, null, source.RootElement);
        draft.ReplaceQuestionsAndCustomTheme(fields, null, theme);
        Assert.Equal(theme, draft.ReadCustomTheme());
        Assert.True(draft.HasBranchRules());

        var question = draft.ReadQuestions()[0];
        Assert.True(draft.TryUpdateQuestion(first with { Label = "Changed label" }, question.VersionNo));
        Assert.Equal(theme, draft.ReadCustomTheme());
        Assert.True(draft.HasBranchRules());

        var updated = draft.ReadQuestions().Select(item => item.Field).ToArray();
        draft.ReplaceQuestionsAndBranchRules(updated, null, null);
        Assert.Equal(theme, draft.ReadCustomTheme());
        Assert.False(draft.HasBranchRules());
    }

    private static FormDefinition CreateForm() =>
        FormDefinition.Create(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), null, null,
            FormPurpose.Survey, "Synthetic form");
}
