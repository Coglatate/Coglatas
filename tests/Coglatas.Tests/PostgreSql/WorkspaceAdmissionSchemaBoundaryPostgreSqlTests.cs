using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;
using Npgsql;

namespace Coglatas.Tests.PostgreSql;

[Collection("PostgreSqlTaskV1")]
public sealed class WorkspaceAdmissionSchemaBoundaryPostgreSqlTests
{
    private static readonly DateTimeOffset NowUtc = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [PostgreSqlFact]
    public Task ExistingParentConstraintsRejectCrossWorkspaceAndUnknownIdentity() =>
        PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(
            PostgreSqlTestEnvironment.RequireConnectionString(), async connectionString =>
            {
                var (alpha, beta) = await SeedAsync(connectionString);
                await WorkspaceAdmissionSchemaQualification.PrepareAsync(connectionString);
                await using var connection = new NpgsqlConnection(connectionString);
                await connection.OpenAsync();
                var link = Guid.NewGuid();
                Assert.Equal(1, await InsertLinkAsync(connection, null, alpha, link));
                var request = Guid.NewGuid();
                Assert.Equal(1, await InsertRequestAsync(connection, null, alpha, link, request));
                Assert.Equal(1, await InsertCredentialAsync(connection, null, alpha, link, new string('A', 64)));

                var wrongWorkspace = await Assert.ThrowsAsync<PostgresException>(() =>
                    InsertLinkAsync(connection, null, alpha with { WorkspaceId = beta.WorkspaceId }, Guid.NewGuid()));
                Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, wrongWorkspace.SqlState);
                Assert.Equal("fk_admission_link_workspace_scope", wrongWorkspace.ConstraintName);

                var missingIssuer = await Assert.ThrowsAsync<PostgresException>(() =>
                    InsertLinkAsync(connection, null, alpha with { IssuerId = Guid.NewGuid() }, Guid.NewGuid()));
                Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, missingIssuer.SqlState);
                Assert.Equal("fk_admission_link_issuer", missingIssuer.ConstraintName);

