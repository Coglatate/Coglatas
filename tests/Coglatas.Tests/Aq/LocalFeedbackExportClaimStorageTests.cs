using System.Diagnostics;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Coglatas.Infrastructure.Files;
using Microsoft.Extensions.Options;

namespace Coglatas.Tests.Aq;

public sealed class LocalFeedbackExportClaimStorageTests
{
    [Fact]
    public async Task UnsupportedProviderAndInvalidIdentityFailClosed()
    {
        var storage = new LocalFeedbackExportClaimStorage(Options.Create(new FileStorageOptions
        {
            Provider = "ObjectStorage",
            RootPath = Path.GetTempPath()
        }));
        var (key, claim, manifests) = CreateClaim();
        var artifactKey = FeedbackExportArtifactStorage.StorageKey(manifests[0]);
        using var bytes = new MemoryStream([42]);

        Assert.False((await storage.SaveAsync(artifactKey, bytes, "text/csv")).IsSuccess);
        Assert.False((await storage.SaveAsync("../" + artifactKey, bytes, "text/csv")).IsSuccess);
        Assert.False((await storage.SealAndDeleteAsync(key, claim, manifests, CancellationToken.None)).IsSuccess);
        Assert.False((await storage.SealAndDeleteAsync(key with { TenantId = Guid.NewGuid() }, claim,
            manifests, CancellationToken.None)).IsSuccess);
    }

