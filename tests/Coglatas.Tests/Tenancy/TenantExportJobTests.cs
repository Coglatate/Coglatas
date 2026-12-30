using Coglatas.Domain.Entities;
using Coglatas.Domain.Enums;

namespace Coglatas.Tests.Tenancy;

public sealed class TenantExportJobTests
{
    [Fact]
    public void SynchronousMetadataAndQueuedAuditJobsPreserveScopeAndStartInDifferentStates()
    {
        var tenantId = Guid.NewGuid();
        var actorId = Guid.NewGuid();

        var metadata = ExportJob.StartMetadata(tenantId, actorId);
        var audit = ExportJob.QueueAuditPackage(tenantId, actorId);

        Assert.Equal(TenantExportType.Metadata, metadata.ExportType);
        Assert.Equal(ExportJobStatus.Running, metadata.Status);
        Assert.Equal(TenantExportType.AuditPackage, audit.ExportType);
        Assert.Equal(ExportJobStatus.Queued, audit.Status);
        Assert.NotEqual(metadata.Id, audit.Id);
        foreach (var job in new[] { metadata, audit })
        {
            Assert.Equal(tenantId, job.TenantId);
            Assert.Equal(actorId, job.RequestedByUserId);
            Assert.Null(job.CompletedAt);
            Assert.Null(job.ErrorMessage);
            Assert.Null(job.FileObjectId);
        }
    }
}
