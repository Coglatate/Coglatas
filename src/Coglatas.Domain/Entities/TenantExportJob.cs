using Coglatas.Domain.Common;
using Coglatas.Domain.Enums;

namespace Coglatas.Domain.Entities;

public sealed class ExportJob : AuditableEntity, ITenantEntity
{
    public Guid TenantId { get; set; }
    public Guid RequestedByUserId { get; set; }
    public ExportJobStatus Status { get; set; } = ExportJobStatus.Queued;
    public TenantExportType ExportType { get; set; } = TenantExportType.Metadata;
    public Guid? FileObjectId { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? ErrorMessage { get; set; }

    public User? RequestedByUser { get; set; }
    public FileObject? FileObject { get; set; }

    public static ExportJob StartMetadata(Guid tenantId, Guid requestedByUserId) => new()
    {
        TenantId = tenantId,
        RequestedByUserId = requestedByUserId,
        Status = ExportJobStatus.Running,
        ExportType = TenantExportType.Metadata
    };

    public static ExportJob QueueAuditPackage(Guid tenantId, Guid requestedByUserId) => new()
    {
        TenantId = tenantId,
        RequestedByUserId = requestedByUserId,
        Status = ExportJobStatus.Queued,
        ExportType = TenantExportType.AuditPackage
    };
}
