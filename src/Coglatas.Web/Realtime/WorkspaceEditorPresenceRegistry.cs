namespace Coglatas.Web.Realtime;

public sealed record WorkspaceEditorHeartbeat(string ConnectionId, long Sequence, string SaveState, string? QuestionKey = null);

public sealed record WorkspaceEditorLease(HubSubscription Subscription, Guid FormId, long Sequence,
    string SaveState, string? QuestionKey, DateTimeOffset ExpiresAt, bool ForTarget);

public sealed class WorkspaceEditorPresenceRegistry
{
    private static readonly TimeSpan LeaseLifetime = TimeSpan.FromSeconds(45);
    private const int MaximumLeases = 4096;

    private readonly Lock _gate = new();
    private readonly Dictionary<(string ConnectionId, Guid FormId, bool ForTarget), WorkspaceEditorLease> _leases = [];
    private DateTimeOffset _nextSweep;

    public bool TryRecord(HubSubscription subscription, Guid formId, WorkspaceEditorHeartbeat heartbeat,
        DateTimeOffset receivedAt, DateTimeOffset now, bool forTarget = false)
    {
        var expiresAt = receivedAt + LeaseLifetime;
        if (expiresAt <= now)
            return false;

        lock (_gate)
        {
            if (now >= _nextSweep || _leases.Count >= MaximumLeases)
            {
                foreach (var (key, lease) in _leases)
                {
                    if (lease.ExpiresAt <= now)
                        _leases.Remove(key);
                }

                _nextSweep = now + LeaseLifetime;
            }

            var keyForEditor = (subscription.ConnectionId, formId, forTarget);
            if (_leases.TryGetValue(keyForEditor, out var previous) && previous.ExpiresAt > now)
            {
                // Duplicates and delayed requests must never prolong the lease or undo departure.
                if (previous.Subscription == subscription && previous.Sequence >= heartbeat.Sequence)
                    return true;
                if (previous.Subscription != subscription && previous.Subscription.JoinedAt >= subscription.JoinedAt)
                    return false;
            }
            else if (_leases.Count >= MaximumLeases)
            {
                return false;
            }

            _leases[keyForEditor] = new(subscription, formId, heartbeat.Sequence, heartbeat.SaveState, heartbeat.QuestionKey, expiresAt, forTarget);
            return true;
        }
    }

    public IReadOnlyList<WorkspaceEditorLease> Read(Guid tenantId, Guid workspaceId, Guid formId, DateTimeOffset now, bool forTarget = false)
    {
        lock (_gate)
        {
            return _leases.Values.Where(lease => lease.Subscription.TenantId == tenantId &&
                    lease.Subscription.ResourceId == workspaceId && lease.FormId == formId && lease.ForTarget == forTarget && lease.ExpiresAt > now &&
                    lease.SaveState != "left")
                .OrderByDescending(lease => lease.ExpiresAt)
                .ThenBy(lease => lease.Subscription.ConnectionId, StringComparer.Ordinal)
                .Take(32).ToArray();
        }
    }

    public bool IsCurrent(WorkspaceEditorLease lease, DateTimeOffset now)
    {
        lock (_gate)
        {
            return lease.ExpiresAt > now && _leases.TryGetValue((lease.Subscription.ConnectionId, lease.FormId, lease.ForTarget), out var current)
                && current == lease;
        }
    }
}
