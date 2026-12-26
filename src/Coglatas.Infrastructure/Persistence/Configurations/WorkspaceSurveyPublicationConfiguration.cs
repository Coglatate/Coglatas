using Coglatas.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Coglatas.Infrastructure.Persistence.Configurations;

public sealed class WorkspaceSurveyPublicationConfiguration : IEntityTypeConfiguration<WorkspaceSurveyPublication>
{
    public void Configure(EntityTypeBuilder<WorkspaceSurveyPublication> builder)
    {
        builder.ToTable("workspace_survey_publications", table =>
            table.HasCheckConstraint("CK_workspace_survey_publications_reception_window",
                """ "ReceptionOpensAtUtc" IS NULL OR "ReceptionClosesAtUtc" IS NULL OR "ReceptionOpensAtUtc" < "ReceptionClosesAtUtc" """));
        builder.ConfigureEntity();
        builder.Property(publication => publication.VersionNo).IsConcurrencyToken();
        builder.HasAlternateKey(publication => new { publication.Id, publication.TenantId });
        builder.HasAlternateKey(publication => new { publication.Id, publication.TenantId, publication.FormDefinitionId });
        builder.HasIndex(publication => new { publication.TenantId, publication.FormDefinitionId }).IsUnique();
        builder.HasOne<FormVersion>().WithMany()
            .HasForeignKey(publication => new { publication.FormVersionId, publication.TenantId, publication.FormDefinitionId })
            .HasPrincipalKey(version => new { version.Id, version.TenantId, version.FormDefinitionId })
            .OnDelete(DeleteBehavior.Restrict);
    }
}