                var missingApplicant = await Assert.ThrowsAsync<PostgresException>(() =>
                    InsertRequestAsync(connection, null, alpha with { ApplicantId = Guid.NewGuid() }, link, Guid.NewGuid()));
                Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, missingApplicant.SqlState);
                Assert.Equal("fk_admission_request_applicant", missingApplicant.ConstraintName);

                var missingReviewer = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(connection, null, """
                    UPDATE workspace_admission_requests
                    SET "Status"=1, "VersionNo"=2, "ReviewedByUserId"=@reviewer, "ReviewedAtUtc"=@now
                    WHERE "Id"=@request
                    """, ("reviewer", Guid.NewGuid()), ("now", NowUtc), ("request", request)));
                Assert.Equal(PostgresErrorCodes.ForeignKeyViolation, missingReviewer.SqlState);
                Assert.Equal("fk_admission_request_reviewer", missingReviewer.ConstraintName);

                Assert.Equal(1L, await CountAsync(connection, null, "workspace_admission_links"));
                Assert.Equal(1L, await CountAsync(connection, null, "workspace_admission_requests"));
                Assert.Equal(1L, await CountAsync(connection, null, "workspace_admission_credentials"));
            });

    [PostgreSqlFact]
    public async Task DraftTenantPoliciesSeparateAllAdmissionTablesAndRequireLocalContext()
    {
        var root = PostgreSqlTestEnvironment.RequireConnectionString();
        var role = "admission_rls_" + Guid.NewGuid().ToString("N");
        var password = Guid.NewGuid().ToString("N");
        try
        {
            await PostgreSqlMigrationTestDatabase.WithMigratedTemporaryDatabaseAsync(root, async database =>
            {
                var (alpha, beta) = await SeedAsync(database);
                await WorkspaceAdmissionSchemaQualification.PrepareAsync(database);
                var alphaLink = Guid.NewGuid();
                var betaLink = Guid.NewGuid();
                var betaUnused = Guid.NewGuid();
                var alphaRequest = Guid.NewGuid();
                var betaRequest = Guid.NewGuid();

                await using (var owner = new NpgsqlConnection(database))
                {
                    await owner.OpenAsync();
                    Assert.Equal(1, await InsertLinkAsync(owner, null, alpha, alphaLink));
                    Assert.Equal(1, await InsertLinkAsync(owner, null, beta, betaLink));
                    Assert.Equal(1, await InsertLinkAsync(owner, null, beta, betaUnused));
                    Assert.Equal(1, await InsertRequestAsync(owner, null, alpha, alphaLink, alphaRequest));
                    Assert.Equal(1, await InsertRequestAsync(owner, null, beta, betaLink, betaRequest));
                    Assert.Equal(1, await InsertCredentialAsync(owner, null, alpha, alphaLink, new string('A', 64)));
                    Assert.Equal(1, await InsertCredentialAsync(owner, null, beta, betaLink, new string('B', 64)));
                }

                // Fixture policies only. A real runtime identity and per-operation
                // policy approval remain separate from Tenant filtering.
                await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, $"""
                    CREATE ROLE "{role}" LOGIN PASSWORD '{password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
                    GRANT USAGE ON SCHEMA public TO "{role}";
                    GRANT SELECT, INSERT, UPDATE ON workspace_admission_links, workspace_admission_requests TO "{role}";
                    GRANT SELECT, INSERT ON workspace_admission_credentials TO "{role}";
                    """);
                foreach (var table in Tables)
                    await PostgreSqlMigrationTestDatabase.ExecuteAsync(database, $"""
                        ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;
                        ALTER TABLE {table} FORCE ROW LEVEL SECURITY;
                        CREATE POLICY admission_fixture_tenant ON {table} TO "{role}"
                            USING ("TenantId"::text = current_setting('coglatas.tenant_id', true))
                            WITH CHECK ("TenantId"::text = current_setting('coglatas.tenant_id', true));
                        """);

                var app = new NpgsqlConnectionStringBuilder(database)
                {
                    Username = role, Password = password, MaxPoolSize = 1, Multiplexing = false
                }.ConnectionString;
                await using var connection = new NpgsqlConnection(app);
                await connection.OpenAsync();
                try
                {
                    Assert.True(await PostgreSqlMigrationTestDatabase.ScalarAsync<bool>(database, """
                        SELECT NOT rolsuper AND NOT rolbypassrls FROM pg_roles WHERE rolname=@role
                        """, ("role", role)));
                    Assert.Equal(3L, await PostgreSqlMigrationTestDatabase.ScalarAsync<long>(database, """
                        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                        WHERE n.nspname='public' AND c.relname IN
                            ('workspace_admission_links','workspace_admission_requests','workspace_admission_credentials')
                            AND c.relrowsecurity AND c.relforcerowsecurity
                        """));
                    foreach (var table in Tables)
                        Assert.Equal(0L, await CountAsync(connection, null, table));

                    await using (var transaction = await connection.BeginTransactionAsync())
                    {
                        await SetTenantAsync(connection, transaction, alpha.TenantId);
                        foreach (var table in Tables)
                            Assert.Equal(1L, await CountAsync(connection, transaction, table));
                        await AssertVisibleCredentialAsync(connection, transaction, alpha.TenantId, alphaLink);
                        Assert.Equal(0, await ExecuteAsync(connection, transaction, """
                            UPDATE workspace_admission_links SET "VersionNo"=2 WHERE "Id"=@id
                            """, ("id", betaLink)));
                        Assert.Equal(0, await ExecuteAsync(connection, transaction, """
                            UPDATE workspace_admission_requests SET "VersionNo"=2 WHERE "Id"=@id
                            """, ("id", betaRequest)));
                        Assert.Equal(1, await ExecuteAsync(connection, transaction, """
                            UPDATE workspace_admission_links SET "VersionNo"=2 WHERE "Id"=@id
                            """, ("id", alphaLink)));
                        await transaction.RollbackAsync();
                    }

                    await AssertPolicyDenialAsync(connection, alpha.TenantId, tx =>
                        InsertLinkAsync(connection, tx, beta, Guid.NewGuid()));
                    await AssertPolicyDenialAsync(connection, alpha.TenantId, tx =>
                        InsertRequestAsync(connection, tx, beta, betaUnused, Guid.NewGuid()));
                    await AssertPolicyDenialAsync(connection, alpha.TenantId, tx =>
                        InsertCredentialAsync(connection, tx, beta, betaUnused, new string('C', 64)));

                    await using (var transaction = await connection.BeginTransactionAsync())
                    {
                        await SetTenantAsync(connection, transaction, beta.TenantId);
                        Assert.Equal(2L, await CountAsync(connection, transaction, "workspace_admission_links"));
                        Assert.Equal(1L, await CountAsync(connection, transaction, "workspace_admission_requests"));
                        Assert.Equal(1L, await CountAsync(connection, transaction, "workspace_admission_credentials"));
                        await AssertVisibleCredentialAsync(connection, transaction, beta.TenantId, betaLink);
                        Assert.Equal(1, await InsertRequestAsync(connection, transaction, beta, betaUnused, Guid.NewGuid()));
                        Assert.Equal(1, await InsertCredentialAsync(connection, transaction, beta, betaUnused, new string('C', 64)));
                        await transaction.RollbackAsync();
                    }

                    foreach (var table in Tables)
                        Assert.Equal(0L, await CountAsync(connection, null, table));
                    await using (var transaction = await connection.BeginTransactionAsync())
                    {
                        await SetTenantAsync(connection, transaction, alpha.TenantId);
                        var error = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(connection, transaction, """
                            UPDATE workspace_admission_credentials SET "TokenHash"=@hash WHERE "LinkId"=@id
                            """, ("hash", new string('D', 64)), ("id", alphaLink)));
                        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
                        await transaction.RollbackAsync();
                    }
                }
                finally { NpgsqlConnection.ClearPool(connection); }
            });
        }
        finally
        {
            await PostgreSqlMigrationTestDatabase.ExecuteAsync(root, $"DROP ROLE IF EXISTS \"{role}\"");
        }
    }

    private static readonly string[] Tables =
        ["workspace_admission_links", "workspace_admission_requests", "workspace_admission_credentials"];

    private static async Task<(Parent Alpha, Parent Beta)> SeedAsync(string connectionString)
    {
        await using var db = PostgreSqlMigrationTestDatabase.CreatePlatformContext(connectionString);
        Parent Add(string suffix)
        {
            var tenant = new Tenant(Guid.NewGuid())
            {
                Name = "Admission schema " + suffix, DisplayName = "Admission schema " + suffix,
                Slug = "admission-schema-" + suffix, Status = TenantStatus.Active
            };
            var issuer = new User
            {
                DisplayName = "Synthetic issuer", Email = "issuer-" + suffix + "@example.invalid",
                NormalizedEmail = ("issuer-" + suffix + "@example.invalid").ToUpperInvariant(), Status = UserStatus.Active
            };
            var applicant = new User
            {
                DisplayName = "Synthetic applicant", Email = "applicant-" + suffix + "@example.invalid",
                NormalizedEmail = ("applicant-" + suffix + "@example.invalid").ToUpperInvariant(), Status = UserStatus.Active
            };
            var workspace = new Workspace
            {
                TenantId = tenant.Id, Name = "Admission schema", Slug = "admission-schema-" + suffix,
                CreatedByUserId = issuer.Id, Status = WorkspaceStatus.Active
            };
            db.Tenants.Add(tenant);
            db.Users.AddRange(issuer, applicant);
            db.Workspaces.Add(workspace);
            return new Parent(tenant.Id, workspace.Id, issuer.Id, applicant.Id);
        }

        var alpha = Add("alpha");
        var beta = Add("beta");
        await db.SaveChangesAsync();
        return (alpha, beta);
    }

    private static Task<int> InsertLinkAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction,
        Parent parent, Guid link) =>
        ExecuteAsync(connection, transaction, """
            INSERT INTO workspace_admission_links
                ("TenantId","WorkspaceId","Id","IssuerUserId","RequestLimit","SubmittedRequestCount","VersionNo",
                 "IssuedAtUtc","ExpiresAtUtc","ChangedAtUtc")
            VALUES (@tenant,@workspace,@link,@issuer,2,0,1,@now,@expires,@now)
            """, ("tenant", parent.TenantId), ("workspace", parent.WorkspaceId), ("link", link),
            ("issuer", parent.IssuerId), ("now", NowUtc), ("expires", NowUtc.AddDays(1)));

    private static Task<int> InsertRequestAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction,
        Parent parent, Guid link, Guid request) =>
        ExecuteAsync(connection, transaction, """
            INSERT INTO workspace_admission_requests
                ("TenantId","WorkspaceId","LinkId","Id","ApplicantUserId","RequestedAtUtc","Status","VersionNo")
            VALUES (@tenant,@workspace,@link,@request,@applicant,@now,0,1)
            """, ("tenant", parent.TenantId), ("workspace", parent.WorkspaceId), ("link", link),
            ("request", request), ("applicant", parent.ApplicantId), ("now", NowUtc));

    private static Task<int> InsertCredentialAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction,
        Parent parent, Guid link, string hash) =>
        ExecuteAsync(connection, transaction, """
            INSERT INTO workspace_admission_credentials ("TenantId","WorkspaceId","LinkId","TokenHash")
            VALUES (@tenant,@workspace,@link,@hash)
            """, ("tenant", parent.TenantId), ("workspace", parent.WorkspaceId), ("link", link), ("hash", hash));

    private static async Task AssertPolicyDenialAsync(NpgsqlConnection connection, Guid tenantId,
        Func<NpgsqlTransaction, Task<int>> operation)
    {
        await using var transaction = await connection.BeginTransactionAsync();
        await SetTenantAsync(connection, transaction, tenantId);
        var error = await Assert.ThrowsAsync<PostgresException>(() => operation(transaction));
        Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
        Assert.Contains("row-level security policy", error.MessageText, StringComparison.Ordinal);
        await transaction.RollbackAsync();
    }

    private static async Task AssertVisibleCredentialAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        Guid tenantId, Guid linkId)
    {
        await using var command = new NpgsqlCommand("""
            SELECT "TenantId", "LinkId" FROM workspace_admission_credentials
            """, connection, transaction);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        Assert.Equal(tenantId, reader.GetGuid(0));
        Assert.Equal(linkId, reader.GetGuid(1));
        Assert.False(await reader.ReadAsync());
    }

    private static async Task SetTenantAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid tenantId)
    {
        await using var command = new NpgsqlCommand("SELECT set_config('coglatas.tenant_id',@tenant,true)",
            connection, transaction);
        command.Parameters.AddWithValue("tenant", tenantId.ToString());
        await command.ExecuteScalarAsync();
    }

    private static async Task<long> CountAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string table)
    {
        await using var command = new NpgsqlCommand("SELECT count(*) FROM " + table, connection, transaction);
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<int> ExecuteAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql,
        params (string Name, object Value)[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value);
        return await command.ExecuteNonQueryAsync();
    }

    private sealed record Parent(Guid TenantId, Guid WorkspaceId, Guid IssuerId, Guid ApplicantId);
}
