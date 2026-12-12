using System.Security.Cryptography;
using System.Text;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;

namespace Coglatas.Tests.Aq;

public sealed class FeedbackExportArtifactStorageTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task StagesFourReservedArtifactsAndReusesOnlyIdenticalBytes()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();

        Assert.Equal(4, reservations.Count);
        Assert.Equal(4, reservations.Select(item => item.ArtifactId).Distinct().Count());
        Assert.Empty(fixture.Storage.Files);

        var first = await fixture.Stage(reservations);
        Assert.True(first.IsSuccess);
        Assert.Equal(reservations.ToArray(), first.Value!.Artifacts.ToArray());
        Assert.Equal(4, fixture.Storage.Saves);
        Assert.Equal(4, fixture.Storage.Opens);
        Assert.Equal(4, fixture.Storage.Files.Count);
        Assert.Equal(0, fixture.Storage.Deletes);
        Assert.Equal(SurveyFeedbackExportExecutionState.Building, fixture.Execution.State);
        Assert.Empty(fixture.Execution.Artifacts);

        foreach (var item in reservations)
        {
            var key = Key(item);
            Assert.Equal(fixture.Batch.Artifacts.Single(artifact => artifact.Format == item.Format).Content.ToArray(),
                fixture.Storage.Files[key]);
        }

        Assert.Equal(new[]
        {
            "text/csv", "application/json", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/pdf"
        }, fixture.Storage.ContentTypes);

        var replay = await fixture.Stage(reservations);
        Assert.True(replay.IsSuccess);
        Assert.Equal(4, fixture.Storage.Saves);
        Assert.Equal(8, fixture.Storage.Opens);
        Assert.Equal(0, fixture.Storage.Deletes);
    }

    [Fact]
    public async Task VerifiedReceiptRetainsTheScopedArtifactSetWhenCallerReusesItsReservationBuffer()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve().ToArray();
        var first = reservations[0];
        var staged = await fixture.Stage(reservations);
        Assert.True(staged.IsSuccess);
        var verified = staged.Value!;
        reservations[0] = reservations[1];

        Assert.Equal(new FeedbackExportExecutionKey(fixture.Execution.TenantId, fixture.Execution.RequesterId,
            fixture.Execution.ExportRequestId), verified.Key);
        Assert.Equal(fixture.Execution.ClaimToken, verified.ClaimToken);
        Assert.Equal(first, verified.Artifacts[0]);
        Assert.Equal(4, verified.Artifacts.Select(item => item.Format).Distinct().Count());
        Assert.Empty(fixture.Execution.Artifacts);
    }

    [Fact]
    public async Task RejectsInvalidOrForeignReservationsBeforeAnyStorageOperation()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve().ToArray();
        var item = reservations[0];
        foreach (var invalid in new[]
        {
            item with { TenantId = Guid.NewGuid() },
            item with { ExportRequestId = Guid.NewGuid() },
            item with { ClaimToken = Guid.NewGuid() },
            item with { ArtifactId = Guid.Empty },
            item with { Format = reservations[1].Format },
            item with { ArtifactId = reservations[1].ArtifactId },
            item with { ContentLength = item.ContentLength + 1 },
            item with { ContentSha256 = new string('B', 64) },
            item with { SourceDigest = new string('B', 64) }
        })
            AssertRejected(await fixture.Stage([invalid, .. reservations[1..]]), "ValidationFailed");

        AssertRejected(await fixture.Stage([null, .. reservations[1..]]), "ValidationFailed");
        AssertRejected(await fixture.Stage(reservations[..3]), "ValidationFailed");
        Assert.Equal(0, fixture.Storage.Checks);
        Assert.Equal(0, fixture.Storage.Saves);
    }

    [Fact]
    public async Task InvalidBatchContentAndDuplicateFormatsAreRejectedBeforeStorage()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        var artifacts = fixture.Batch.Artifacts.ToArray();
        artifacts[0] = artifacts[0] with { ContentSha256 = new string('B', 64) };
        var corrupt = fixture.Batch with { Artifacts = artifacts };
        AssertRejected(fixture.Service.Reserve(fixture.Execution, corrupt), "ValidationFailed");
        AssertRejected(await fixture.Stage(reservations, batch: corrupt), "ValidationFailed");

        artifacts[0] = artifacts[1];
        var duplicate = fixture.Batch with { Artifacts = artifacts };
        AssertRejected(fixture.Service.Reserve(fixture.Execution, duplicate), "ValidationFailed");
        AssertRejected(await fixture.Stage(reservations, batch: duplicate), "ValidationFailed");
        Assert.Equal(0, fixture.Storage.Checks);
        Assert.Equal(0, fixture.Storage.Saves);
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(0)]
    [InlineData(1)]
    public async Task CorruptedExistingArtifactIsNeverOverwrittenOrDeleted(int lengthChange)
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        var item = reservations[0];
        var key = Key(item);
        var original = fixture.Batch.Artifacts[0].Content.ToArray();
        var corrupt = new byte[original.Length + lengthChange];
        Array.Fill(corrupt, (byte)'x');
        fixture.Storage.Files.Add(key, corrupt);

        AssertRejected(await fixture.Stage(reservations), "ExportArtifactIntegrity");
        Assert.Equal(corrupt, fixture.Storage.Files[key]);
        Assert.Equal(0, fixture.Storage.Saves);
        Assert.Equal(0, fixture.Storage.Deletes);
        Assert.Equal(1, fixture.Storage.Opens);
    }

    [Fact]
    public async Task FailedWriteLeavesOnlyReservedIdentitiesForLaterReconciliation()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        fixture.Storage.FailSaveNumber = 2;

        AssertRejected(await fixture.Stage(reservations), "ExportStorageUnavailable");
        Assert.Equal(2, fixture.Storage.Saves);
        Assert.Single(fixture.Storage.Files);
        Assert.True(fixture.Storage.Files.ContainsKey(Key(reservations[0])));
        Assert.Equal(0, fixture.Storage.Deletes);

        fixture.Storage.FailSaveNumber = null;
        var retry = await fixture.Stage(reservations);
        Assert.True(retry.IsSuccess);
        Assert.Equal(4, fixture.Storage.Files.Count);
        Assert.Equal(0, fixture.Storage.Deletes);
    }

    [Fact]
    public async Task ReadbackCorruptionDoesNotReturnAStagedBatch()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        fixture.Storage.CorruptAfterSave = true;

        AssertRejected(await fixture.Stage(reservations), "ExportArtifactIntegrity");
        Assert.Equal(1, fixture.Storage.Saves);
        Assert.Single(fixture.Storage.Files);
        Assert.Equal(0, fixture.Storage.Deletes);
        Assert.Empty(fixture.Execution.Artifacts);
    }

    [Fact]
    public async Task LeaseExpiryPreventsAdditionalWritesAndDoesNotDeleteStagedBytes()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        fixture.Storage.AfterSave = () => fixture.Clock.UtcNow = fixture.Execution.ClaimExpiresAtUtc!.Value;

        AssertRejected(await fixture.Stage(reservations), "ExportExpired");
        Assert.Equal(1, fixture.Storage.Saves);
        Assert.Equal(0, fixture.Storage.Opens);
        Assert.Equal(0, fixture.Storage.Deletes);
        AssertRejected(fixture.Service.Reserve(fixture.Execution, fixture.Batch), "ExportExpired");
        AssertRejected(await fixture.Stage(reservations), "ExportExpired");
        Assert.Equal(1, fixture.Storage.Saves);
    }

    [Fact]
    public async Task CancellationStopsBeforeAndDuringStorageWithoutUnsafeCleanup()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        using var before = new CancellationTokenSource();
        await before.CancelAsync();
        await Assert.ThrowsAsync<OperationCanceledException>(() => fixture.Stage(reservations, token: before.Token));
        Assert.Equal(0, fixture.Storage.Checks);

        using var during = new CancellationTokenSource();
        fixture.Storage.AfterSave = during.Cancel;
        await Assert.ThrowsAsync<OperationCanceledException>(() => fixture.Stage(reservations, token: during.Token));
        Assert.Equal(1, fixture.Storage.Saves);
        Assert.Single(fixture.Storage.Files);
        Assert.Equal(0, fixture.Storage.Deletes);
    }

    [Fact]
    public async Task ReadyReadVerifiesBytesAndNeverReturnsAnUnreadyRevokedOrExpiredArtifact()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        AssertRejected(await fixture.Service.ReadReadyAsync(fixture.Execution, SurveyFeedbackExportArtifactFormat.Csv,
            CancellationToken.None), "ExportExpired");
        Assert.Equal(0, fixture.Storage.Opens);

        Assert.True((await fixture.Stage(reservations)).IsSuccess);
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(
            fixture.Execution.TryComplete(fixture.Batch.ClaimToken, Now, reservations));
        var csv = await fixture.Service.ReadReadyAsync(ready, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
        Assert.True(csv.IsSuccess);
        Assert.Equal(fixture.Batch.Artifacts[0].Content.ToArray(), csv.Value);
        var opens = fixture.Storage.Opens;

        var revoked = Assert.IsType<SurveyFeedbackExportExecution>(ready.TryRevoke(Now));
        AssertRejected(await fixture.Service.ReadReadyAsync(revoked, SurveyFeedbackExportArtifactFormat.Csv,
            CancellationToken.None), "ExportExpired");
        fixture.Clock.UtcNow = ready.ExpiresAtUtc;
        AssertRejected(await fixture.Service.ReadReadyAsync(ready, SurveyFeedbackExportArtifactFormat.Csv,
            CancellationToken.None), "ExportExpired");
        Assert.Equal(opens, fixture.Storage.Opens);

        fixture.Clock.UtcNow = Now;
        fixture.Storage.Files[Key(reservations[0])][0] ^= 1;
        AssertRejected(await fixture.Service.ReadReadyAsync(ready, SurveyFeedbackExportArtifactFormat.Csv,
            CancellationToken.None), "ExportArtifactIntegrity");

        fixture.Storage.Files.Remove(Key(reservations[0]));
        var missing = await fixture.Service.ReadReadyAsync(ready, SurveyFeedbackExportArtifactFormat.Csv, CancellationToken.None);
        AssertRejected(missing, "ExportStorageUnavailable");
        Assert.DoesNotContain("synthetic-private-path", missing.Error!);
    }

    [Fact]
    public async Task ExpiryDuringReadbackPreventsReadyBytesFromBeingReturned()
    {
        var fixture = new Fixture();
        var reservations = fixture.Reserve();
        Assert.True((await fixture.Stage(reservations)).IsSuccess);
        var ready = Assert.IsType<SurveyFeedbackExportExecution>(
            fixture.Execution.TryComplete(fixture.Batch.ClaimToken, Now, reservations));
        fixture.Storage.AfterOpen = () => fixture.Clock.UtcNow = ready.ExpiresAtUtc;

        AssertRejected(await fixture.Service.ReadReadyAsync(ready, SurveyFeedbackExportArtifactFormat.Csv,
            CancellationToken.None), "ExportExpired");
        Assert.Equal(0, fixture.Storage.Deletes);
    }

    private static void AssertRejected<T>(Result<T> result, string code) where T : class
    {
        Assert.False(result.IsSuccess);
        Assert.Null(result.Value);
        Assert.Equal(code, result.ErrorDetail!.Code);
    }

    private static string Key(SurveyFeedbackExportArtifactManifest manifest) =>
        $"aq-exports/{manifest.TenantId:N}/{manifest.ExportRequestId:N}/{manifest.ClaimToken:N}/{manifest.ArtifactId:N}." +
        manifest.Format.ToString().ToLowerInvariant();

    private sealed class Fixture
    {
        public TestClock Clock { get; } = new();
        public TestStorage Storage { get; } = new();
        public SurveyFeedbackExportExecution Execution { get; }
        public RenderedFeedbackExportBatch Batch { get; }
        public FeedbackExportArtifactStorage Service { get; }

        public Fixture()
        {
            var request = SurveyFeedbackExportRequest.Prepare(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
                "aggregate", "[\"questionLabel\"]", new string('A', 64), "synthetic-request", Now.AddMinutes(30));
            Execution = Assert.IsType<SurveyFeedbackExportExecution>(
                SurveyFeedbackExportExecution.Queue(request, Now).TryClaim(Now, TimeSpan.FromMinutes(2)));
            var artifacts = Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format =>
            {
                var content = Encoding.UTF8.GetBytes("Synthetic artifact: " + format);
                return new RenderedFeedbackExportArtifact(format, content, Convert.ToHexString(SHA256.HashData(content)));
            }).ToArray();
            Batch = new RenderedFeedbackExportBatch(request.TenantId, request.Id, Execution.ClaimToken!.Value,
                request.SourceDigest, artifacts);
            Service = new FeedbackExportArtifactStorage(Storage, Clock);
        }

        public IReadOnlyList<SurveyFeedbackExportArtifactManifest> Reserve()
        {
            var result = Service.Reserve(Execution, Batch);
            Assert.True(result.IsSuccess);
            return result.Value!;
        }

        public Task<Result<VerifiedFeedbackExportArtifacts>> Stage(
            IReadOnlyList<SurveyFeedbackExportArtifactManifest?> reservations,
            RenderedFeedbackExportBatch? batch = null, CancellationToken token = default) =>
            Service.StageAsync(Execution, batch ?? Batch, reservations, token);
    }

    private sealed class TestClock : IClock
    {
        public DateTimeOffset UtcNow { get; set; } = Now;
    }

    internal sealed class TestStorage : IFileStorageService
    {
        public Dictionary<string, byte[]> Files { get; } = new(StringComparer.Ordinal);
        public List<string> ContentTypes { get; } = [];
        public int Saves { get; private set; }
        public int Opens { get; private set; }
        public int Checks { get; private set; }
        public int Deletes { get; private set; }
        public int? FailSaveNumber { get; set; }
        public bool CorruptAfterSave { get; set; }
        public Action? AfterSave { get; set; }
        public Action? AfterOpen { get; set; }

        public async Task<Result> SaveAsync(string storageKey, Stream stream, string contentType,
            CancellationToken cancellationToken = default)
        {
            ++Saves;
            if (Saves == FailSaveNumber)
                return Result.Failure("synthetic-private-path");

            using var output = new MemoryStream();
            await stream.CopyToAsync(output, cancellationToken);
            var bytes = output.ToArray();
            if (CorruptAfterSave)
                bytes[0] ^= 1;
            Files[storageKey] = bytes;
            ContentTypes.Add(contentType);
            AfterSave?.Invoke();
            return Result.Success();
        }

        public Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ++Opens;
            if (!Files.TryGetValue(storageKey, out var bytes))
                throw new FileNotFoundException("synthetic-private-path");
            AfterOpen?.Invoke();
            return Task.FromResult<Stream>(new MemoryStream(bytes, writable: false));
        }

        public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            ++Deletes;
            Files.Remove(storageKey);
            return Task.CompletedTask;
        }

        public Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ++Checks;
            return Task.FromResult(Files.ContainsKey(storageKey));
        }

        public Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn,
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("The AQ storage boundary must not issue signed URLs.");
    }
}
