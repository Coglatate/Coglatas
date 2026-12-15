using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Aq;

[Trait("Feature", "AQ")]
public sealed class AqSurveyDefaultTemplatePolicyTests
{
    [Fact]
    public void PublishingAgainDoesNotChangeThePinnedPolicyVersion()
    {
        var tenantId = Guid.NewGuid();
        var template = SurveyTemplate.Create(tenantId, SurveyTemplateScope.Tenant, tenantId);
        var source = PublishedSurvey(tenantId);
        var first = template.Publish(0, source, "School Survey", DateTimeOffset.UtcNow);
        var policy = SurveyDefaultTemplatePolicy.Create(tenantId, null);
        policy.Update(0, SurveyDefaultTemplateMode.Required, first);

        var second = template.Publish(1, source, "Revised school Survey", DateTimeOffset.UtcNow);

        Assert.NotEqual(first.Id, second.Id);
        Assert.Equal(first.Id, policy.TemplateVersionId);
        Assert.Equal(template.Id, policy.TemplateId);
        Assert.Equal(1, policy.Revision);
        Assert.Equal(SurveyDefaultTemplateMode.Required, policy.Mode);
    }

    [Fact]
    public void StaleSettingsCannotClearARequiredPolicyAndAValidClearRemovesBothPins()
    {
        var tenantId = Guid.NewGuid();
        var workspaceId = Guid.NewGuid();
        var template = SurveyTemplate.Create(tenantId, SurveyTemplateScope.Workspace, workspaceId);
        var version = template.Publish(0, PublishedSurvey(tenantId), "Workspace Survey", DateTimeOffset.UtcNow);
        var policy = SurveyDefaultTemplatePolicy.Create(tenantId, workspaceId);
        policy.Update(0, SurveyDefaultTemplateMode.Required, version);

        Assert.Throws<InvalidOperationException>(() => policy.Update(0, SurveyDefaultTemplateMode.Inherit, null));
        Assert.Equal(version.Id, policy.TemplateVersionId);

        policy.Update(1, SurveyDefaultTemplateMode.Inherit, null);
        Assert.Equal(SurveyDefaultTemplateMode.Inherit, policy.Mode);
        Assert.Null(policy.TemplateId);
        Assert.Null(policy.TemplateVersionId);
        Assert.Equal(2, policy.Revision);
    }

    [Fact]
    public void RequiredPoliciesNeedAValidPinFromTheirTenantAndTenantCannotInherit()
    {
        var tenantId = Guid.NewGuid();
        var otherTenantId = Guid.NewGuid();
        var template = SurveyTemplate.Create(otherTenantId, SurveyTemplateScope.Tenant, otherTenantId);
        var version = template.Publish(0, PublishedSurvey(otherTenantId), "Different Tenant", DateTimeOffset.UtcNow);
        var policy = SurveyDefaultTemplatePolicy.Create(tenantId, null);

        Assert.Throws<ArgumentException>(() => policy.Update(0, SurveyDefaultTemplateMode.Required, version));
        Assert.Throws<ArgumentException>(() => policy.Update(0, SurveyDefaultTemplateMode.Required, null));
        Assert.Throws<ArgumentException>(() => policy.Update(0, SurveyDefaultTemplateMode.Inherit, null));
        Assert.Equal(0, policy.Revision);
    }

    private static FormVersion PublishedSurvey(Guid tenantId)
    {
        var form = FormDefinition.Create(tenantId, Guid.NewGuid(), Guid.NewGuid(), null, null,
            FormPurpose.Survey, "Source Survey", null);
        return FormVersion.Publish(form, 1, [new SurveyField("question", "Question", SurveyFieldType.Text, true, [])],
            DateTimeOffset.UtcNow);
    }
}
