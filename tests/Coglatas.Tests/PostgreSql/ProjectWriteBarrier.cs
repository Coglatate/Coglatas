using System.Diagnostics;

namespace Coglatas.Tests.PostgreSql;

internal static class ProjectWriteBarrier
{
    // Only the isolated fixture database has this trigger. The application, its
    // transaction and the writer use separate backends. No elapsed delay decides order.
    internal static async Task InstallBarrierAsync(string database, bool activationFirst, bool taskDetails = false)
    {
        await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, """
            CREATE FUNCTION pause_project_write() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                PERFORM pg_advisory_xact_lock(3899, 3904);
                RETURN NEW;
            END;
            $$
            """);
        var sql = activationFirst
            ? """
              CREATE CONSTRAINT TRIGGER pause_commit AFTER UPDATE ON projects
              DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pause_project_write()
              """
            : """
              CREATE TRIGGER pause_save BEFORE UPDATE ON projects
              FOR EACH ROW EXECUTE FUNCTION pause_project_write()
              """;
        await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, taskDetails
            ? sql.Replace(" ON projects", " ON task_items", StringComparison.Ordinal) : sql);
    }

    internal static async Task<int> WaitForBlockedBackendAsync(string database, int blocker, Task pending)
    {
        var timer = Stopwatch.StartNew();
        while (!pending.IsCompleted && timer.Elapsed < TimeSpan.FromSeconds(15))
        {
            var waiting = await PostgreSqlMigrationTestDatabase.ScalarAsync<int>(database, """
                SELECT COALESCE((SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                  AND wait_event_type='Lock' AND @blocker=ANY(pg_blocking_pids(pid)) LIMIT 1), 0)
                """, ("blocker", blocker));
            if (waiting != 0) return waiting;
            await Task.Delay(25);
        }

        throw new TimeoutException("The expected Project write lock wait was not observed.");
    }
}
