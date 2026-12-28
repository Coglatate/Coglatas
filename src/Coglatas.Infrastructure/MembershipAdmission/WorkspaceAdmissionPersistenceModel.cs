using Coglatas.Domain.Entities;
using Coglatas.Domain.MembershipAdmission;
using Microsoft.EntityFrameworkCore;

namespace Coglatas.Infrastructure.MembershipAdmission;

/// <summary>
/// Isolated candidate model only. Deliberately not an automatically discovered
/// IEntityTypeConfiguration and not registered in the production AppDbContext.
/// </summary>
public static class WorkspaceAdmissionPersistenceModel
{
    public static void Configure(ModelBuilder modelBuilder)
    {
        var link = modelBuilder.Entity<WorkspaceAdmissionLink>();
        link.ToTable("workspace_admission_links", table =>
        {
            table.HasCheckConstraint("ck_admission_link_capacity", """
                "RequestLimit" BETWEEN 1 AND 500 AND "SubmittedRequestCount" BETWEEN 0 AND "RequestLimit"
                """);
            table.HasCheckConstraint("ck_admission_link_time", """
                "ExpiresAtUtc" > "IssuedAtUtc" AND
                "ExpiresAtUtc" <= "IssuedAtUtc" + interval '720 hours' AND
                "ChangedAtUtc" >= "IssuedAtUtc"
                """);
            table.HasCheckConstraint("ck_admission_link_version", """
                "VersionNo" >= 1
                """);
            table.HasCheckConstraint("ck_admission_link_revocation", """
                ("RevokedAtUtc" IS NULL AND "RevokedByUserId" IS NULL) OR
                ("RevokedAtUtc" IS NOT NULL AND "RevokedByUserId" IS NOT NULL AND
                 "RevokedAtUtc" = "ChangedAtUtc")
                """);
        });
        // Map immutable scalars for constructor binding.
        link.Property(item => item.TenantId);
        link.Property(item => item.WorkspaceId);
        link.Property(item => item.RequestLimit);
        link.Property(item => item.IssuedAtUtc);
        link.Property(item => item.ExpiresAtUtc);
        link.HasKey(item => new { item.TenantId, item.WorkspaceId, item.Id });
        link.Property(item => item.Id).ValueGeneratedNever();
        link.Property(item => item.VersionNo).IsConcurrencyToken();
        link.HasIndex(item => new { item.TenantId, item.WorkspaceId, item.IssuedAtUtc, item.Id });
        link.Ignore(item => item.Scope);
        link.Ignore(item => item.ProposedRole);

        var request = modelBuilder.Entity<WorkspaceAdmissionRequest>();
        request.ToTable("workspace_admission_requests", table =>
        {
            table.HasCheckConstraint("ck_admission_request_version", """
                "VersionNo" >= 1
                """);
            table.HasCheckConstraint("ck_admission_request_review", """
                ("Status" = 0 AND "ReviewedByUserId" IS NULL AND "ReviewedAtUtc" IS NULL) OR
                ("Status" IN (1, 2) AND "ReviewedByUserId" IS NOT NULL AND
                 "ReviewedAtUtc" IS NOT NULL AND "ReviewedAtUtc" >= "RequestedAtUtc" AND
                 "ReviewedByUserId" <> "ApplicantUserId")
                """);
        });
        request.Property(item => item.TenantId);
        request.Property(item => item.WorkspaceId);
        request.Property(item => item.LinkId);
        request.Property(item => item.ApplicantUserId);
        request.Property(item => item.RequestedAtUtc);
        request.HasKey(item => new { item.TenantId, item.WorkspaceId, item.LinkId, item.Id });
        request.Property(item => item.Id).ValueGeneratedNever();
        request.Property(item => item.VersionNo).IsConcurrencyToken();
        request.HasIndex(item => new { item.TenantId, item.WorkspaceId, item.RequestedAtUtc, item.LinkId, item.Id });
        request.Property(item => item.Status).HasConversion<int>();
        request.Ignore(item => item.Scope);
        request.HasIndex(item => new { item.TenantId, item.WorkspaceId, item.LinkId, item.ApplicantUserId }).IsUnique();
        request.HasOne<WorkspaceAdmissionLink>().WithMany()
            .HasForeignKey(item => new { item.TenantId, item.WorkspaceId, item.LinkId })
            .OnDelete(DeleteBehavior.Restrict);

        var credential = modelBuilder.Entity<WorkspaceAdmissionStoredCredential>();
        credential.ToTable("workspace_admission_credentials", table =>
            table.HasCheckConstraint("ck_admission_credential_hash", """
                "TokenHash" ~ '^[0-9A-F]{64}$'
                """));
        credential.HasKey(item => new { item.TenantId, item.WorkspaceId, item.LinkId });
        credential.Property(item => item.TokenHash).HasMaxLength(64).IsRequired();
        credential.HasIndex(item => item.TokenHash).IsUnique();
        credential.HasOne<WorkspaceAdmissionLink>().WithOne()
            .HasForeignKey<WorkspaceAdmissionStoredCredential>(item =>
                new { item.TenantId, item.WorkspaceId, item.LinkId })
            .OnDelete(DeleteBehavior.Restrict);
    }

    /// <summary>
    /// Candidate parent constraints for a model that already contains the
    /// canonical identity entities. Not registered in production AppDbContext.
    /// The existing Workspace alternate key is (Id, TenantId).
    /// </summary>
    public static void ConfigureExistingParents(ModelBuilder modelBuilder)
    {
        var link = modelBuilder.Entity<WorkspaceAdmissionLink>();
        link.HasOne<Tenant>().WithMany().HasForeignKey(item => item.TenantId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_link_tenant");
        link.HasOne<Workspace>().WithMany().HasForeignKey(item => new { item.WorkspaceId, item.TenantId })
            .HasPrincipalKey(workspace => new { workspace.Id, workspace.TenantId })
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_link_workspace_scope");
        link.HasOne<User>().WithMany().HasForeignKey(item => item.IssuerUserId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_link_issuer");
        link.HasOne<User>().WithMany().HasForeignKey(item => item.RevokedByUserId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_link_revoker");

        var request = modelBuilder.Entity<WorkspaceAdmissionRequest>();
        request.HasOne<User>().WithMany().HasForeignKey(item => item.ApplicantUserId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_request_applicant");
        request.HasOne<User>().WithMany().HasForeignKey(item => item.ReviewedByUserId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("fk_admission_request_reviewer");
    }
}
