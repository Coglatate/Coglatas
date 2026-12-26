using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class SharedRegistrationLinkConfiguration : IEntityTypeConfiguration<SharedRegistrationLink>
{
    public void Configure(EntityTypeBuilder<SharedRegistrationLink> builder)
    {
        builder.ToTable("shared_registration_links", table =>
        {
            table.HasCheckConstraint("CK_shared_registration_links_capacity", "\"RegistrationLimit\" >= 1 AND \"RegistrationLimit\" <= 500 AND \"RegistrationCount\" >= 0 AND \"RegistrationCount\" <= \"RegistrationLimit\" AND \"VersionNo\" > 0");
            table.HasCheckConstraint("CK_shared_registration_links_dates", "\"ExpiresAtUtc\" > \"IssuedAtUtc\" AND (\"RevokedAtUtc\" IS NULL OR \"RevokedAtUtc\" >= \"IssuedAtUtc\")");
            table.HasCheckConstraint("CK_shared_registration_links_hash", "\"TokenHash\" ~ '^[0-9A-F]{64}$'");
        });
        builder.ConfigureAuditableEntity();
        builder.Property(row => row.IssuedAtUtc);
        builder.Property(row => row.TokenHash).HasMaxLength(64).IsRequired();
        builder.Property(row => row.VersionNo).IsConcurrencyToken();
        builder.HasIndex(row => row.TokenHash).IsUnique();
        builder.HasIndex(row => new { row.TenantId, row.WorkspaceId, row.IssuedAtUtc, row.Id })
            .HasDatabaseName("IX_shared_registration_links_scope_issue");
        builder.HasOne<Tenant>().WithMany().HasForeignKey(row => row.TenantId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<User>().WithMany().HasForeignKey(row => row.IssuedByUserId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<Workspace>().WithMany().HasForeignKey(row => new { row.TenantId, row.WorkspaceId })
            .HasPrincipalKey(row => new { row.TenantId, row.Id }).OnDelete(DeleteBehavior.Restrict);
    }
}
