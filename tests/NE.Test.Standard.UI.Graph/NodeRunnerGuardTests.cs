using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// What the runner takes from outside itself: a node's own code throwing anywhere, not only in its execution; a number JSON cannot
/// spell on its way to a display; a state changed in place; and a document from the browser that names no kind or one id twice.
/// </summary>
public sealed class NodeRunnerGuardTests
{
    [GraphNode(Category = "Values")]
    internal sealed class ConstantNode : IGraphNode
    {
        [GraphInput(NoPin = true)]
        public int Value { get; set; }

        [GraphOutput]
        public int Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Value;
    }

    // An output read off a getter that divides: nothing throws until the runner reads it.
    [GraphNode(Category = "Maths")]
    internal sealed class RatioNode : IGraphNode
    {
        [GraphInput]
        public int Left { get; set; }

        [GraphInput]
        public int Right { get; set; }

        [GraphOutput]
        public int Ratio => Left / Right;

        public void Execute(UINodeRunContext context)
        {
        }
    }

    [GraphNode(Category = "Maths")]
    internal sealed class FussyInputNode : IGraphNode
    {
        [GraphInput]
        public int Value
        {
            get;
            set => field = value >= 0 ? value : throw new ArgumentOutOfRangeException(nameof(value), "below zero.");
        }

        [GraphOutput]
        public int Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Value;
    }

    [GraphNode(Category = "Values")]
    internal sealed class BrokenSequenceNode : IGraphNode, IGraphNodeSequence
    {
        [GraphOutput]
        public int Result { get; set; }

        public bool HasMore => throw new InvalidOperationException("no count.");

        public void Execute(UINodeRunContext context)
            => Result = 1;
    }

    // Its display falls only once it has run: the catalogue reads a pin's default off a fresh instance.
    [GraphNode(Category = "Output")]
    internal sealed class BrokenDisplayNode : IGraphNode
    {
        private bool _ran;

        [GraphInput(Display = true)]
        public object? Shown => _ran ? throw new InvalidOperationException("no picture.") : null;

        public void Execute(UINodeRunContext context)
            => _ran = true;
    }

    [GraphNode(Category = "Maths")]
    internal sealed class DoublingNode : IGraphNode
    {
        [GraphInput]
        public int Value { get; set; }

        [GraphOutput]
        public int Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Value * 2;
    }

    // Keeps what it has seen in a list it adds to in place, and has more until it has seen three.
    [GraphNode(Category = "Values")]
    internal sealed class SeenNode : IGraphNode, IGraphNodeSequence
    {
        [GraphInput(State = true)]
        public List<int> Seen { get; set; } = [];

        [GraphOutput]
        public int Count { get; set; }

        public bool HasMore => Seen.Count < 3;

        public void Execute(UINodeRunContext context)
        {
            Seen.Add(Seen.Count);
            Count = Seen.Count;
        }
    }

    [GraphNode(Category = "Values")]
    internal sealed class LevelNode : IGraphNode
    {
        [GraphInput(State = true)]
        public double Level { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Level;
    }

    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes(typeof(ConstantNode), typeof(RatioNode), typeof(FussyInputNode), typeof(BrokenSequenceNode), typeof(BrokenDisplayNode), typeof(DoublingNode), typeof(SeenNode), typeof(LevelNode));

