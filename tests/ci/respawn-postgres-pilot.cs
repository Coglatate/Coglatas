#:property PublishAot=false
#:package Npgsql@10.0.4
#:package Respawn@7.0.0

using System.Diagnostics;
using Npgsql;
using Respawn;

var skipReset = args.Length == 3 && args[2] == "--skip-reset";
if ((args.Length != 2 && !skipReset) || !int.TryParse(args[0], out var port) || port is < 1024 or > 65535)
    throw new ArgumentException("Supply the loopback port and data directory of the disposable cluster.");

var password = Environment.GetEnvironmentVariable("COGLATAS_PILOT_POSTGRES_PASSWORD");
ArgumentException.ThrowIfNullOrWhiteSpace(password);
var connection = new NpgsqlConnectionStringBuilder
{
    Host = "127.0.0.1", Port = port, Database = "postgres", Username = "coglatas_pilot",
    Password = password, Pooling = false, Timeout = 5, CommandTimeout = 10
};
await using var coordinator = await ConnectAsync(connection.ConnectionString);
var actualDirectory = (string)(await ScalarAsync(coordinator, "SHOW data_directory"))!;
if (!Path.GetFullPath(actualDirectory).Equals(Path.GetFullPath(args[1]), StringComparison.OrdinalIgnoreCase))
    throw new InvalidOperationException("The connected cluster does not match the disposable data directory.");

var databasePrefix = $"coglatas_reset_{Guid.NewGuid():N}";
var firstName = $"{databasePrefix}_a";
var secondName = $"{databasePrefix}_b";
await ExecuteAsync(coordinator, $"CREATE DATABASE {firstName}");
await ExecuteAsync(coordinator, $"CREATE DATABASE {secondName}");
connection.Database = firstName;
await using var first = await ConnectAsync(connection.ConnectionString);
await using var blocker = await ConnectAsync(connection.ConnectionString);
connection.Database = secondName;
await using var second = await ConnectAsync(connection.ConnectionString);

const string schema = """
    CREATE TABLE fixture_seed (label text PRIMARY KEY);
    INSERT INTO fixture_seed VALUES ('retained');
    CREATE TABLE fixture_response (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY);
    CREATE TABLE fixture_answer (response_id bigint REFERENCES fixture_response(id), label text NOT NULL);
    """;
await Task.WhenAll(ExecuteAsync(first, schema), ExecuteAsync(second, schema));

const string firstAnswer = "INSERT INTO fixture_answer VALUES (1, 'first worker')";
const string secondAnswer = "INSERT INTO fixture_answer VALUES (1, 'second worker')";
const string insertResponse = "INSERT INTO fixture_response DEFAULT VALUES RETURNING id";
Require((long)(await ScalarAsync(first, insertResponse))! == 1, "Unexpected first worker identity.");
Require((long)(await ScalarAsync(second, insertResponse))! == 1, "Unexpected second worker identity.");
await Task.WhenAll(ExecuteAsync(first, firstAnswer), ExecuteAsync(second, secondAnswer));
Require((string?)await ScalarAsync(first, "SELECT label FROM fixture_answer") == "first worker", "First worker leaked.");
Require((string?)await ScalarAsync(second, "SELECT label FROM fixture_answer") == "second worker", "Second worker leaked.");

await using (var transaction = await first.BeginTransactionAsync())
{
    await using var staged = new NpgsqlCommand("INSERT INTO fixture_answer VALUES (1, 'cancelled worker')", first, transaction);
    await staged.ExecuteNonQueryAsync();
    using var cancellation = new CancellationTokenSource();
    cancellation.Cancel();
    try
    {
        await staged.ExecuteNonQueryAsync(cancellation.Token);
        throw new InvalidOperationException("The explicit cancellation was not observed.");
    }
    catch (OperationCanceledException)
    {
        // Disposing the uncommitted transaction rolls back the staged row.
    }
}
Require((long)(await ScalarAsync(first, "SELECT count(*) FROM fixture_answer"))! == 1,
    "A cancelled worker left a staged answer.");

