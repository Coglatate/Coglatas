using System.Collections.Concurrent;
using System.Data.Common;
using System.Diagnostics;
using System.Reflection;

internal sealed class EfPhaseMetrics(Action<string, double> record) : IObserver<DiagnosticListener>, IDisposable
{
    private const string Connection = "Microsoft.EntityFrameworkCore.Database.Connection.";
    private const string Command = "Microsoft.EntityFrameworkCore.Database.Command.";
    private const string Transaction = "Microsoft.EntityFrameworkCore.Database.Transaction.";
    private const int MaxTransactions = 256;

    private readonly ConcurrentDictionary<(Type, string), PropertyInfo?> _properties = new();
    private readonly Dictionary<DbTransaction, TrackedTransaction> _transactions = new(ReferenceEqualityComparer.Instance);
    private readonly List<IDisposable> _subscriptions = [];
    private bool _disposed;

    public void OnNext(DiagnosticListener source)
    {
        if (source.Name != "Microsoft.EntityFrameworkCore")
            return;

        lock (_subscriptions)
        {
            if (!_disposed)
            {
                _subscriptions.Add(source.Subscribe(new EventObserver(this), IsRelevant));
            }
        }
    }

    public void OnError(Exception error) { }
    public void OnCompleted() { }

    public void Dispose()
    {
        lock (_subscriptions)
        {
            _disposed = true;
        }

        foreach (var subscription in _subscriptions)
            subscription.Dispose();
        lock (_transactions)
            _transactions.Clear();
    }

    private static bool IsRelevant(string name) =>
        name is Connection + "ConnectionOpened" or Connection + "ConnectionError"
            or Command + "CommandExecuted" or Command + "CommandError"
            or Transaction + "TransactionStarted" or Transaction + "TransactionCommitted"
            or Transaction + "TransactionRolledBack" or Transaction + "TransactionDisposed";

    private void Observe(string name, object payload)
    {
        switch (name)
        {
            case Connection + "ConnectionOpened":
                RecordDuration("ef.connection.open.success", payload);
                return;
            case Connection + "ConnectionError":
                RecordDuration("ef.connection.open.error", payload);
                return;
            case Command + "CommandExecuted":
            case Command + "CommandError":
                ObserveCommand(payload, name == Command + "CommandExecuted");
                return;
            case Transaction + "TransactionStarted":
                if (Property(payload, "Transaction") is DbTransaction started)
                {
                    lock (_transactions)
                    {
                        if (_transactions.Count < MaxTransactions)
                            _transactions.TryAdd(started, new(Stopwatch.GetTimestamp()));
                    }
                }

                return;
            case Transaction + "TransactionCommitted":
            case Transaction + "TransactionRolledBack":
            case Transaction + "TransactionDisposed":
                if (Property(payload, "Transaction") is DbTransaction ended)
                    EndTransaction(ended, payload, name);
                return;
        }
    }

    private void ObserveCommand(object payload, bool success)
    {
        if (Property(payload, "Command") is not DbCommand { Transaction: { } transaction } command)
            return;

        string? phase;
        var now = Stopwatch.GetTimestamp();
        lock (_transactions)
        {
            if (!_transactions.TryGetValue(transaction, out var tracked))
                return;
            var text = command.CommandText;
            var lockPhase = ClassifyLock(text);
            if (!tracked.IsAq && lockPhase is null)
                return;
            tracked.IsAq = true;
            phase = lockPhase ?? ClassifyAfterLock(text);
            if (success && lockPhase == "campaign_lock")
                tracked.CampaignAcquired ??= now;
            if (success && lockPhase == "target_lock")
                tracked.TargetAcquired ??= now;
        }
        RecordDuration("ef.aq.command." + phase + (success ? ".success" : ".error"), payload);
    }

    private static string? ClassifyLock(string text)
    {
        if (text.Contains("FOR SHARE OF code, presentation, form, settings, activity, project, workspace, tenant", StringComparison.Ordinal))
            return "authority_lock";
        if (text.Contains("FOR SHARE OF parent_group", StringComparison.Ordinal))
            return "parent_group_lock";
        if (text.Contains("FOR NO KEY UPDATE OF campaign", StringComparison.Ordinal))
            return "campaign_lock";
        if (text.Contains("FOR NO KEY UPDATE OF target", StringComparison.Ordinal))
            return "target_lock";
        return null;
    }

    private static string ClassifyAfterLock(string text)
    {
        if (text.Contains("pg_try_advisory_xact_lock", StringComparison.Ordinal))
            return "receipt_lock";
        if (text.Contains("INSERT INTO ", StringComparison.Ordinal) || text.Contains("UPDATE ", StringComparison.Ordinal)
            || text.Contains("DELETE FROM ", StringComparison.Ordinal))
            return "persist";
        if (text.Contains("submission_idempotenc", StringComparison.OrdinalIgnoreCase))
            return "receipt_read";
        if (text.Contains("published_survey_schem", StringComparison.OrdinalIgnoreCase))
            return "schema_read";
        return "other";
    }

    private void EndTransaction(DbTransaction transaction, object payload, string name)
    {
        TrackedTransaction? tracked;
        lock (_transactions)
        {
            if (!_transactions.Remove(transaction, out tracked) || !tracked.IsAq)
                return;
        }

        var end = Stopwatch.GetTimestamp();
        var outcome = name switch
        {
            Transaction + "TransactionCommitted" => "committed",
            Transaction + "TransactionRolledBack" => "rolled_back",
            _ => "disposed",
        };
        RecordDuration("ef.aq.transaction.end." + outcome, payload);
        record("ef.aq.transaction.occupied." + outcome, Stopwatch.GetElapsedTime(tracked.Started, end).TotalSeconds);
        if (tracked.CampaignAcquired is { } campaign)
            record("ef.aq.lock.campaign.held_until_end." + outcome, Stopwatch.GetElapsedTime(campaign, end).TotalSeconds);
        if (tracked.TargetAcquired is { } target)
            record("ef.aq.lock.target.held_until_end." + outcome, Stopwatch.GetElapsedTime(target, end).TotalSeconds);
    }

    private object? Property(object payload, string name) =>
        _properties.GetOrAdd((payload.GetType(), name), key => key.Item1.GetProperty(key.Item2))?.GetValue(payload);

    private void RecordDuration(string metric, object payload)
    {
        if (Property(payload, "Duration") is TimeSpan duration)
            record(metric, duration.TotalSeconds);
    }

    private sealed class EventObserver(EfPhaseMetrics owner) : IObserver<KeyValuePair<string, object?>>
    {
        public void OnNext(KeyValuePair<string, object?> item)
        {
            if (item.Value is { } payload)
                owner.Observe(item.Key, payload);
        }

        public void OnError(Exception error) { }
        public void OnCompleted() { }
    }

    private sealed class TrackedTransaction(long started)
    {
        internal long Started { get; } = started;
        internal bool IsAq { get; set; }
        internal long? CampaignAcquired { get; set; }
        internal long? TargetAcquired { get; set; }
    }
}
