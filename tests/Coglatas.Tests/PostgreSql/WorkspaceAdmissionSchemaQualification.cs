using Coglatas.Infrastructure.MembershipAdmission;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Tests.PostgreSql;

/// <summary>
/// Test-only preparation on a migrated disposable database. This is not a
/// product migration or approved RLS policy. Parent keys already exist in the
/// normal migrated model; no parent table or historical catalogue is changed.
/// </summary>
internal static class WorkspaceAdmissionSchemaQualification
{
    public static Task AddParentConstraintsAsync(string connectionString) =>
        PostgreSqlMigrationTestDatabase.ExecuteAsync(connectionString, """
            ALTER TABLE workspace_admission_links
                ADD CONSTRAINT fk_admission_link_tenant FOREIGN KEY ("TenantId") REFERENCES tenants ("Id") ON DELETE RESTRICT,
                ADD CONSTRAINT fk_admission_link_workspace_scope FOREIGN KEY ("WorkspaceId", "TenantId")
                    REFERENCES workspaces ("Id", "TenantId") ON DELETE RESTRICT,
                ADD CONSTRAINT fk_admission_link_issuer FOREIGN KEY ("IssuerUserId") REFERENCES users ("Id") ON DELETE RESTRICT,
                ADD CONSTRAINT fk_admission_link_revoker FOREIGN KEY ("RevokedByUserId") REFERENCES users ("Id") ON DELETE RESTRICT;
            ALTER TABLE workspace_admission_requests
                ADD CONSTRAINT fk_admission_request_applicant FOREIGN KEY ("ApplicantUserId") REFERENCES users ("Id") ON DELETE RESTRICT,
                ADD CONSTRAINT fk_admission_request_reviewer FOREIGN KEY ("ReviewedByUserId") REFERENCES users ("Id") ON DELETE RESTRICT;
            """);

    public static async Task PrepareAsync(string connectionString)
    {
        await using var schema = new SchemaContext(new DbContextOptionsBuilder<SchemaContext>()
            .UseNpgsql(connectionString).Options);
        await PostgreSqlMigrationTestDatabase.ExecuteAsync(connectionString, schema.Database.GenerateCreateScript());
        await AddParentConstraintsAsync(connectionString);
    }

    private sealed class SchemaContext(DbContextOptions<SchemaContext> options) : DbContext(options)
    {
        protected override void OnModelCreating(ModelBuilder modelBuilder) =>
            WorkspaceAdmissionPersistenceModel.Configure(modelBuilder);
    }
}
