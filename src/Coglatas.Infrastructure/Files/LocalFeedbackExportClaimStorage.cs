using System.Runtime.InteropServices;
using Coglatas.Application.Common;
using Coglatas.Application.Common.Interfaces;
using Coglatas.Application.SurveyFeedback.Csv;
using Coglatas.Domain.Entities;
using Microsoft.Extensions.Options;
using Microsoft.Win32.SafeHandles;

namespace Coglatas.Infrastructure.Files;

/// <summary>
/// Single-host storage adapter. Both staging and cleanup must use
/// this adapter against the same dedicated, trusted local root. The permanent
/// lock file is also the retirement marker, so retry or process termination
/// cannot make a sealed claim writable again.
/// </summary>
public sealed class LocalFeedbackExportClaimStorage : IFileStorageService, IFeedbackExportClaimStorage
{
    private const string LockName = ".claim-lock";
    internal const string DirectoryName = "aq-exports";
    private readonly string _provider;
    private readonly string _rootPath;
    private readonly LocalFileStorageService _storage;

    public LocalFeedbackExportClaimStorage(IOptions<FileStorageOptions> options)
    {
        ArgumentNullException.ThrowIfNull(options);
        var configured = options.Value;

        // Pin the storage identity for the lifetime of this adapter. The
        // lock, retirement marker and file operations must use the same
        // root, even if the caller later mutates its configuration object.
        _provider = configured.Provider;
        _rootPath = configured.RootPath;
        _storage = new LocalFileStorageService(Options.Create(new FileStorageOptions
        {
            Provider = _provider,
            RootPath = _rootPath
        }));
    }

    public async Task<Result> SaveAsync(string storageKey, Stream stream, string contentType,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!IsArtifactKey(storageKey))
            return Unavailable();