    [LinuxSharedMemoryFact]
    public void ConfiguredRootAcceptsPrivateLocalStorageAndRejectsRedirectedDirectories()
    {
        var root = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-claim-root-" + Guid.NewGuid()));
        try
        {
            var privateDirectory = Directory.CreateDirectory(Path.Combine(root.FullName, "private"));
            var link = Directory.CreateSymbolicLink(Path.Combine(root.FullName, "redirect"), privateDirectory.FullName);

            LocalFeedbackExportClaimStorage.ValidateRoot(Path.Combine(privateDirectory.FullName, "exports"));
            Assert.Throws<NotSupportedException>(() =>
                LocalFeedbackExportClaimStorage.ValidateRoot(Path.Combine(link.FullName, "exports")));
            Assert.Throws<NotSupportedException>(() => LocalFeedbackExportClaimStorage.ValidateRoot("relative/exports"));
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }

    [LinuxSharedMemoryFact]
    public async Task SealingSurvivesAdapterRestartAndDeletesOnlyReservedArtifactsAndTheirInterruptedWrites()
    {
        var fixtureRoot = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-claim-cleanup-" + Guid.NewGuid()));
        try
        {
            var options = Options.Create(new FileStorageOptions { RootPath = fixtureRoot.FullName });
            var storage = new LocalFeedbackExportClaimStorage(options);
            var (key, claim, manifests) = CreateClaim();
            var artifactKey = FeedbackExportArtifactStorage.StorageKey(manifests[0]);
            var path = Path.Combine(fixtureRoot.FullName, artifactKey);
            var token = CancellationToken.None;

            using var bytes = new MemoryStream([42]);
            Assert.True((await storage.SaveAsync(artifactKey, bytes, "text/csv", token)).IsSuccess);
            var interrupted = path + "." + Guid.NewGuid().ToString("N") + ".upload";
            var unknown = path + ".unexpected.upload";
            await File.WriteAllBytesAsync(interrupted, [5], token);
            await File.WriteAllBytesAsync(unknown, [7], token);

            var start = new ProcessStartInfo("/usr/bin/flock")
            {
                RedirectStandardInput = true,
                RedirectStandardOutput = true
            };
            start.ArgumentList.Add("--nonblock");
            start.ArgumentList.Add(Path.Combine(Path.GetDirectoryName(path)!, ".claim-lock"));
            start.ArgumentList.Add("/bin/sh");
            start.ArgumentList.Add("-c");
            start.ArgumentList.Add("echo locked; read -r command");
            using var writer = Process.Start(start)!;
            try
            {
                Assert.Equal("locked", await writer.StandardOutput.ReadLineAsync(token).AsTask().WaitAsync(TimeSpan.FromSeconds(10), token));
                Assert.False((await storage.SealAndDeleteAsync(key, claim, manifests, token)).IsSuccess);
                Assert.True(File.Exists(path));
                Assert.True(File.Exists(interrupted));
            }
            finally
            {
                await writer.StandardInput.DisposeAsync();
                await writer.WaitForExitAsync(token).WaitAsync(TimeSpan.FromSeconds(10), token);
            }

            Assert.True((await storage.SealAndDeleteAsync(key, claim, manifests, token)).IsSuccess);
            Assert.False(File.Exists(path));
            Assert.False(File.Exists(interrupted));
            Assert.True(File.Exists(unknown));

            var restarted = new LocalFeedbackExportClaimStorage(options);
            bytes.Position = 0;
            Assert.False((await restarted.SaveAsync(artifactKey, bytes, "text/csv", token)).IsSuccess);
            Assert.False((await new LocalFileStorageService(options)
                .SaveAsync("./" + artifactKey, bytes, "text/csv", token)).IsSuccess);
            Assert.True((await restarted.SealAndDeleteAsync(key, claim, manifests, token)).IsSuccess);
            Assert.False(File.Exists(path));
            Assert.True(File.Exists(unknown));
        }
        finally
        {
            fixtureRoot.Delete(recursive: true);
        }
    }

    [LinuxSharedMemoryFact]
    public async Task StorageConfigurationMutationCannotRedirectExistingAdapterOrItsRetirementMarker()
    {
        var originalRoot = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-original-storage-" + Guid.NewGuid()));
        var alternateRoot = Directory.CreateDirectory(Path.Combine("/dev/shm", "aq-alternate-storage-" + Guid.NewGuid()));
        try
        {
            var settings = new FileStorageOptions { RootPath = originalRoot.FullName };
            var storage = new LocalFeedbackExportClaimStorage(Options.Create(settings));
            var alternate = new LocalFeedbackExportClaimStorage(Options.Create(new FileStorageOptions
            {
                RootPath = alternateRoot.FullName
            }));
            var (key, claim, manifests) = CreateClaim();
            var artifactKey = FeedbackExportArtifactStorage.StorageKey(manifests[0]);
            var token = CancellationToken.None;
            using var originalBytes = new MemoryStream([42]);
            using var alternateBytes = new MemoryStream([99]);

            Assert.True((await alternate.SaveAsync(artifactKey, alternateBytes, "text/csv", token)).IsSuccess);
            settings.RootPath = alternateRoot.FullName;
            settings.Provider = "ObjectStorage";

            Assert.True((await storage.SaveAsync(artifactKey, originalBytes, "text/csv", token)).IsSuccess);
            Assert.Equal(new byte[] { 42 }, await File.ReadAllBytesAsync(
                Path.Combine(originalRoot.FullName, artifactKey), token));
            Assert.Equal(new byte[] { 99 }, await File.ReadAllBytesAsync(
                Path.Combine(alternateRoot.FullName, artifactKey), token));
            Assert.True(await storage.ExistsAsync(artifactKey, token));
            await using (var opened = await storage.OpenReadAsync(artifactKey, token))
            {
                Assert.Equal(42, opened.ReadByte());
            }

            Assert.True((await storage.SealAndDeleteAsync(key, claim, manifests, token)).IsSuccess);
            Assert.False(await storage.ExistsAsync(artifactKey, token));
            Assert.True(await alternate.ExistsAsync(artifactKey, token));
            Assert.Equal(new byte[] { 99 }, await File.ReadAllBytesAsync(
                Path.Combine(alternateRoot.FullName, artifactKey), token));

            var restarted = new LocalFeedbackExportClaimStorage(Options.Create(new FileStorageOptions
            {
                RootPath = originalRoot.FullName
            }));
            originalBytes.Position = 0;
            Assert.False((await restarted.SaveAsync(artifactKey, originalBytes, "text/csv", token)).IsSuccess);
        }
        finally
        {
            originalRoot.Delete(recursive: true);
            alternateRoot.Delete(recursive: true);
        }
    }

    private sealed class LinuxSharedMemoryFactAttribute : FactAttribute
    {
        public LinuxSharedMemoryFactAttribute()
        {
            if (!OperatingSystem.IsLinux() || !Directory.Exists("/dev/shm") || !File.Exists("/usr/bin/flock"))
                Skip = "Claim-storage verification requires Linux, a shared-memory mount, and flock.";
        }
    }

    private static (FeedbackExportExecutionKey, Guid, SurveyFeedbackExportArtifactManifest[]) CreateClaim()
    {
        var key = new FeedbackExportExecutionKey(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var claim = Guid.NewGuid();
        var manifests = Enum.GetValues<SurveyFeedbackExportArtifactFormat>().Select(format =>
            new SurveyFeedbackExportArtifactManifest(key.TenantId, key.ExportRequestId, claim, format,
                Guid.NewGuid(), 1, new string('A', 64), new string('B', 64))).ToArray();
        return (key, claim, manifests);
    }
}
