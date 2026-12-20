using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Graph.Image;
using NE.Standard.UI.Shell.Files;
using SkiaSharp;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A node's kept state and a run of all: a counter and a folder's files each hand out one item a run, the document keeping where
/// they stand; and the file kinds, which take a path as the server would and answer to the application's own check.
/// </summary>
public sealed class NodeStateAndFilesTests : IDisposable
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, .. UINodeKinds.Files, .. ImageNodes.Kinds, .. ImageNodes.FileKinds]);

    private readonly string _folder = Directory.CreateTempSubdirectory("ne-graph-files-").FullName;

    public void Dispose()
        => Directory.Delete(_folder, recursive: true);

    [Fact]
    public void AStateValueIsAnEditorWithNoPin()
    {
        Assert.True(Catalog.TryGetType(CounterNode.NodeKey, out UINodeType counter));

        UINodePin next = Assert.Single(counter.Inputs, pin => pin.Name == nameof(CounterNode.Next));

        Assert.True(next.State);
        Assert.False(next.Hidden);
        Assert.False(next.HasPin);
    }

    [Fact]
    public async Task ACounterHandsOutTheNextValueAndKeepsWhereItStands()
    {
        UINodeDocument sheet = new([Counter(from: 1, to: 3)]);

        UINodeRunResult first = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
        UINodeRunResult second = await new UINodeRunner(Catalog).RunAsync(first.ApplyState(sheet), TestContext.Current.CancellationToken);

        Assert.True(first.TryGetOutput("count", nameof(CounterNode.Value), out var one));
        Assert.True(second.TryGetOutput("count", nameof(CounterNode.Value), out var two));
        Assert.Equal((1d, 2d), (one, two));
        Assert.Equal(3d, second.State["count"][nameof(CounterNode.Next)]);
        Assert.True(second.HasMore);
    }

    [Fact]
    public async Task ARunOfAllGoesUntilTheCounterEnds()
    {
        List<object?> kept = [];
        UINodeRunner runner = new(Catalog)
        {
            OnState = (_, _, value) =>
            {
                kept.Add(value);
                return ValueTask.CompletedTask;
            }
        };

        UINodeRunAllResult all = await runner.RunAllAsync(new UINodeDocument([Counter(from: 1, to: 3)]), 100, TestContext.Current.CancellationToken);

        Assert.Equal(3, all.Runs);
        Assert.Equal([2d, 3d, 4d], kept);
        Assert.False(all.Last.HasMore);

        // Past its end, a counter that does not start over stops the next run until it is reset.
        UINodeRunResult after = await runner.RunAsync(all.Document, TestContext.Current.CancellationToken);

        Assert.Contains("Reset", Assert.Single(after.Failures).Error.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TwoNestedCountersWalkEveryPairOnce()
    {
        UINode inner = new("x", CounterNode.NodeKey, values: Values((nameof(CounterNode.From), 0d), (nameof(CounterNode.To), 2d), (nameof(CounterNode.Wrap), true)));
        UINode outer = new("y", CounterNode.NodeKey, values: Values((nameof(CounterNode.From), 0d), (nameof(CounterNode.To), 1d)));
        UINodeDocument sheet = new([inner, outer], [new UINodeEdge("e", "x", nameof(CounterNode.Wrapped), "y", nameof(CounterNode.Advance))]);
        List<(object?, object?)> pairs = [];
        UINodeRunner runner = new(Catalog);
        var runs = 0;

        do
        {
            UINodeRunResult run = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

            Assert.True(run.TryGetOutput("x", nameof(CounterNode.Value), out var x));
            Assert.True(run.TryGetOutput("y", nameof(CounterNode.Value), out var y));
            pairs.Add((x, y));
            sheet = run.ApplyState(sheet);

            if (!run.HasMore)
                break;
        }
        while (++runs < 20);

        Assert.Equal([(0d, 0d), (1d, 0d), (2d, 0d), (0d, 1d), (1d, 1d), (2d, 1d)], pairs);
    }

    [Fact]
    public async Task ARangeWalksEveryPointOfItsGridAndEnds()
    {
        UINode range = new("grid", RangeXYNode.NodeKey, values: Values((nameof(RangeXYNode.ToX), 1d), (nameof(RangeXYNode.FromY), 5d), (nameof(RangeXYNode.ToY), 7d), (nameof(RangeXYNode.StepY), 2d)));
        List<(object?, object?)> points = [];
        UINodeRunner runner = new(Catalog);
        UINodeDocument sheet = new([range]);
        UINodeRunResult run;

        do
        {
            run = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

            Assert.True(run.TryGetOutput("grid", nameof(RangeXYNode.X), out var x));
            Assert.True(run.TryGetOutput("grid", nameof(RangeXYNode.Y), out var y));
            points.Add((x, y));
            sheet = run.ApplyState(sheet);
        }
        while (run.HasMore && points.Count < 10);

        Assert.Equal([(0d, 5d), (1d, 5d), (0d, 7d), (1d, 7d)], points);
        Assert.True(run.TryGetOutput("grid", nameof(RangeXYNode.Wrapped), out var wrapped));
        Assert.Equal(true, wrapped);
    }

    [Fact]
    public async Task ABoxMovesXFastestThenYThenZ()
    {
        UINode box = new("box", RangeXYZNode.NodeKey, values: Values((nameof(RangeXYZNode.ToX), 1d), (nameof(RangeXYZNode.ToY), 1d), (nameof(RangeXYZNode.ToZ), 1d)));

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(new UINodeDocument([box]), 100, TestContext.Current.CancellationToken);

        Assert.Equal(8, all.Runs);
        Assert.True(all.Last.TryGetOutput("box", nameof(RangeXYZNode.Z), out var z));
        Assert.Equal(1d, z);
        Assert.False(all.Last.HasMore);
    }

    [Fact]
    public void ARangeShowsHowManyPointsItHasTaken()
    {
        Assert.True(Catalog.TryGetType(RangeXYNode.NodeKey, out UINodeType range));

        UINodePin taken = Assert.Single(range.Inputs, pin => pin.Name == nameof(RangeXYNode.Taken));

        Assert.True(taken.State);
        Assert.False(taken.Hidden);
        Assert.False(taken.HasPin);
    }

    [Fact]
    public async Task ARunOfAllStopsAtItsLimitForACounterThatStartsOver()
    {
        UINode counter = Counter(from: 1, to: 2, wrap: true);

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(new UINodeDocument([counter]), 5, TestContext.Current.CancellationToken);

        Assert.Equal(5, all.Runs);
        Assert.True(all.Last.TryGetOutput("count", nameof(CounterNode.Value), out var last));
        Assert.Equal(1d, last);
    }

    [Fact]
    public async Task AFailureInAnotherBranchDoesNotStopARunOfAll()
    {
        // An image with no picture chosen fails every run; the counter beside it still counts to its end.
        UINodeDocument sheet = new([Counter(from: 1, to: 3), new UINode("picture", ImageNode.NodeKey)]);

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(sheet, 100, TestContext.Current.CancellationToken);

        Assert.Equal(3, all.Runs);
        Assert.Equal("picture", Assert.Single(all.Last.Failures).NodeId);
    }

    [Fact]
    public async Task ACounterWrappingIntoAnothersAdvanceIsALoopInsideALoop()
    {
        UINodeDocument sheet = new(
            [
                new UINode("y", CounterNode.NodeKey, values: Values((nameof(CounterNode.From), 1), (nameof(CounterNode.To), 2), (nameof(CounterNode.Wrap), true))),
                new UINode("x", CounterNode.NodeKey, values: Values((nameof(CounterNode.From), 1), (nameof(CounterNode.To), 3)))
            ],
            [new UINodeEdge("e1", "y", nameof(CounterNode.Wrapped), "x", nameof(CounterNode.Advance))]);
        List<(object?, object?)> pairs = [];
        UINodeRunner runner = new(Catalog);

        for (UINodeRunResult? result = null; result is null || result.HasMore;)
        {
            result = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);
            sheet = result.ApplyState(sheet);
            _ = result.TryGetOutput("x", nameof(CounterNode.Value), out var x);
            _ = result.TryGetOutput("y", nameof(CounterNode.Value), out var y);
            pairs.Add((x, y));
        }

        Assert.Equal([(1d, 1d), (1d, 2d), (2d, 1d), (2d, 2d), (3d, 1d), (3d, 2d)], pairs);
    }

    [Theory]
    [InlineData(UIRandomMode.Fixed, 42)]
    [InlineData(UIRandomMode.Increment, 43)]
    [InlineData(UIRandomMode.Decrement, 41)]
    public async Task ARandomNumberComesOfItsSeedAndTheSeedMovesAsItsModeSays(UIRandomMode mode, int next)
    {
        UINodeDocument sheet = new([new UINode("dice", RandomNode.NodeKey, values: Values((nameof(RandomNode.From), 1), (nameof(RandomNode.To), 6), (nameof(RandomNode.Whole), true), (nameof(RandomNode.Mode), mode.ToString()), (nameof(RandomNode.Seed), 42)))]);

        UINodeRunResult first = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
        UINodeRunResult again = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(first.TryGetOutput("dice", nameof(RandomNode.Value), out var value));
        Assert.True(again.TryGetOutput("dice", nameof(RandomNode.Value), out var same));
        Assert.Equal(value, same);
        Assert.InRange((double)value!, 1, 6);
        Assert.Equal(Math.Floor((double)value!), (double)value!);
        Assert.Equal(next, mode == UIRandomMode.Fixed ? 42 : first.State["dice"][nameof(RandomNode.Seed)]);
    }

    [Fact]
    public async Task ASheetWithNoSequenceRunsOnce()
    {
        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(new UINodeDocument([new UINode("n", NumberNode.NodeKey)]), 100, TestContext.Current.CancellationToken);

        Assert.Equal(1, all.Runs);
    }

    [Fact]
    public void ARelativePathStartsFromTheBaseAndAnAbsoluteOneIsTakenAsIs()
    {
        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true };
        var elsewhere = Path.Combine(Path.GetTempPath(), "a.txt");

        Assert.Equal(Path.Combine(_folder, "in", "a.txt"), files.Resolve("in/a.txt"));
        Assert.Equal(elsewhere, files.Resolve(elsewhere));
    }

    [Fact]
    public async Task TheApplicationsCheckDecidesWhatIsWritten()
    {
        UINodeFiles files = new() { BasePath = _folder, Allow = (_, access) => access == UINodeFileAccess.Read };

        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out", "a.txt", new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task AFilterLeadingOutOfTheFolderAnswersToTheCheckFileByFile()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));
        await File.WriteAllBytesAsync(Path.Combine(_folder, "secret.txt"), [1], TestContext.Current.CancellationToken);

        var inside = Path.Combine(_folder, "in") + Path.DirectorySeparatorChar;
        UINodeFiles open = new() { BasePath = _folder, Allow = static (_, _) => true };
        UINodeFiles checkedFiles = new() { BasePath = _folder, Allow = (path, _) => path.StartsWith(inside, StringComparison.OrdinalIgnoreCase) || path == inside[..^1] };

        _ = Assert.Single(open.List("in", "../*.txt", recursive: false));
        Assert.Empty(checkedFiles.List("in", "../*.txt", recursive: false));
    }

    [Fact]
    public async Task AFileLargerThanTheFilesReadIsRefusedRatherThanReadWhole()
    {
        await File.WriteAllBytesAsync(Path.Combine(_folder, "small.bin"), new byte[10], TestContext.Current.CancellationToken);
        await File.WriteAllBytesAsync(Path.Combine(_folder, "large.bin"), new byte[11], TestContext.Current.CancellationToken);

        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true, MaxReadBytes = 10 };

        Assert.Equal(10, (await files.ReadAsync("small.bin", TestContext.Current.CancellationToken)).Length);
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.ReadAsync("large.bin", TestContext.Current.CancellationToken));
        Assert.Equal(UINodeFiles.DefaultMaxReadBytes, new UINodeFiles().MaxReadBytes);
    }

    [Fact]
    public async Task AFileLargerThanTheFilesWriteIsRefusedAndNothingIsWritten()
    {
        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true, MaxWriteBytes = 10 };

        _ = await files.WriteAsync("out", "small.bin", new byte[10], overwrite: true, TestContext.Current.CancellationToken);
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out", "large.bin", new byte[11], overwrite: true, TestContext.Current.CancellationToken));
        Assert.False(File.Exists(Path.Combine(_folder, "out", "large.bin")));
        Assert.Equal(UINodeFiles.DefaultMaxWriteBytes, new UINodeFiles().MaxWriteBytes);
    }

    [Fact]
    public async Task FilesRegisteredWithNoCheckRefuseEveryPath()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));
        await File.WriteAllBytesAsync(Path.Combine(_folder, "in", "a.txt"), [1], TestContext.Current.CancellationToken);

        UINodeFiles files = new() { BasePath = _folder };

        _ = Assert.Throws<UINodeFailureException>(() => files.Resolve("in/a.txt"));
        _ = Assert.Throws<UINodeFailureException>(() => files.List("in", "*", recursive: false));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.ReadAsync("in/a.txt", TestContext.Current.CancellationToken));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out", "b.txt", new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ALinkInsideAnAllowedFolderLeadsNowhereTheCheckHasNotSeen()
    {
        var inside = Path.Combine(_folder, "in");
        var secret = Path.Combine(_folder, "secret");

        _ = Directory.CreateDirectory(inside);
        _ = Directory.CreateDirectory(secret);
        await File.WriteAllBytesAsync(Path.Combine(secret, "a.txt"), [1], TestContext.Current.CancellationToken);

        try
        {
            _ = Directory.CreateSymbolicLink(Path.Combine(inside, "folder"), secret);
            _ = File.CreateSymbolicLink(Path.Combine(inside, "file.txt"), Path.Combine(secret, "a.txt"));
        }
        catch (Exception exception) when (exception is UnauthorizedAccessException or IOException)
        {
            Assert.Skip("This system does not let the test make a link.");
        }

        UINodeFiles files = new() { BasePath = _folder, Allow = (path, _) => UINodeFiles.IsInside(path, inside) };

        Assert.Equal(Path.Combine(UINodeFiles.RealPath(secret), "a.txt"), UINodeFiles.RealPath(Path.Combine(inside, "folder", "a.txt")));
        Assert.False(UINodeFiles.IsInside(Path.Combine(inside, "folder", "a.txt"), inside));
        Assert.True(UINodeFiles.IsInside(Path.Combine(inside, "folder", "a.txt"), secret));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.ReadAsync("in/folder/a.txt", TestContext.Current.CancellationToken));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.ReadAsync("in/file.txt", TestContext.Current.CancellationToken));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("in/folder", "b.txt", new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));
        Assert.Empty(files.List("in", "folder/*", recursive: false));
    }

    [Fact]
    public void APathIsInsideAFolderOnlyPastItsSeparator()
    {
        var work = Path.Combine(_folder, "work");

        Assert.True(UINodeFiles.IsInside(work, work));
        Assert.True(UINodeFiles.IsInside(work + Path.DirectorySeparatorChar, work));
        Assert.True(UINodeFiles.IsInside(Path.Combine(work, "out", "a.png"), work + Path.DirectorySeparatorChar));
        Assert.False(UINodeFiles.IsInside(Path.Combine(_folder, "work2", "a.png"), work));
        Assert.False(UINodeFiles.IsInside(Path.Combine(work, "..", "secret.txt"), work));
        Assert.False(UINodeFiles.IsInside(_folder, work));
        Assert.True(UINodeFiles.IsInside(Path.Combine(work, "a.png"), Path.GetPathRoot(work)!));

        // As the system compares names: one folder on Windows and macOS, two elsewhere.
        Assert.Equal(OperatingSystem.IsWindows() || OperatingSystem.IsMacOS(), UINodeFiles.IsInside(Path.Combine(work.ToUpperInvariant(), "a.png"), work));
    }

    [Fact]
    public async Task AFileAlreadyThereIsReplacedOnlyWhenAsked()
    {
        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true };
        var expected = Path.Join("out/deep", "a.txt");

        var path = await files.WriteAsync("out/deep", "a.txt", new byte[] { 1 }, overwrite: false, TestContext.Current.CancellationToken);

        Assert.Equal(expected, path);
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out/deep", "a.txt", new byte[] { 2 }, overwrite: false, TestContext.Current.CancellationToken));
        Assert.Equal(expected, await files.WriteAsync("out/deep", "a.txt", new byte[] { 2 }, overwrite: true, TestContext.Current.CancellationToken));
        Assert.Equal([2], await files.ReadAsync(expected, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task AFileKindReachesNothingUntilTheApplicationOpensTheDisk()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));
        await File.WriteAllBytesAsync(Path.Combine(_folder, "in", "a.txt"), [1], TestContext.Current.CancellationToken);

        UINodeDocument sheet = new([new UINode("files", FilesInFolderNode.NodeKey, values: Values((nameof(FilesInFolderNode.Folder), Path.Combine(_folder, "in"))))]);

        UINodeRunResult closed = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
        UINodeRunResult opened = await new UINodeRunner(Catalog, new Services(new UINodeFiles { Allow = static (_, _) => true }, new UINodeImageMemoryStore(new Addresses()))).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Contains("AddGraphFiles", Assert.Single(closed.Failures).Error.Key, StringComparison.Ordinal);
        Assert.True(opened.Success, opened.Error?.Key);
        Assert.True(opened.TryGetOutput("files", nameof(FilesInFolderNode.Name), out var name));
        Assert.Equal("a.txt", name);
    }

    [Fact]
    public async Task AFolderGoesOnFromTheFileTakenLastWhenAFileArrivesBeforeIt()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));

        foreach (var name in new[] { "b.txt", "d.txt" })
            await File.WriteAllBytesAsync(Path.Combine(_folder, "in", name), [1], TestContext.Current.CancellationToken);

        UINodeRunner runner = new(Catalog, new Services(new UINodeFiles { BasePath = _folder, Allow = static (_, _) => true }, new UINodeImageMemoryStore(new Addresses())));
        UINodeDocument sheet = new([new UINode("files", FilesInFolderNode.NodeKey, values: Values((nameof(FilesInFolderNode.Folder), "in")))]);

        UINodeRunResult first = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        sheet = first.ApplyState(sheet);
        // A file that sorts before the one taken arrives: counted by place, the next run would take "b" again.
        await File.WriteAllBytesAsync(Path.Combine(_folder, "in", "a.txt"), [1], TestContext.Current.CancellationToken);

        UINodeRunResult second = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(first.TryGetOutput("files", nameof(FilesInFolderNode.Name), out var taken));
        Assert.True(second.TryGetOutput("files", nameof(FilesInFolderNode.Name), out var next));
        Assert.Equal("b.txt", taken);
        Assert.Equal("d.txt", next);
        Assert.False(second.HasMore);
    }

    [Fact]
    public async Task LoadImageRefusesAFileThatIsNoPicture()
    {
        await File.WriteAllTextAsync(Path.Combine(_folder, "secrets.json"), "not a picture, only text", TestContext.Current.CancellationToken);

        UINodeImageMemoryStore store = new(new Addresses());
        UINodeDocument sheet = new([new UINode("load", LoadImageNode.NodeKey, values: Values((nameof(LoadImageNode.Path), "secrets.json")))]);

        UINodeRunResult result = await new UINodeRunner(Catalog, new Services(new UINodeFiles { BasePath = _folder, Allow = static (_, _) => true }, store)).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Contains("not a picture", Assert.Single(result.Failures).Error.Key, StringComparison.Ordinal);
        Assert.Equal(0, store.Count);
    }

    [Fact]
    public async Task ALoadedPictureRunAgainWritesNoNewPicture()
    {
        await File.WriteAllBytesAsync(Path.Combine(_folder, "a.png"), Picture(40, 20), TestContext.Current.CancellationToken);

        UINodeImageMemoryStore store = new(new Addresses());
        UINodeRunner runner = new(Catalog, new Services(new UINodeFiles { BasePath = _folder, Allow = static (_, _) => true }, store)) { Cache = new UINodeRunCache() };
        UINodeDocument sheet = new(
            [
                new UINode("load", LoadImageNode.NodeKey, values: Values((nameof(LoadImageNode.Path), "a.png"))),
                new UINode("resize", ResizeImageNode.NodeKey, values: Values((nameof(ResizeImageNode.Width), 10), (nameof(ResizeImageNode.Height), 10)))
            ],
            [new UINodeEdge("e1", "load", nameof(LoadImageNode.Result), "resize", nameof(ResizeImageNode.Image))]);

        UINodeRunResult first = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);
        var kept = store.Count;
        UINodeRunResult second = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(first.Success, first.Error?.Key);
        Assert.True(second.Success, second.Error?.Key);
        // Load image always runs, but the same file is the same picture at the same address, so the resize below it is handed on.
        Assert.Equal(2, kept);
        Assert.Equal(kept, store.Count);
        Assert.True(first.TryGetOutput("resize", nameof(ResizeImageNode.Result), out var before));
        Assert.True(second.TryGetOutput("resize", nameof(ResizeImageNode.Result), out var after));
        Assert.Equal(before, after);
    }

    [Fact]
    public async Task EveryPictureOfAFolderIsLoadedResizedAndSaved()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));

        foreach (var name in new[] { "b.png", "a.png", "notes.txt" })
            await File.WriteAllBytesAsync(Path.Combine(_folder, "in", name), name.EndsWith(".png", StringComparison.Ordinal) ? Picture(40, 20) : [1], TestContext.Current.CancellationToken);

        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true };
        UINodeImageMemoryStore store = new(new Addresses());
        UINodeDocument sheet = new(
            [
                new UINode("files", FilesInFolderNode.NodeKey, values: Values((nameof(FilesInFolderNode.Folder), "in"), (nameof(FilesInFolderNode.Filter), "*.png"))),
                new UINode("load", LoadImageNode.NodeKey),
                new UINode("resize", ResizeImageNode.NodeKey, values: Values((nameof(ResizeImageNode.Width), 10), (nameof(ResizeImageNode.Height), 10))),
                new UINode("save", SaveImageNode.NodeKey, values: Values((nameof(SaveImageNode.Folder), "out")))
            ],
            [
                new UINodeEdge("e1", "files", nameof(FilesInFolderNode.Path), "load", nameof(LoadImageNode.Path)),
                new UINodeEdge("e2", "load", nameof(LoadImageNode.Result), "resize", nameof(ResizeImageNode.Image)),
                new UINodeEdge("e3", "resize", nameof(ResizeImageNode.Result), "save", nameof(SaveImageNode.Image)),
                new UINodeEdge("e4", "files", nameof(FilesInFolderNode.Name), "save", nameof(SaveImageNode.Name))
            ]);

        UINodeRunAllResult all = await new UINodeRunner(Catalog, new Services(files, store)).RunAllAsync(sheet, 100, TestContext.Current.CancellationToken);

        Assert.True(all.Last.Success, all.Last.Error?.Key);
        Assert.Equal(2, all.Runs);
        Assert.Equal(["a.png", "b.png"], [.. Directory.GetFiles(Path.Combine(_folder, "out")).Select(Path.GetFileName).Order(StringComparer.Ordinal)]);

        using SKBitmap written = SKBitmap.Decode(Path.Combine(_folder, "out", "a.png"));

        Assert.Equal((10, 5), (written.Width, written.Height));
    }

    [Fact]
    public async Task MalformedFilePathsAndPatternsFailCleanlyWithNodeFailure()
    {
        _ = Directory.CreateDirectory(Path.Combine(_folder, "in"));
        UINodeFiles files = new() { BasePath = _folder, Allow = static (_, _) => true };

        _ = Assert.Throws<UINodeFailureException>(() => files.Resolve("in/a\0b.txt"));
        _ = Assert.Throws<UINodeFailureException>(() => files.List("in", "C:/*", recursive: false));
        _ = Assert.Throws<UINodeFailureException>(() => files.List("in", "sub:dir/*", recursive: false));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("", "a.txt", new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));
        _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out", "a:b.txt", new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));

        foreach (var bad in new[] { ".. ", "...", "trailing.", "trailing ", "sub/a.txt", "sub\\a.txt", "a\u0001b.txt", "a\u001Fb.txt", "CON", "con.png", "PRN.txt", "AUX", "NUL.tar.gz", "CONIN$", "CONOUT$.log", "COM0", "COM1.png", "LPT9.txt", "COM\u00B9.png", "NUL .png" })
            _ = await Assert.ThrowsAsync<UINodeFailureException>(() => files.WriteAsync("out", bad, new byte[] { 1 }, overwrite: true, TestContext.Current.CancellationToken));

        UINodeImageMemoryStore store = new(new Addresses());
        var imageAddress = await store.WriteAsync(new UINodeImageFile(Picture(8, 8), "image/png", "sample.png"), TestContext.Current.CancellationToken);
        UINodeRunner runner = new(Catalog, new Services(files, store));

        foreach (var badImageName in new[] { ".. ", "..", "../escape", "sub\\escape", "CON", "LPT1.jpg", "bad\u0007name" })
        {
            UINodeDocument badSave = new([new UINode("save", SaveImageNode.NodeKey, values: Values((nameof(SaveImageNode.Image), imageAddress), (nameof(SaveImageNode.Folder), "out"), (nameof(SaveImageNode.Name), badImageName)))]);
            UINodeRunResult failed = await runner.RunAsync(badSave, TestContext.Current.CancellationToken);

            Assert.False(failed.Success);
        }
    }

    private static UINode Counter(double from, double to, bool wrap = false)
        => new("count", CounterNode.NodeKey, values: Values((nameof(CounterNode.From), from), (nameof(CounterNode.To), to), (nameof(CounterNode.Wrap), wrap)));

    private static Dictionary<string, object?> Values(params (string Name, object? Value)[] values)
    {
        Dictionary<string, object?> map = [with(StringComparer.Ordinal)];

        foreach ((var name, var value) in values)
            map[name] = value;

        return map;
    }

    private static byte[] Picture(int width, int height)
    {
        using SKBitmap bitmap = new(width, height);

        bitmap.Erase(SKColors.Teal);

        using SKData png = bitmap.Encode(SKEncodedImageFormat.Png, 100);

        return png.ToArray();
    }

    private sealed class Addresses : IUIContentAddressResolver
    {
        public string AddressOf(string key)
            => "/content/" + key;
    }

    private sealed class Services(UINodeFiles files, UINodeImageMemoryStore store) : IServiceProvider
    {
        public object? GetService(Type serviceType)
            => serviceType == typeof(UINodeFiles) ? files : serviceType == typeof(IUINodeImageStore) ? store : null;
    }
}