    [Fact]
    public async Task NodeCodeThrowingOutsideItsExecutionFailsItsBranchAndLeavesTheRestRunning()
    {
        List<string> reported = [];
        List<string> progress = [];
        UINodeRunner runner = new(Catalog)
        {
            OnStatus = (nodeId, state, _, _) =>
            {
                reported.Add($"{nodeId}:{state}");
                return ValueTask.CompletedTask;
            },
            OnRunProgress = (completed, total) =>
            {
                progress.Add($"{completed}/{total}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new(
            [
                Constant("one", 1),
                Constant("minus", -1),
                new UINode("ratio", nameof(RatioNode), values: Values(("Left", 1))),
                new UINode("below", nameof(DoublingNode)),
                new UINode("fussy", nameof(FussyInputNode)),
                new UINode("sequence", nameof(BrokenSequenceNode)),
                new UINode("display", nameof(BrokenDisplayNode)),
                Constant("apart", 4),
                new UINode("twice", nameof(DoublingNode))
            ],
            [
                new UINodeEdge("e1", "one", nameof(ConstantNode.Result), "ratio", nameof(RatioNode.Left)),
                new UINodeEdge("e2", "ratio", nameof(RatioNode.Ratio), "below", nameof(DoublingNode.Value)),
                new UINodeEdge("e3", "minus", nameof(ConstantNode.Result), "fussy", nameof(FussyInputNode.Value)),
                new UINodeEdge("e4", "apart", nameof(ConstantNode.Result), "twice", nameof(DoublingNode.Value))
            ]);

        UINodeRunResult result = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(["display", "fussy", "ratio", "sequence"], result.Failures.Select(failure => failure.NodeId).Order());
        Assert.Equal<string>(["below"], result.Skipped);
        Assert.False(result.TryGetOutput("ratio", nameof(RatioNode.Ratio), out _));
        Assert.True(result.TryGetOutput("twice", nameof(DoublingNode.Result), out var twice));
        Assert.Equal(8, twice);

        // Every node ends somewhere other than running, and the run's line reaches its end.
        foreach (var failed in new[] { "ratio", "fussy", "sequence", "display" })
            Assert.Equal($"{failed}:Error", reported.Last(line => line.StartsWith(failed + ":", StringComparison.Ordinal)));

        Assert.Equal("9/9", progress[^1]);
    }

    [Fact]
    public void ADisplaysNumberThatJsonCannotSpellIsSentAsItsText()
    {
        Assert.Equal("NaN", new SetNodeDisplayEffect("canvas", "n", "Value", double.NaN).Value);
        Assert.Equal("-Infinity", new SetNodeDisplayEffect("canvas", "n", "Value", float.NegativeInfinity).Value);
        Assert.Equal(["1", "Infinity"], (IEnumerable<object?>)new SetNodeDisplayEffect("canvas", "n", "Value", new[] { 1d, double.PositiveInfinity }).Value!, new TextComparer());

        // A record carrying one goes as its text too, and nothing of either breaks the JSON it travels in.
        SetNodeDisplayEffect record = new("canvas", "n", "Value", new Reading(double.NaN));

        Assert.Equal(new Reading(double.NaN).ToString(), record.Value);
        _ = JsonSerializer.Serialize(new[] { record.Value, new SetNodeDisplayEffect("canvas", "n", "Value", double.NaN).Value }, JsonSerializerOptions.Web);
    }

    internal sealed record Reading(double Level);

    internal sealed record Shot(string Name, UINodeImage Picture);

    [Fact]
    public void APictureIsMarkedAsOneOnTheWireAloneInARecordAndInAList()
    {
        var alone = JsonSerializer.Serialize(new SetNodeDisplayEffect("canvas", "n", "Value", new UINodeImage("/content/a", 40, 30)).Value, JsonSerializerOptions.Web);
        var inside = JsonSerializer.Serialize(new SetNodeDisplayEffect("canvas", "n", "Value", new Shot("sea", new UINodeImage("/content/b"))).Value, JsonSerializerOptions.Web);
        var listed = JsonSerializer.Serialize(new SetNodeDisplayEffect("canvas", "n", "Value", new[] { new UINodeImage("/content/c") }).Value, JsonSerializerOptions.Web);

        Assert.Equal(/*lang=json,strict*/ """{"$image":"/content/a","width":40,"height":30}""", alone);
        Assert.Equal(/*lang=json,strict*/ """{"name":"sea","picture":{"$image":"/content/b"}}""", inside);
        Assert.Equal(/*lang=json,strict*/ """[{"$image":"/content/c"}]""", listed);
        Assert.Equal(new UINodeImage("/content/a", 40, 30), JsonSerializer.Deserialize<UINodeImage>(alone, JsonSerializerOptions.Web));
    }

    [Fact]
    public async Task AStateThatJsonCannotSpellIsSentAsItsTextAndReadBackAsTheNumber()
    {
        Assert.Equal("NaN", new SetNodeValueEffect("canvas", "n", "Level", double.NaN).Value);
        Assert.Equal([1d, "Infinity"], (IEnumerable<object?>)new SetNodeValueEffect("canvas", "n", "Levels", new List<double> { 1, double.PositiveInfinity }).Value!);

        List<double> finite = [1, 2];

        Assert.Same(finite, new SetNodeValueEffect("canvas", "n", "Levels", finite).Value);

        // The text the canvas keeps is the number again on the next run.
        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(new UINodeDocument([new UINode("level", nameof(LevelNode), values: Values(("Level", "NaN")))]), TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("level", nameof(LevelNode.Result), out var level));
        Assert.True(double.IsNaN(Assert.IsType<double>(level)));
    }

    private sealed class TextComparer : IEqualityComparer<object?>
    {
        public new bool Equals(object? x, object? y)
            => string.Equals(Convert.ToString(x, System.Globalization.CultureInfo.InvariantCulture), Convert.ToString(y, System.Globalization.CultureInfo.InvariantCulture), StringComparison.Ordinal);

        public int GetHashCode(object? obj)
            => 0;
    }

    [Fact]
    public async Task AStateChangedInPlaceIsKeptAndARunOfAllGoesOnFromIt()
    {
        List<int> first = [];
        UINodeDocument document = new([new UINode("seen", nameof(SeenNode), values: Values(("Seen", first)))]);

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(document, 10, TestContext.Current.CancellationToken);

        Assert.Equal(3, all.Runs);
        Assert.Equal([0, 1, 2], Assert.IsType<List<int>>(all.Document.Nodes[0].Values["Seen"]));
        // The document a run started from is not changed under it: each run's node works its own copy.
        Assert.Empty(first);
    }

    [Fact]
    public async Task ADocumentsNodeWithNoKindOrAnIdTakenBeforeIsLeftOut()
    {
        List<string> progress = [];
        UINodeRunner runner = new(Catalog)
        {
            OnRunProgress = (completed, total) =>
            {
                progress.Add($"{completed}/{total}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new(
            [null!, new UINode("kindless", null!), new UINode(null!, nameof(ConstantNode)), Constant("same", 1), Constant("same", 2), new UINode("twice", nameof(DoublingNode))],
            [null!, new UINodeEdge("e0", "same", null!, "twice", nameof(DoublingNode.Value)), new UINodeEdge("e1", "same", nameof(ConstantNode.Result), "twice", nameof(DoublingNode.Value))]);

        UINodeRunResult result = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.Success);
        Assert.True(result.TryGetOutput("twice", nameof(DoublingNode.Result), out var twice));
        Assert.Equal(2, twice);
        Assert.Equal("2/2", progress[^1]);
        Assert.Equal(5, document.Nodes.Length);
    }

    private static UINode Constant(string id, int value)
        => new(id, nameof(ConstantNode), values: Values(("Value", value)));

    private static Dictionary<string, object?> Values(params (string Name, object? Value)[] values)
    {
        Dictionary<string, object?> map = [with(StringComparer.Ordinal)];

        foreach ((var name, var value) in values)
            map[name] = value;

        return map;
    }
}
