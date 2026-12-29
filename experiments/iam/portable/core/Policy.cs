namespace Portable;

public enum Completeness { Unsupported, None, Partial, Redacted, Complete }
public enum Denial { Forbidden, Hidden, MembershipUnavailable }
public enum Interruption { Dependency, Stale, EvaluationUnavailable }

public sealed record Evidence(
    Completeness Explanation = Completeness.Unsupported,
    string? AuthorityRevision = null,
    string? PolicyRevision = null);

public abstract record Decision(Evidence Evidence)
{
    public sealed record Allowed(Evidence Evidence) : Decision(Evidence);
    public sealed record Denied(Denial Failure, Evidence Evidence) : Decision(Evidence);
    public sealed record Indeterminate(Interruption Failure) : Decision(new Evidence());
}

// Each adapter owns its authenticated context and typed operation.
public interface IPolicy<in T>
{
    Task<Decision> EvaluateAsync(T operation, CancellationToken cancellation);
}

public static class Evaluation
{
    public static async Task<Decision> CheckAsync<T>(
        this IPolicy<T> policy, T operation, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        Decision decision;
        try
        {
            decision = await policy.EvaluateAsync(operation, cancellation);
        }
        catch (TimeoutException)
        {
            decision = new Decision.Indeterminate(Interruption.Dependency);
        }
        cancellation.ThrowIfCancellationRequested();
        return decision;
    }
}
