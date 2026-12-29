using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Graph.Image;
using NE.Standard.UI.Shell.Files;
using SkiaSharp;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The picture kinds, from an assembly of their own: each reads the picture from the application's store, works its pixels with
/// SkiaSharp, and keeps a new one there.
/// </summary>
public sealed class ImageNodesTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, .. ImageNodes.Kinds]);

    [Fact]
    public void APictureKindsPinsArePicturesPins()
    {
        Assert.True(Catalog.TryGetType(ResizeImageNode.NodeKey, out UINodeType resize));
        Assert.Equal(UINodePinTypes.Image, Assert.Single(resize.Inputs, pin => pin.Name == nameof(ResizeImageNode.Image)).Type);
        Assert.Equal(UINodePinTypes.Image, Assert.Single(resize.Outputs).Type);
        Assert.True(Catalog.TryGetType(ImageNode.NodeKey, out UINodeType image));
        Assert.Equal(UINodePinTypes.Image, Assert.Single(image.Outputs).Type);
    }

    [Fact]
    public async Task SizeIsReadOffTheFile()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);

        UINodeRunResult result = await RunAsync(store, address, new UINode("size", ImageSizeNode.NodeKey), nameof(ImageSizeNode.Image));

        Assert.True(result.Success);
        Assert.True(result.TryGetOutput("size", nameof(ImageSizeNode.Width), out var width));
        Assert.True(result.TryGetOutput("size", nameof(ImageSizeNode.Height), out var height));
        Assert.Equal(40, width);
        Assert.Equal(20, height);
    }

    [Theory]
    [InlineData(ImageResizeMode.Stretch, 30, 30)]
    [InlineData(ImageResizeMode.Contain, 30, 15)]
    [InlineData(ImageResizeMode.Cover, 30, 30)]
    public async Task ResizeMeetsTheSizeTheWayItsModeSays(ImageResizeMode mode, int width, int height)
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);
        UINode resize = new("resize", ResizeImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(ResizeImageNode.Width)] = 30,
            [nameof(ResizeImageNode.Height)] = 30,
            [nameof(ResizeImageNode.Mode)] = mode.ToString()
        });

        UINodeRunResult result = await RunAsync(store, address, resize, nameof(ResizeImageNode.Image));

        using SKBitmap written = await ReadResultAsync(store, result, "resize");

        Assert.Equal((width, height), (written.Width, written.Height));
    }

    [Fact]
    public async Task AQuarterTurnSwapsTheSidesAndCarriesTheCornerRound()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);

        UINodeRunResult result = await RunAsync(store, address, new UINode("turn", RotateImageNode.NodeKey), nameof(RotateImageNode.Image));

        using SKBitmap written = await ReadResultAsync(store, result, "turn");

        Assert.Equal((20, 40), (written.Width, written.Height));
        // The left half is red; turned clockwise, it is the top half.
        Assert.Equal(SKColors.Red, written.GetPixel(10, 5));
        Assert.Equal(SKColors.Blue, written.GetPixel(10, 35));
    }

    [Fact]
    public async Task GreyscaleLeavesNoColour()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);

        UINodeRunResult result = await RunAsync(store, address, new UINode("grey", GrayscaleImageNode.NodeKey), nameof(GrayscaleImageNode.Image));

        using SKBitmap written = await ReadResultAsync(store, result, "grey");
        SKColor pixel = written.GetPixel(5, 5);

        Assert.Equal(pixel.Red, pixel.Green);
        Assert.Equal(pixel.Green, pixel.Blue);
    }

    [Fact]
    public async Task ConvertWritesTheFormatAskedFor()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);
        UINode convert = new("convert", ConvertImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ConvertImageNode.Format)] = nameof(ImageFileFormat.Jpeg) });

        UINodeRunResult result = await RunAsync(store, address, convert, nameof(ConvertImageNode.Image));

        Assert.True(result.TryGetOutput("convert", nameof(ConvertImageNode.Result), out var written));
        UINodeImageFile? file = await store.ReadAsync((string)written!, TestContext.Current.CancellationToken);

        Assert.Equal("image/jpeg", file?.ContentType);
    }

    [Fact]
    public async Task ACropOutsideThePictureFailsTheNode()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(40, 20);
        UINode crop = new("crop", CropImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(CropImageNode.Left)] = 100 });

        UINodeRunResult result = await RunAsync(store, address, crop, nameof(CropImageNode.Image));

        Assert.Equal("crop", Assert.Single(result.Failures).NodeId);
    }

    [Fact]
    public async Task ARunWithNoStoreSaysSo()
    {
        (_, var address) = await StoreWithPictureAsync(40, 20);
        UINodeDocument sheet = Sheet(address, new UINode("size", ImageSizeNode.NodeKey), nameof(ImageSizeNode.Image));

        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Contains("image store", Assert.Single(result.Failures).Error.Key, StringComparison.Ordinal);
    }

    /// <summary>A phone's photograph taken on its side is stored lying down and marked to be turned; every kind sees it standing.</summary>
    [Fact]
    public async Task APictureMarkedToBeTurnedIsSeenTurned()
    {
        UINodeImageMemoryStore store = new(new Addresses());
        var address = await store.WriteAsync(new UINodeImageFile(TurnedJpeg(40, 20), "image/jpeg", "phone.jpg"), TestContext.Current.CancellationToken);
        UINode convert = new("convert", ConvertImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ConvertImageNode.Format)] = nameof(ImageFileFormat.Png) });

        UINodeRunResult size = await RunAsync(store, address, new UINode("size", ImageSizeNode.NodeKey), nameof(ImageSizeNode.Image));
        UINodeRunResult converted = await RunAsync(store, address, convert, nameof(ConvertImageNode.Image));

        Assert.True(size.TryGetOutput("size", nameof(ImageSizeNode.Width), out var width));
        Assert.True(size.TryGetOutput("size", nameof(ImageSizeNode.Height), out var height));
        Assert.Equal((20, 40), (width, height));

        using SKBitmap written = await ReadResultAsync(store, converted, "convert");

        // Stored with its left half red; turned a quarter clockwise, as the mark says, the red is the top half.
        Assert.Equal((20, 40), (written.Width, written.Height));
        Assert.True(written.GetPixel(10, 5).Red > 200 && written.GetPixel(10, 35).Blue > 200);
    }

    [Fact]
    public async Task APictureClaimingTooManyPixelsIsNotDecoded()
    {
        UINodeImageMemoryStore store = new(new Addresses());
        var address = await store.WriteAsync(new UINodeImageFile(PngHeaderOnly(20_000, 20_000), "image/png", "huge.png"), TestContext.Current.CancellationToken);

        UINodeRunResult grey = await RunAsync(store, address, new UINode("grey", GrayscaleImageNode.NodeKey), nameof(GrayscaleImageNode.Image));
        UINodeRunResult size = await RunAsync(store, address, new UINode("size", ImageSizeNode.NodeKey), nameof(ImageSizeNode.Image));

        Assert.Contains("more pixels", Assert.Single(grey.Failures).Error.Key, StringComparison.Ordinal);
        // Its size is read off the header, which decodes nothing.
        Assert.True(size.TryGetOutput("size", nameof(ImageSizeNode.Width), out var width));
        Assert.Equal(20_000, width);
    }

    [Fact]
    public async Task AResizeDecodesALargePhotographAtTheSizeItNeeds()
    {
        UINodeImageMemoryStore store = new(new Addresses());

        using SKBitmap bitmap = Halves(400, 400);
        using SKData jpeg = bitmap.Encode(SKEncodedImageFormat.Jpeg, 90);
        var address = await store.WriteAsync(new UINodeImageFile(jpeg.ToArray(), "image/jpeg", "photo.jpg"), TestContext.Current.CancellationToken);
        // Room for a tenth of the picture: a greyscale needs all of it, a resize to a tenth decodes a JPEG at an eighth or a quarter.
        using UINodeImageLimits limits = new() { MaxPixels = 400 * 400 / 10 };
        UINode resize = new("resize", ResizeImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(ResizeImageNode.Width)] = 40,
            [nameof(ResizeImageNode.Height)] = 40
        });

        UINodeRunResult grey = await new UINodeRunner(Catalog, new Services(store, limits)).RunAsync(Sheet(address, new UINode("grey", GrayscaleImageNode.NodeKey), nameof(GrayscaleImageNode.Image)), TestContext.Current.CancellationToken);
        UINodeRunResult resized = await new UINodeRunner(Catalog, new Services(store, limits)).RunAsync(Sheet(address, resize, nameof(ResizeImageNode.Image)), TestContext.Current.CancellationToken);

        Assert.Contains("more pixels", Assert.Single(grey.Failures).Error.Key, StringComparison.Ordinal);

        using SKBitmap written = await ReadResultAsync(store, resized, "resize");

        Assert.Equal((40, 40), (written.Width, written.Height));
    }

    [Fact]
    public async Task ATransparentPictureConvertedToJpegStandsOnWhite()
    {
        UINodeImageMemoryStore store = new(new Addresses());

        using SKBitmap clear = new(new SKImageInfo(8, 8, SKColorType.Rgba8888, SKAlphaType.Premul));

        clear.Erase(SKColors.Transparent);

        using SKData png = clear.Encode(SKEncodedImageFormat.Png, 100);
        var address = await store.WriteAsync(new UINodeImageFile(png.ToArray(), "image/png", "clear.png"), TestContext.Current.CancellationToken);
        UINode convert = new("convert", ConvertImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ConvertImageNode.Format)] = nameof(ImageFileFormat.Jpeg) });

        UINodeRunResult result = await RunAsync(store, address, convert, nameof(ConvertImageNode.Image));

        using SKBitmap written = await ReadResultAsync(store, result, "convert");
        SKColor pixel = written.GetPixel(4, 4);

        Assert.True(pixel.Red > 245 && pixel.Green > 245 && pixel.Blue > 245, $"the transparent pixel came out {pixel}.");
    }

    [Fact]
    public async Task ThePictureWrittenTwiceIsOnePictureAtOneAddress()
    {
        UINodeImageMemoryStore store = new(new Addresses());
        var bytes = PngHeaderOnly(4, 4);

        var first = await store.WriteAsync(new UINodeImageFile(bytes, "image/png", "a.png"), TestContext.Current.CancellationToken);
        var again = await store.WriteAsync(new UINodeImageFile((byte[])bytes.Clone(), "image/png", "a.png"), TestContext.Current.CancellationToken);
        var named = await store.WriteAsync(new UINodeImageFile(bytes, "image/png", "b.png"), TestContext.Current.CancellationToken);

        Assert.Equal(first, again);
        // A save takes the name the picture came with, so the same bytes under another name are another picture.
        Assert.NotEqual(first, named);
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public void AStoreIsBoundedUnlessTheApplicationSaysOtherwise()
    {
        Assert.Equal(UINodeImageMemoryStore.DefaultMaxBytes, new UINodeImageMemoryStore(new Addresses()).MaxBytes);
        Assert.Null(new UINodeImageMemoryStore(new Addresses()) { MaxBytes = null }.MaxBytes);
    }

    [Fact]
    public async Task AStoreWithACapLetsGoOfThePictureUsedLongestAgo()
    {
        UINodeImageMemoryStore store = new(new Addresses()) { MaxBytes = 250 };

        var first = await store.WriteAsync(new UINodeImageFile(new byte[100], "image/png", "1.png"), TestContext.Current.CancellationToken);
        var second = await store.WriteAsync(new UINodeImageFile(new byte[100], "image/png", "2.png"), TestContext.Current.CancellationToken);

        // Read, the first is the one used last; the third write lets the second go.
        Assert.NotNull(await store.ReadAsync(first, TestContext.Current.CancellationToken));

        var third = await store.WriteAsync(new UINodeImageFile(new byte[100], "image/png", "3.png"), TestContext.Current.CancellationToken);

        Assert.NotNull(await store.ReadAsync(first, TestContext.Current.CancellationToken));
        Assert.Null(await store.ReadAsync(second, TestContext.Current.CancellationToken));
        Assert.NotNull(await store.ReadAsync(third, TestContext.Current.CancellationToken));
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public async Task AnOversizedPictureLeavesPreviouslyCachedPicturesIntact()
    {
        UINodeImageMemoryStore store = new(new Addresses()) { MaxBytes = 250 };

        var first = await store.WriteAsync(new UINodeImageFile(new byte[100], "image/png", "1.png"), TestContext.Current.CancellationToken);
        var second = await store.WriteAsync(new UINodeImageFile(new byte[100], "image/png", "2.png"), TestContext.Current.CancellationToken);
        var oversized = await store.WriteAsync(new UINodeImageFile(new byte[400], "image/png", "huge.png"), TestContext.Current.CancellationToken);

        Assert.Null(await store.ReadAsync(oversized, TestContext.Current.CancellationToken));
        Assert.NotNull(await store.ReadAsync(first, TestContext.Current.CancellationToken));
        Assert.NotNull(await store.ReadAsync(second, TestContext.Current.CancellationToken));
        Assert.Equal(2, store.Count);
    }

    [Fact]
    public async Task CropClampsExtremeWidthWithoutOverflowAndGarbageBytesFailCleanly()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(10, 8);
        UINode crop = new("crop", CropImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(CropImageNode.Left)] = 4,
            [nameof(CropImageNode.Top)] = 2,
            [nameof(CropImageNode.Width)] = int.MaxValue,
            [nameof(CropImageNode.Height)] = int.MaxValue
        });

        using SKBitmap cropped = await ReadResultAsync(store, await RunAsync(store, address, crop, nameof(CropImageNode.Image)), "crop");
        Assert.Equal(6, cropped.Width);
        Assert.Equal(6, cropped.Height);

        var garbage = await store.WriteAsync(new UINodeImageFile(new byte[] { 1, 2, 3 }, "image/png", "bad.png"), TestContext.Current.CancellationToken);
        UINodeRunResult badSize = await RunAsync(store, garbage, new UINode("size", ImageSizeNode.NodeKey), nameof(ImageSizeNode.Image));
        UINodeRunResult badConvert = await RunAsync(store, garbage, new UINode("convert", ConvertImageNode.NodeKey), nameof(ConvertImageNode.Image));

        Assert.Equal("size", badSize.FailedNodeId);
        Assert.Equal("convert", badConvert.FailedNodeId);
    }

    /// <summary>The halves picture as a JPEG with an EXIF orientation of 6: stored lying down, to be turned a quarter clockwise.</summary>
    private static byte[] TurnedJpeg(int width, int height)
    {
        using SKBitmap bitmap = Halves(width, height);
        using SKData jpeg = bitmap.Encode(SKEncodedImageFormat.Jpeg, 95);

        var encoded = jpeg.ToArray();
        // APP1: "Exif\0\0", a big-endian TIFF header, one IFD entry — Orientation (0x0112), a SHORT, 6 — and no next IFD.
        byte[] exif =
        [
            0xFF, 0xE1, 0x00, 0x22,
            (byte)'E', (byte)'x', (byte)'i', (byte)'f', 0, 0,
            (byte)'M', (byte)'M', 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
            0x00, 0x01,
            0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00
        ];

        return [.. encoded[..2], .. exif, .. encoded[2..]];
    }

    /// <summary>A PNG whose header claims a size, with no pixels behind it: all a decoder reads before it allocates.</summary>
    private static byte[] PngHeaderOnly(int width, int height)
    {
        byte[] header = [(byte)'I', (byte)'H', (byte)'D', (byte)'R', .. BigEndian(width), .. BigEndian(height), 8, 6, 0, 0, 0];
        // A first data chunk of an empty zlib stream: a decoder reads up to one before it will say what the picture is.
        byte[] data = [(byte)'I', (byte)'D', (byte)'A', (byte)'T', 0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01];
        byte[] end = [(byte)'I', (byte)'E', (byte)'N', (byte)'D'];

        return [0x89, (byte)'P', (byte)'N', (byte)'G', 0x0D, 0x0A, 0x1A, 0x0A, .. Chunk(header), .. Chunk(data), .. Chunk(end)];
    }

    private static byte[] Chunk(byte[] typeAndData)
        => [.. BigEndian(typeAndData.Length - 4), .. typeAndData, .. BigEndian((int)Crc32(typeAndData))];

    private static byte[] BigEndian(int value)
        => [(byte)(value >> 24), (byte)(value >> 16), (byte)(value >> 8), (byte)value];

    private static uint Crc32(byte[] bytes)
    {
        var crc = 0xFFFFFFFFu;

        foreach (var one in bytes)
        {
            crc ^= one;

            for (var bit = 0; bit < 8; bit++)
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }

        return ~crc;
    }

    /// <summary>A store holding one picture, its left half red and its right half blue.</summary>
    private static async Task<(UINodeImageMemoryStore Store, string Address)> StoreWithPictureAsync(int width, int height)
    {
        UINodeImageMemoryStore store = new(new Addresses());

        using SKBitmap bitmap = Halves(width, height);
        using SKData png = bitmap.Encode(SKEncodedImageFormat.Png, 100);
        var address = await store.WriteAsync(new UINodeImageFile(png.ToArray(), "image/png", "halves.png"), TestContext.Current.CancellationToken).ConfigureAwait(false);

        return (store, address);
    }

    private static SKBitmap Halves(int width, int height)
    {
        SKBitmap bitmap = new(width, height);

        using SKCanvas canvas = new(bitmap);
        using SKPaint red = new() { Color = SKColors.Red };
        using SKPaint blue = new() { Color = SKColors.Blue };

        canvas.DrawRect(0, 0, width / 2f, height, red);
        canvas.DrawRect(width / 2f, 0, width / 2f, height, blue);

        return bitmap;
    }

    [Fact]
    public async Task MemoryStoreUsesDistinctKeyedHashesAndEvictsSingleOversizedFile()
    {
        Addresses addresses = new();
        UINodeImageMemoryStore firstStore = new(addresses);
        UINodeImageMemoryStore secondStore = new(addresses);
        UINodeImageFile sample = new(new byte[] { 1, 2, 3, 4 }, "image/png", "sample.png");

        var firstAddress = await firstStore.WriteAsync(sample, TestContext.Current.CancellationToken);
        var secondAddress = await secondStore.WriteAsync(sample, TestContext.Current.CancellationToken);

        Assert.NotEqual(firstAddress, secondAddress);

        UINodeImageMemoryStore tinyStore = new(addresses) { MaxBytes = 8 };
        UINodeImageFile oversized = new(new byte[32], "image/png", "huge.png");
        var hugeAddress = await tinyStore.WriteAsync(oversized, TestContext.Current.CancellationToken);

        Assert.Equal(0, tinyStore.Count);
        Assert.Null(await tinyStore.ReadAsync(hugeAddress, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ResizeImageNodeEnforcesMaxPixelsBeforeAllocatingOutputBitmap()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(16, 16);
        UINode resize = new("resize", ResizeImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(ResizeImageNode.Width)] = 1000,
            [nameof(ResizeImageNode.Height)] = 1000,
            [nameof(ResizeImageNode.Mode)] = ImageResizeMode.Stretch
        });
        UINodeImageLimits strictLimits = new() { MaxPixels = 100_000 };

        UINodeRunResult result = await new UINodeRunner(Catalog, new Services(store, strictLimits))
            .RunAsync(Sheet(address, resize, nameof(ResizeImageNode.Image)), TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        _ = Assert.Single(result.Failures, static failure => failure.NodeId == "resize");
        Assert.Equal(1, store.Count);
    }

    [Fact]
    public async Task TransformImageNodesForwardConfiguredMaxPixelsAboveDefault()
    {
        (UINodeImageMemoryStore store, var address) = await StoreWithPictureAsync(4100, 4100);
        UINode rotate = new("rotate", RotateImageNode.NodeKey);
        UINodeImageLimits generousLimits = new() { MaxPixels = 20_000_000 };

        UINodeRunResult result = await new UINodeRunner(Catalog, new Services(store, generousLimits))
            .RunAsync(Sheet(address, rotate, nameof(RotateImageNode.Image)), TestContext.Current.CancellationToken);

        Assert.True(result.Success);
    }

    private static Task<UINodeRunResult> RunAsync(UINodeImageMemoryStore store, string address, UINode node, string pin)
        => new UINodeRunner(Catalog, new Services(store)).RunAsync(Sheet(address, node, pin), TestContext.Current.CancellationToken);

    /// <summary>The canvas's own picture kind holding the address, wired into one pin of the node under test.</summary>
    private static UINodeDocument Sheet(string address, UINode node, string pin)
        => new(
            [new UINode("picture", ImageNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ImageNode.Picture)] = address }), node],
            [new UINodeEdge("e1", "picture", nameof(ImageNode.Image), node.Id, pin)]);

    private static async Task<SKBitmap> ReadResultAsync(UINodeImageMemoryStore store, UINodeRunResult result, string nodeId)
    {
        Assert.True(result.Success);
        Assert.True(result.TryGetOutput(nodeId, "Result", out var written));

        UINodeImageFile file = Assert.IsType<UINodeImageFile>(await store.ReadAsync((string)written!, TestContext.Current.CancellationToken).ConfigureAwait(false));

        return SKBitmap.Decode(file.Bytes.Span);
    }

    private sealed class Addresses : IUIContentAddressResolver
    {
        public string AddressOf(string key)
            => "/content/" + key;
    }

    private sealed class Services(UINodeImageMemoryStore store, UINodeImageLimits? limits = null) : IServiceProvider
    {
        public object? GetService(Type serviceType)
            => serviceType == typeof(IUINodeImageStore) ? store : serviceType == typeof(UINodeImageLimits) ? limits : null;
    }
}