var resetter = await Respawner.CreateAsync(first, new RespawnerOptions
{
    DbAdapter = DbAdapter.Postgres,
    SchemasToInclude = ["public"],
    TablesToIgnore = ["fixture_seed"],
    WithReseed = true
});
await VerifyActiveResetCancellationAsync();

var elapsed = Stopwatch.StartNew();
if (!skipReset) await resetter.ResetAsync(first);
Console.WriteLine($"Respawn reset: {elapsed.Elapsed.TotalMilliseconds:F1} ms.");
await VerifyResetAsync(first);
Require((string?)await ScalarAsync(second, "SELECT label FROM fixture_answer") == "second worker",
    "First worker reset affected the second database.");

elapsed.Restart();
await ExecuteAsync(second, "TRUNCATE fixture_answer, fixture_response RESTART IDENTITY");
Console.WriteLine($"Explicit reset: {elapsed.Elapsed.TotalMilliseconds:F1} ms.");
await VerifyResetAsync(second);
Console.WriteLine("Both isolated resets preserved seed data and restarted the identity.");

async Task VerifyActiveResetCancellationAsync()
{
    await using var barrier = await blocker.BeginTransactionAsync();
    await ExecuteAsync(blocker, "LOCK TABLE fixture_response IN ACCESS EXCLUSIVE MODE");
    var pending = resetter.ResetAsync(first);
    var start = Stopwatch.StartNew();
    try
    {
        while (!(bool)(await ScalarAsync(coordinator,
                   $"SELECT {blocker.ProcessID} = ANY(pg_blocking_pids({first.ProcessID}))"))!)
        {
            Require(!pending.IsCompleted && start.Elapsed < TimeSpan.FromSeconds(5),
                "The reset did not reach the PostgreSQL lock barrier.");
            await Task.Delay(25);
        }

        Require((bool)(await ScalarAsync(coordinator, $"SELECT pg_cancel_backend({first.ProcessID})"))!,
            "PostgreSQL did not accept cancellation for the reset connection.");
        try
        {
            await pending;
            throw new InvalidOperationException("The active reset completed despite cancellation.");
        }
        catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.QueryCanceled)
        {
            Console.WriteLine($"PostgreSQL cancelled the blocked Respawn reset after {start.Elapsed.TotalMilliseconds:F1} ms.");
        }
    }
    finally
    {
        await barrier.RollbackAsync();
    }

    Require((string?)await ScalarAsync(first, "SELECT label FROM fixture_answer") == "first worker",
        "The cancelled reset removed the answer.");
    Require((long)(await ScalarAsync(first, "SELECT id FROM fixture_response"))! == 1,
        "The cancelled reset removed the response.");
    Require((string?)await ScalarAsync(second, "SELECT label FROM fixture_answer") == "second worker",
        "The cancelled reset affected the other database.");
}

async Task VerifyResetAsync(NpgsqlConnection database)
{
    Require((long)(await ScalarAsync(database, "SELECT count(*) FROM fixture_answer"))! == 0, "Answer survived reset.");
    Require((long)(await ScalarAsync(database, "SELECT count(*) FROM fixture_response"))! == 0, "Response survived reset.");
    Require((string?)await ScalarAsync(database, "SELECT label FROM fixture_seed") == "retained", "Seed was lost.");
    Require((long)(await ScalarAsync(database, insertResponse))! == 1, "Identity was not reset.");
}

static async Task<NpgsqlConnection> ConnectAsync(string connectionString)
{
    var database = new NpgsqlConnection(connectionString);
    try
    {
        await database.OpenAsync();
        return database;
    }
    catch
    {
        await database.DisposeAsync();
        throw;
    }
}

static async Task ExecuteAsync(NpgsqlConnection database, string sql)
{
    await using var command = new NpgsqlCommand(sql, database);
    await command.ExecuteNonQueryAsync();
}

static async Task<object?> ScalarAsync(NpgsqlConnection database, string sql)
{
    await using var command = new NpgsqlCommand(sql, database);
    return await command.ExecuteScalarAsync();
}

static void Require(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}