        try
        {
            var claimDirectory = GetClaimDirectory(storageKey);
            await using var claimLock = OpenClaimLock(claimDirectory);
            if (claimLock.Length != 0)
                return Unavailable();

            return await _storage.SaveExportArtifactAsync(storageKey, stream, cancellationToken);
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Unavailable();
        }
    }

    public Task<Result> SealAndDeleteAsync(FeedbackExportExecutionKey key, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken) =>
        Task.FromResult(SealAndDelete(key, claimToken, artifacts, cancellationToken));

    private Result SealAndDelete(FeedbackExportExecutionKey key, Guid claimToken,
        IReadOnlyList<SurveyFeedbackExportArtifactManifest> artifacts, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (key.TenantId == Guid.Empty || key.RequesterId == Guid.Empty || key.ExportRequestId == Guid.Empty ||
            claimToken == Guid.Empty || artifacts.Count != 4 ||
            artifacts.Any(item => item.TenantId != key.TenantId || item.ExportRequestId != key.ExportRequestId ||
                item.ClaimToken != claimToken || item.ArtifactId == Guid.Empty || !Enum.IsDefined(item.Format)) ||
            artifacts.Select(item => item.ArtifactId).Distinct().Count() != 4 ||
            artifacts.Select(item => item.Format).Distinct().Count() != 4)
            return Unavailable();

        var keys = artifacts.Select(FeedbackExportArtifactStorage.StorageKey).ToArray();
        try
        {
            var claimDirectory = GetClaimDirectory(keys[0]);
            using var claimLock = OpenClaimLock(claimDirectory);

            // Flush the retirement marker before removing any bytes. The lock
            // file itself is never unlinked, avoiding multiple live lock inodes.
            if (claimLock.Length == 0)
                claimLock.WriteByte(1);
            claimLock.Flush(flushToDisk: true);
            SyncDirectoryChain(claimDirectory, Path.TrimEndingDirectorySeparator(Path.GetFullPath(_rootPath)));

            foreach (var artifactKey in keys)
            {
                cancellationToken.ThrowIfCancellationRequested();
                _storage.DeleteExportArtifact(artifactKey);
                DeleteInterruptedUploads(claimDirectory, Path.GetFileName(artifactKey), cancellationToken);
            }
            return Result.Success();
        }
        catch (Exception error) when (IsStorageFailure(error))
        {
            cancellationToken.ThrowIfCancellationRequested();
            return Unavailable();
        }
    }

    public Task<Stream> OpenReadAsync(string storageKey, CancellationToken cancellationToken = default)
    {
        ValidateRead(storageKey, cancellationToken);
        return _storage.OpenReadAsync(storageKey, cancellationToken);
    }

    public Task<bool> ExistsAsync(string storageKey, CancellationToken cancellationToken = default)
    {
        ValidateRead(storageKey, cancellationToken);
        return _storage.ExistsAsync(storageKey, cancellationToken);
    }

    public Task DeleteAsync(string storageKey, CancellationToken cancellationToken = default) =>
        throw new NotSupportedException("Export artifacts require claim-scoped cleanup.");

    public Task<string?> CreateSignedReadUrlAsync(string storageKey, TimeSpan expiresIn,
        CancellationToken cancellationToken = default) => Task.FromResult<string?>(null);

    private void ValidateRead(string storageKey, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!IsArtifactKey(storageKey))
            throw new InvalidOperationException("The export artifact identity is invalid.");
        _ = GetClaimDirectory(storageKey);
    }

    private string GetClaimDirectory(string artifactKey)
    {
        if (!OperatingSystem.IsLinux() ||
            !string.Equals(_provider, "LocalFileSystem", StringComparison.Ordinal) ||
            !Path.IsPathFullyQualified(_rootPath))
            throw new NotSupportedException("Claim storage requires a dedicated Linux local filesystem.");

        var root = Path.GetFullPath(_rootPath);
        var claimDirectory = Path.GetDirectoryName(Path.Combine(root, artifactKey))!;
        var mounts = DriveInfo.GetDrives();
        EnsureLocalMount(root, mounts);
        EnsureLocalMount(claimDirectory, mounts);

        if (new FileInfo(Path.Combine(root, artifactKey)).LinkTarget is not null)
            throw new NotSupportedException("Claim storage does not support filesystem links.");

        EnsureNoDirectoryLinks(claimDirectory);
        return claimDirectory;
    }

    public static void ValidateRoot(string root)
    {
        if (!OperatingSystem.IsLinux() || !Path.IsPathFullyQualified(root))
            throw new NotSupportedException("Claim storage requires a dedicated Linux local filesystem.");

        var fullPath = Path.GetFullPath(root);
        EnsureLocalMount(fullPath, DriveInfo.GetDrives());
        EnsureNoDirectoryLinks(fullPath);
    }

    private static void EnsureNoDirectoryLinks(string directory)
    {
        for (DirectoryInfo? path = new(directory); path is not null; path = path.Parent)
        {
            if (path.LinkTarget is not null)
                throw new NotSupportedException("Claim storage does not support filesystem links.");
        }
    }

    private static void EnsureLocalMount(string path, DriveInfo[] mounts)
    {
        var mount = mounts.Where(item => Path.GetRelativePath(item.Name, path) is var relative &&
                relative != ".." && !relative.StartsWith("../", StringComparison.Ordinal) &&
                !Path.IsPathRooted(relative))
            .MaxBy(item => item.Name.Length);
        if (mount?.DriveFormat is not ("ext4" or "xfs" or "btrfs" or "tmpfs"))
            throw new NotSupportedException("Claim storage does not support this filesystem.");
    }

    private static FileStream OpenClaimLock(string claimDirectory)
    {
        Directory.CreateDirectory(claimDirectory);
        var lockPath = Path.Combine(claimDirectory, LockName);
        if (new FileInfo(lockPath).LinkTarget is not null)
            throw new NotSupportedException("Claim storage does not support filesystem links.");

        var stream = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite);
        const int exclusiveNonBlocking = 2 | 4;
        if (NativeFlock(stream.SafeFileHandle, exclusiveNonBlocking) == 0)
            return stream;

        stream.Dispose();
        throw new IOException("The claim lock is unavailable.");
    }

    private static void SyncDirectoryChain(string claimDirectory, string root)
    {
        for (DirectoryInfo? directory = new(claimDirectory); directory is not null; directory = directory.Parent)
        {
            using var handle = new SafeFileHandle(NativeOpen(directory.FullName, 0), ownsHandle: true);
            if (handle.IsInvalid || NativeSync(handle) != 0)
                throw new IOException("The claim retirement marker could not be persisted.");

            if (string.Equals(directory.FullName, root, StringComparison.Ordinal))
                return;
        }

        throw new IOException("The claim storage root could not be located.");
    }

    [DllImport("libc", EntryPoint = "open", ExactSpelling = true, SetLastError = true)]
    private static extern int NativeOpen([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);

    [DllImport("libc", EntryPoint = "fsync", ExactSpelling = true, SetLastError = true)]
    private static extern int NativeSync(SafeFileHandle handle);

    [DllImport("libc", EntryPoint = "flock", ExactSpelling = true, SetLastError = true)]
    private static extern int NativeFlock(SafeFileHandle handle, int operation);

    private static void DeleteInterruptedUploads(string claimDirectory, string artifactName, CancellationToken token)
    {
        var prefix = artifactName + ".";
        const string suffix = ".upload";
        foreach (var path in Directory.EnumerateFiles(claimDirectory, prefix + "*" + suffix))
        {
            token.ThrowIfCancellationRequested();
            var name = Path.GetFileName(path);
            if (name.Length == prefix.Length + 32 + suffix.Length &&
                name.StartsWith(prefix, StringComparison.Ordinal) && name.EndsWith(suffix, StringComparison.Ordinal) &&
                IsIdentity(name.AsSpan(prefix.Length, 32)))
                File.Delete(path);
        }
    }

    private static bool IsArtifactKey(string storageKey)
    {
        var parts = storageKey.Split('/');
        return parts is [DirectoryName, _, _, _, _] &&
            IsIdentity(parts[1]) && IsIdentity(parts[2]) && IsIdentity(parts[3]) &&
            parts[4].Length > 32 && IsIdentity(parts[4].AsSpan(0, 32)) &&
            parts[4][32..] is ".csv" or ".json" or ".xlsx" or ".pdf";
    }

    private static bool IsIdentity(ReadOnlySpan<char> value) =>
        Guid.TryParseExact(value, "N", out var id) && id != Guid.Empty &&
        value.SequenceEqual(id.ToString("N"));

    private static bool IsStorageFailure(Exception error) =>
        error is IOException or UnauthorizedAccessException or NotSupportedException or InvalidOperationException ||
        error is AggregateException aggregate && aggregate.InnerExceptions.All(IsStorageFailure);

    private static Result Unavailable() => Result.Failure(
        new ApplicationErrorDetail("ExportStorageUnavailable", "The export artifact storage is unavailable."));
}
