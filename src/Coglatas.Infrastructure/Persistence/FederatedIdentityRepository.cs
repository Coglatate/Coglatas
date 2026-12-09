using System.Buffers.Binary;
using System.Data;
using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using System.Transactions;
using Coglatas.Application.Auth;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace Coglatas.Infrastructure.Persistence;

/// <summary>
/// A PostgreSQL-only authentication boundary, not a tenant-facing CRUD store.
/// Every operation requires the application-owned transaction. No operation
/// commits independently or changes the current Tenant scope.
/// </summary>
public sealed class FederatedIdentityRepository(AppDbContext dbContext) : IFederatedIdentityRepository
{
    public bool CanOwnSignInTransaction() =>
        dbContext.Database.IsNpgsql() &&
        dbContext.Database.CurrentTransaction is null &&
        Transaction.Current is null &&
        dbContext.Database.GetEnlistedTransaction() is null &&
        !dbContext.ChangeTracker.HasChanges();

    public async Task<FederatedConnection?> GetConnectionForUpdateAsync(
        Guid connectionId, CancellationToken cancellationToken = default)
    {
        await using var command = CreateTransactionCommand();
        command.CommandText = """
            SELECT c."Id", c."TenantId", c."Issuer", c."ClientId",
                   c."AllowedHostedDomains", c."Enabled", c."Revision"
            FROM federated_identity_connections c
            JOIN tenants t ON t."Id" = c."TenantId"
            WHERE c."Id" = @id AND t."Status" = 'Active' AND t."DeletedAt" IS NULL
            FOR SHARE OF c, t
            """;
        AddParameter(command, "id", connectionId);
        await using var reader = await command.ExecuteReaderAsync(CommandBehavior.SingleRow, cancellationToken);
        if (!await reader.ReadAsync(cancellationToken)) return null;

        return new FederatedConnection(
            reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2),
            reader.GetString(3), reader.GetFieldValue<string[]>(4), reader.GetBoolean(5), reader.GetGuid(6));
    }

    public async Task<FederatedIdentityLink?> GetLinkForUpdateAsync(
        FederatedIdentityKey key, CancellationToken cancellationToken = default)
    {
        await LockIdentityKeyAsync(key, cancellationToken);
        await using var command = CreateTransactionCommand();
        command.CommandText = """
            SELECT "UserId" FROM federated_identity_links
            WHERE "Issuer" = @issuer AND "Subject" = @subject
            FOR SHARE
            """;
        AddParameter(command, "issuer", key.Issuer);
        AddParameter(command, "subject", key.Subject);
        var value = await command.ExecuteScalarAsync(cancellationToken);
        return value is Guid userId ? new FederatedIdentityLink(key, userId) : null;
    }

    public async Task AddLinkAsync(FederatedIdentityLink link, CancellationToken cancellationToken = default)
    {
        await LockIdentityKeyAsync(link.Key, cancellationToken);
        await using var command = CreateTransactionCommand();
        command.CommandText = """
            INSERT INTO federated_identity_links ("Issuer", "Subject", "UserId")
            VALUES (@issuer, @subject, @userId)
            """;
        AddParameter(command, "issuer", link.Key.Issuer);
        AddParameter(command, "subject", link.Key.Subject);
        AddParameter(command, "userId", link.UserId);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public async Task<bool> HasActiveTenantMembershipForUpdateAsync(
        Guid tenantId, Guid userId, CancellationToken cancellationToken = default)
    {
        await using var command = CreateTransactionCommand();
        command.CommandText = """
            SELECT 1 FROM tenant_users
            WHERE "TenantId" = @tenantId AND "UserId" = @userId AND "Status" = 'Active'
            FOR SHARE
            """;
        AddParameter(command, "tenantId", tenantId);
        AddParameter(command, "userId", userId);
        return await command.ExecuteScalarAsync(cancellationToken) is int value && value == 1;
    }

    public async Task<bool> IsFederatedSessionCurrentAsync(
        Guid sessionId, Guid userId, CancellationToken cancellationToken = default)
    {
        if (!dbContext.Database.IsNpgsql()) return false;

        // This read uses current persisted authority, independent of the request's
        // selected Tenant and of EF's tracked account or membership snapshots.
        var connection = dbContext.Database.GetDbConnection();
        var openedHere = connection.State != ConnectionState.Open;
        if (openedHere) await dbContext.Database.OpenConnectionAsync(cancellationToken);
        try
        {
            await using var command = connection.CreateCommand();
            command.Transaction = dbContext.Database.CurrentTransaction?.GetDbTransaction();
            command.CommandText = """
                SELECT EXISTS (
                    SELECT 1
                    FROM sessions s
                    JOIN federated_identity_connections c
                      ON c."Id" = s."FederatedConnectionId"
                      AND c."Revision" = s."FederatedConnectionRevision"
                      AND c."Issuer" = s."FederatedIssuer"
                    JOIN federated_identity_links l
                      ON l."Issuer" = s."FederatedIssuer"
                      AND l."Subject" = s."FederatedSubject"
                      AND l."UserId" = s."UserId"
                    JOIN users u ON u."Id" = s."UserId"
                    JOIN tenants t ON t."Id" = c."TenantId"
                    JOIN tenant_users m ON m."TenantId" = t."Id" AND m."UserId" = u."Id"
                    WHERE s."Id" = @sessionId AND s."UserId" = @userId
                      AND s."RevokedAt" IS NULL
                      AND s."AccountGeneration" = u."SessionGeneration"
                      AND u."Status" = 'Active' AND u."DeletedAt" IS NULL
                      AND c."Enabled"
                      AND t."Status" = 'Active' AND t."DeletedAt" IS NULL
                      AND m."Status" = 'Active'
                )
                """;
            AddParameter(command, "sessionId", sessionId);
            AddParameter(command, "userId", userId);
            return await command.ExecuteScalarAsync(cancellationToken) is true;
        }
        finally
        {
            if (openedHere) await dbContext.Database.CloseConnectionAsync();
        }
    }

    public bool IsIdentityConflict(Exception exception)
    {
        var postgres = exception as PostgresException ??
            (exception as DbUpdateException)?.InnerException as PostgresException;
        return postgres is { SqlState: PostgresErrorCodes.UniqueViolation } &&
            postgres.ConstraintName is "PK_federated_identity_links" or "IX_users_Email" or "IX_users_NormalizedEmail";
    }

    private async Task LockIdentityKeyAsync(FederatedIdentityKey key, CancellationToken cancellationToken)
    {
        // A missing link has no row to lock. A stable, namespaced advisory key
        // serializes first-use across connections and application instances.
        // Hash collisions only serialize unrelated requests; ownership is always
        // resolved by the exact, case-sensitive database primary key.
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(
            $"coglatas:federated-identity:v1:{key.Issuer.Length}:{key.Issuer}{key.Subject}"));
        var lockKey = BinaryPrimitives.ReadInt64BigEndian(bytes);
        await using var command = CreateTransactionCommand();
        command.CommandText = "SELECT pg_advisory_xact_lock(@key)";
        AddParameter(command, "key", lockKey);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private DbCommand CreateTransactionCommand()
    {
        if (!dbContext.Database.IsNpgsql() || dbContext.Database.CurrentTransaction is not { } transaction)
        {
            throw new InvalidOperationException("Federated identity operations require a PostgreSQL transaction.");
        }

        var connection = dbContext.Database.GetDbConnection();
        if (connection.State != ConnectionState.Open)
        {
            throw new InvalidOperationException("Federated identity transaction connection is unavailable.");
        }

        var command = connection.CreateCommand();
        command.Transaction = transaction.GetDbTransaction();
        return command;
    }

    private static void AddParameter(DbCommand command, string name, object value)
    {
        var parameter = command.CreateParameter();
        parameter.ParameterName = name;
        parameter.Value = value;
        command.Parameters.Add(parameter);
    }
}
