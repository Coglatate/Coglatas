using System;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Coyote.Specifications;
using Microsoft.Coyote.SystematicTesting;

public static class TerminalRace
{
    [Test]
    public static Task AtomicCompletion() => RunAsync(false);

    [Test]
    public static Task DuplicateCompletion() => RunAsync(true);

    // Run the unrewritten executable to compare against explicit coordination.
    public static async Task Main()
    {
        var bothObservedOpen = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var arrivals = 0;
        var notifications = await CompeteAsync(true, () =>
        {
            if (Interlocked.Increment(ref arrivals) == 2)
            {
                bothObservedOpen.SetResult();
            }

            return bothObservedOpen.Task;
        }).WaitAsync(TimeSpan.FromSeconds(10));
        if (notifications != 2 || await CompeteAsync(false) != 1)
        {
            throw new InvalidOperationException("Unexpected terminal notification counts.");
        }

        Console.WriteLine("Barrier reproduced two terminal notifications. The atomic claim produced one.");
    }

    private static async Task RunAsync(bool splitClaim)
    {
        var notifications = await CompeteAsync(splitClaim);
        Specification.Assert(notifications == 1, "Expected one terminal notification, observed {0}.", notifications);
    }

    private static async Task<int> CompeteAsync(bool splitClaim, Func<Task>? afterRead = null)
    {
        const int completed = 1;
        const int cancelled = 2;
        var terminalResult = 0;
        var notifications = 0;

        async Task FinishAsync(int outcome)
        {
            if (splitClaim)
            {
                if (Volatile.Read(ref terminalResult) != 0)
                {
                    return;
                }

                if (afterRead is null)
                {
                    await Task.Yield();
                }
                else
                {
                    await afterRead();
                }
                Volatile.Write(ref terminalResult, outcome);
            }
            else if (Interlocked.CompareExchange(ref terminalResult, outcome, 0) != 0)
            {
                return;
            }

            Interlocked.Increment(ref notifications);
        }

        await Task.WhenAll(Task.Run(() => FinishAsync(completed)), Task.Run(() => FinishAsync(cancelled)));
        Specification.Assert(terminalResult is completed or cancelled, "Expected a terminal result.");
        return notifications;
    }
}
