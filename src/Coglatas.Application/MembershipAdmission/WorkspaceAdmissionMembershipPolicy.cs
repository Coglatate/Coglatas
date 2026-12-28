using System.Diagnostics.CodeAnalysis;
using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Application.MembershipAdmission;

/// <summary>Conservative admission-only provisioning policy. Existing relationships are never restored.</summary>
public static class WorkspaceAdmissionMembershipPolicy
{
    public static bool AllowsNewRelationship(bool persistedRelationship, bool trackedRelationship) =>
        !persistedRelationship && !trackedRelationship;

    public static bool AllowsCanonicalGeneral(Guid tenantId, Guid workspaceId,
        [NotNullWhen(true)] Conversation? conversation) =>
        conversation is
        {
            Type: ConversationType.WorkspaceChannel,
            DefaultKind: ConversationDefaultKind.WorkspaceGeneral,
            ProjectId: null,
            Visibility: ConversationVisibility.PublicWithinScope,
            IsArchived: false
        } && conversation.TenantId == tenantId && conversation.WorkspaceId == workspaceId;
}
