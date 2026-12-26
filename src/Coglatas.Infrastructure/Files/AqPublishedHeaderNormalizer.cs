using Coglatas.Application.Files;
using Coglatas.Application.Forms.SurveyManagement;
using Coglatas.Domain.Entities;
using SkiaSharp;

namespace Coglatas.Infrastructure.Files;

public sealed class AqPublishedHeaderNormalizer : IAqPublishedHeaderNormalizer
{
    private const int MaximumSourceBytes = 2 * 1024 * 1024;
    private const int MaximumSourceDimension = 4096;
    private const int MaximumOutputDimension = 1536;

    public byte[]? Normalize(FileImageCandidate source, FormDesignCrop? crop)
    {
        if (source.Content.Length is < 8 or > MaximumSourceBytes ||
            source.ContentType is not ("image/png" or "image/jpeg"))
            return null;

        var expectedFormat = source.ContentType == "image/png" ? SKEncodedImageFormat.Png : SKEncodedImageFormat.Jpeg;
        using var encoded = SKData.CreateCopy(source.Content);
        using var codec = SKCodec.Create(encoded);
        if (codec is null || codec.EncodedFormat != expectedFormat || codec.FrameCount > 1 ||
            codec.Info.Width is < 1 or > MaximumSourceDimension || codec.Info.Height is < 1 or > MaximumSourceDimension)
            return null;

        using var colorSpace = SKColorSpace.CreateSrgb();
        var sourceInfo = new SKImageInfo(codec.Info.Width, codec.Info.Height, SKColorType.Rgba8888,
            SKAlphaType.Premul, colorSpace);
        using var decoded = new SKBitmap(sourceInfo);
        if (codec.GetPixels(sourceInfo, decoded.GetPixels()) != SKCodecResult.Success)
            return null;

        var origin = codec.EncodedOrigin;
        var swapped = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or
            SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
        var orientedWidth = swapped ? decoded.Height : decoded.Width;
        var orientedHeight = swapped ? decoded.Width : decoded.Height;
        var cropLeft = crop?.Left ?? 0;
        var cropTop = crop?.Top ?? 0;
        var left = (int)decimal.Ceiling(cropLeft * orientedWidth);
        var top = (int)decimal.Ceiling(cropTop * orientedHeight);
        var width = (int)decimal.Floor((cropLeft + (crop?.Width ?? 1)) * orientedWidth) - left;
        var height = (int)decimal.Floor((cropTop + (crop?.Height ?? 1)) * orientedHeight) - top;
        if (width < 1 || height < 1)
            return null;

        var scale = Math.Min(1f, (float)MaximumOutputDimension / Math.Max(width, height));
        var outputInfo = new SKImageInfo(Math.Max(1, (int)Math.Round(width * scale)),
            Math.Max(1, (int)Math.Round(height * scale)), SKColorType.Rgba8888, SKAlphaType.Premul, colorSpace);
        using var output = new SKBitmap(outputInfo);
        using var canvas = new SKCanvas(output);
        canvas.Clear(SKColors.Transparent);
        canvas.Scale((float)output.Width / width, (float)output.Height / height);
        canvas.Translate(-left, -top);
        var orientation = Orientation(origin, decoded.Width, decoded.Height);
        canvas.Concat(in orientation);
        using var image = SKImage.FromBitmap(decoded);
        canvas.DrawImage(image, 0, 0, new SKSamplingOptions(SKFilterMode.Nearest));
        canvas.Flush();

        // Encode the final pixels into a fresh container. Source metadata and pixels
        // outside the approved crop are absent from the guest representation.
        using var normalized = output.Encode(SKEncodedImageFormat.Webp, 90);
        return normalized is { Size: > 0 and <= MaximumSourceBytes } ? normalized.ToArray() : null;
    }

    private static SKMatrix Orientation(SKEncodedOrigin origin, int width, int height) => origin switch
    {
        SKEncodedOrigin.TopRight => new(-1, 0, width, 0, 1, 0, 0, 0, 1),
        SKEncodedOrigin.BottomRight => new(-1, 0, width, 0, -1, height, 0, 0, 1),
        SKEncodedOrigin.BottomLeft => new(1, 0, 0, 0, -1, height, 0, 0, 1),
        SKEncodedOrigin.LeftTop => new(0, 1, 0, 1, 0, 0, 0, 0, 1),
        SKEncodedOrigin.RightTop => new(0, -1, height, 1, 0, 0, 0, 0, 1),
        SKEncodedOrigin.RightBottom => new(0, -1, height, -1, 0, width, 0, 0, 1),
        SKEncodedOrigin.LeftBottom => new(0, 1, 0, -1, 0, width, 0, 0, 1),
        _ => SKMatrix.Identity
    };
}
