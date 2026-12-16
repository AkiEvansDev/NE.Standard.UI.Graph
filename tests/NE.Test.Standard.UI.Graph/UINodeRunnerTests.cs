using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Localization;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The runner: the order the connections put the nodes in, the values that travel along them, and what a failure leaves behind.
/// </summary>
public sealed class UINodeRunnerTests
{
    [GraphNode(Category = "Values")]
    internal sealed class ConstantNode : IGraphNode
    {
        [GraphInput(NoPin = true)]
        public double Value { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Value;
    }

    internal enum Shade
    {
        Light,
        Dark
    }

    // What a list of combo-box rows sends: the chosen values as texts, which the run hands the node as its own enum.
    [GraphNode(Category = "Values")]
    internal sealed class ShadesNode : IGraphNode
    {
        [GraphInput(NoPin = true)]
        public Shade[] Shades { get; set; } = [];

        [GraphOutput]
        public int Dark { get; set; }

        public void Execute(UINodeRunContext context)
            => Dark = Shades.Count(shade => shade == Shade.Dark);
    }

    // Asynchronous for the reporting alone: only a node that waits can say something in the middle of itself.
    [GraphNode(Category = "Maths")]
    internal sealed class AddNode : IGraphNodeAsync
    {
        [GraphInput]
        public double Left { get; set; }

        [GraphInput]
        public double Right { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public async ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken = default)
        {
            await context.ReportAsync("adding", 0.5).ConfigureAwait(false);
            Result = Left + Right;
        }
    }

    // Reports its step as a word of the application's, which the page's language writes.
    [GraphNode(Category = "Maths")]
    internal sealed class WordReportingNode : IGraphNodeAsync
    {
        [GraphOutput]
        public double Result { get; set; }

        public async ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken = default)
            => await context.ReportAsync(UIPhrase.Of("app.step", ("index", 1)), 0.25).ConfigureAwait(false);
    }

    // Writes as it waits: the line is sent before the node carries on.
    [GraphNode(Category = "Maths")]
    internal sealed class WaitingWriterNode : IGraphNodeAsync
    {
        [GraphOutput]
        public double Result { get; set; }

        public async ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken = default)
            => await context.LogAsync("sent").ConfigureAwait(false);
    }

    // Writes straight through and then falls: the line it kept reaches the log before the failure's own.
    [GraphNode(Category = "Maths")]
    internal sealed class FallingWriterNode : IGraphNode
    {
        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
        {
            context.Log("kept", UINodeLogLevel.Warning);

            throw new UINodeFailureException("fell.");
        }
    }

    [GraphNode(Category = "Maths")]
    internal sealed class FailingNode : IGraphNode
    {
        [GraphInput]
        public double Value { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => throw new UINodeFailureException("no.");
    }

    [GraphNode(Category = "Maths")]
    internal sealed class DoublingNode : IGraphNodeAsync
    {
        [GraphInput]
        public double Value { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken = default)
        {
            Result = Value * 2;
            return ValueTask.CompletedTask;
        }
    }

    [GraphNode(Category = "Output")]
    internal sealed class ShowNode
    {
        [GraphInput(Display = true)]
        public object? Shown { get; set; }
    }

    // One pin, several connections: they gather into the collection the property declares, in the edges' own order.
    [GraphNode(Category = "Maths")]
    internal sealed class GatherNode : IGraphNode
    {
        [GraphInput(Multiple = true)]
        public double[] Values { get; set; } = [];

        [GraphOutput]
        public string Order { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Order = string.Join(",", Values);
    }

    // A value the node cannot run without: the runner stops it before it is called rather than handing it nothing.
    [GraphNode(Category = "Values")]
    internal sealed class NamedNode : IGraphNode
    {
        [GraphInput(NoPin = true, Required = true)]
        public string Name { get; set; } = string.Empty;

        [GraphOutput]
        public string Result { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Result = Name;
    }

    [GraphNode(Category = "Values")]
    internal sealed class ServiceNode : IGraphNode
    {
        [GraphOutput]
        public string Result { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Result = context.Services?.GetService(typeof(string)) as string ?? "none";
    }

    private static UINodeCatalog Catalog()
        => UINodeCatalog.FromTypes(typeof(ConstantNode), typeof(AddNode), typeof(FailingNode), typeof(DoublingNode), typeof(ShowNode), typeof(ServiceNode), typeof(NamedNode), typeof(GatherNode), typeof(WaitingWriterNode), typeof(FallingWriterNode));

    private static UINode Constant(string id, double value)
        => new(id, nameof(ConstantNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Value"] = value });

    [Fact]
    public async Task AListOfChosenValuesReachesTheNodeAsItsEnum()
    {
        UINodeRunner runner = new(UINodeCatalog.FromTypes(typeof(ShadesNode)));
        UINode node = new("shades", nameof(ShadesNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ShadesNode.Shades)] = new object?[] { "Dark", "Light", "Dark" } });

        UINodeRunResult result = await runner.RunAsync(new UINodeDocument([node], []), TestContext.Current.CancellationToken);

        Assert.True(result.Success, result.Error?.Key);
        Assert.True(result.TryGetOutput("shades", nameof(ShadesNode.Dark), out var dark));
        Assert.Equal(2, dark);
    }

    [Fact]
    public void ADisplayCutsALongListAndALongTextShortAndSaysHowMuchIsLeftInTheGraphsWord()
    {
        SetNodeDisplayEffect list = new("canvas", "n", "Value", Enumerable.Range(0, 1000).ToArray());
        SetNodeDisplayEffect text = new("canvas", "n", "Value", new string('x', 50_000));
        SetNodeDisplayEffect fields = new("canvas", "n", "Value", new Dictionary<string, object?>(StringComparer.Ordinal) { ["width"] = 4 });

        List<object?> shown = Assert.IsType<List<object?>>(list.Value);

        Assert.Equal(201, shown.Count);
        AssertMore(800, shown[^1]);

        // A text cut short is two lines: its first characters, then what was left out.
        List<object?> lines = Assert.IsType<List<object?>>(text.Value);

        Assert.Equal(10_000, Assert.IsType<string>(lines[0]).Length);
        AssertMore(40_000, lines[1]);
        // A record's fields stay a record, not a list of pairs.
        _ = Assert.IsType<Dictionary<string, object?>>(fields.Value);
    }

    /// <summary>What was left out travels as the graph's word with its count, which the page fills and picks the plural form of.</summary>
    private static void AssertMore(int count, object? shown)
    {
        UIPhrase phrase = Assert.IsType<UIPhrase>(shown);

        Assert.Equal(UIGraphWords.More, phrase.Key);
        Assert.Equal<object?>(count, phrase.Arguments!["count"]);
    }

    [Fact]
    public void ADisplayValueThatCannotTravelAsJsonIsSentAsItsText()
    {
        Looped looped = new();

        looped.Self = looped;

        SetNodeDisplayEffect effect = new("canvas", "n", "Value", looped);

        Assert.Equal(nameof(Looped), effect.Value);
    }

    /// <summary>A value that holds itself: JSON would write it for ever, and the connection it went over would break.</summary>
    internal sealed class Looped
    {
        public Looped? Self { get; set; }

        public override string ToString()
            => nameof(Looped);
    }

    [Fact]
    public async Task RunsTheNodesInTheOrderTheirConnectionsPutThem()
    {
        UINodeDocument document = new(
            [Constant("a", 2), Constant("b", 3), new UINode("sum", nameof(AddNode))],
            [
                new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "sum", nameof(AddNode.Left)),
                new UINodeEdge("e2", "b", nameof(ConstantNode.Result), "sum", nameof(AddNode.Right))
            ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.Success);
        Assert.True(result.TryGetOutput("sum", nameof(AddNode.Result), out var value));
        Assert.Equal(5d, value);
    }

    [Fact]
    public async Task AnAsynchronousKindRunsThroughItsOwnMethod()
    {
        UINodeDocument document = new(
            [Constant("a", 4), new UINode("twice", nameof(DoublingNode))],
            [new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "twice", nameof(DoublingNode.Value))]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("twice", nameof(DoublingNode.Result), out var value));
        Assert.Equal(8d, value);
    }

    [Fact]
    public async Task AValueTheViewerTypedIsUsedWhereNothingFeedsThePin()
    {
        UINodeDocument document = new([
            new UINode("sum", nameof(AddNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Left"] = 1d, ["Right"] = 2d })
        ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("sum", nameof(AddNode.Result), out var value));
        Assert.Equal(3d, value);
    }

    /// <summary>A node turned off hands nothing on: what it fed takes the value typed on it, as though unwired, and the rest runs.</summary>
    [Fact]
    public async Task ANodeTurnedOffIsNotRunAndWhatItFedTakesItsOwnValue()
    {
        UINodeDocument document = new(
            [
                new UINode("off", nameof(ConstantNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Value"] = 40d }, enabled: false),
                Constant("on", 2),
                new UINode("sum", nameof(AddNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Left"] = 1d })
            ],
            [
                new UINodeEdge("e1", "off", nameof(ConstantNode.Result), "sum", nameof(AddNode.Left)),
                new UINodeEdge("e2", "on", nameof(ConstantNode.Result), "sum", nameof(AddNode.Right))
            ]);
        List<string> reported = [];
        UINodeRunner runner = new(Catalog())
        {
            OnStatus = (node, _, _, _) =>
            {
                reported.Add(node);
                return ValueTask.CompletedTask;
            }
        };

        UINodeRunResult result = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.Success);
        Assert.False(result.TryGetOutput("off", nameof(ConstantNode.Result), out _));
        Assert.True(result.TryGetOutput("sum", nameof(AddNode.Result), out var value));
        Assert.Equal(3d, value);
        Assert.DoesNotContain("off", reported);
    }

    [Fact]
    public void AMaterializedNetworkLeavesANodeTurnedOffOutWithItsEdges()
    {
        UINodeDocument document = new(
            [new UINode("off", nameof(ConstantNode), enabled: false), Constant("on", 2), new UINode("sum", nameof(AddNode))],
            [
                new UINodeEdge("e1", "off", nameof(ConstantNode.Result), "sum", nameof(AddNode.Left)),
                new UINodeEdge("e2", "on", nameof(ConstantNode.Result), "sum", nameof(AddNode.Right))
            ]);

        UINodeNetwork network = Catalog().Materialize(document);

        Assert.Equal(["on", "sum"], network.Nodes.Select(static node => node.Id));
        Assert.Equal("on", Assert.Single(network.Connections).From.Id);
    }

    [Fact]
    public async Task ACycleFailsItsOwnNodesSkipsWhatTheyFeedAndLeavesTheRestToRun()
    {
        UINodeDocument document = new(
            [new UINode("one", nameof(DoublingNode)), new UINode("two", nameof(DoublingNode)), new UINode("after", nameof(DoublingNode)), Constant("c", 4), new UINode("apart", nameof(DoublingNode))],
            [
                new UINodeEdge("e1", "one", nameof(DoublingNode.Result), "two", nameof(DoublingNode.Value)),
                new UINodeEdge("e2", "two", nameof(DoublingNode.Result), "one", nameof(DoublingNode.Value)),
                new UINodeEdge("e3", "two", nameof(DoublingNode.Result), "after", nameof(DoublingNode.Value)),
                new UINodeEdge("e4", "c", nameof(ConstantNode.Result), "apart", nameof(DoublingNode.Value))
            ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Equal(["one", "two"], result.Failures.Select(failure => failure.NodeId).Order());
        Assert.Equal(UIGraphWords.RunCycle, result.Error?.Key);
        Assert.Equal<string>(["after"], result.Skipped);
        Assert.True(result.TryGetOutput("apart", nameof(DoublingNode.Result), out var apart));
        Assert.Equal(8.0, apart);
    }

    [Fact]
    public async Task AFailureNamesItsNodeAndKeepsWhatRanBeforeIt()
    {
        UINodeDocument document = new(
            [Constant("a", 1), new UINode("bad", nameof(FailingNode))],
            [new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "bad", nameof(FailingNode.Value))]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Equal("bad", result.FailedNodeId);
        Assert.Equal(UIPhrase.Text("no."), result.Error);
        Assert.True(result.TryGetOutput("a", nameof(ConstantNode.Result), out _));
    }

    [Fact]
    public async Task ADisplayPinReportsWhateverReachedIt()
    {
        List<string> shown = [];
        UINodeRunner runner = new(Catalog())
        {
            OnDisplay = (nodeId, pinName, value) =>
            {
                shown.Add($"{nodeId}:{pinName}:{value}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new(
            [Constant("a", 6), new UINode("show", nameof(ShowNode))],
            [new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "show", nameof(ShowNode.Shown))]);

        _ = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(["show:Shown:6"], shown);
    }

    [Fact]
    public async Task ANodeReachesWhateverTheRunnerWasGivenToHandRound()
    {
        UINodeRunner runner = new(Catalog(), new OneService("here"));
        UINodeDocument document = new([new UINode("s", nameof(ServiceNode))]);

        UINodeRunResult result = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("s", nameof(ServiceNode.Result), out var value));
        Assert.Equal("here", value);
    }

    private sealed class OneService(string value) : IServiceProvider
    {
        public object? GetService(Type serviceType)
            => serviceType == typeof(string) ? value : null;
    }

    [Fact]
    public async Task EveryNodeReportsItsStateAndANodeMayReportItsProgress()
    {
        List<string> reported = [];
        UINodeRunner runner = new(Catalog())
        {
            OnStatus = (nodeId, state, progress, message) =>
            {
                reported.Add($"{nodeId}:{state}:{progress?.ToString(CultureInfo.InvariantCulture) ?? "-"}:{message?.Key ?? "-"}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new([new UINode("sum", nameof(AddNode))]);

        _ = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        // Done carries no progress: the line a running node draws is the running's, and it goes when the node stops.
        Assert.Equal(["sum:Running:-:-", "sum:Running:0.5:adding", "sum:Done:-:-"], reported);
    }

    [Fact]
    public async Task ANodeMayReportItsProgressInAWord()
    {
        List<UIPhrase?> said = [];
        UINodeRunner runner = new(UINodeCatalog.FromTypes(typeof(WordReportingNode)))
        {
            OnStatus = (nodeId, state, progress, message) =>
            {
                if (progress is not null)
                    said.Add(message);

                return ValueTask.CompletedTask;
            }
        };

        _ = await runner.RunAsync(new UINodeDocument([new UINode("step", nameof(WordReportingNode))]), TestContext.Current.CancellationToken);

        Assert.Equal(UIPhrase.Of("app.step", ("index", 1)), Assert.Single(said));
    }

    [Fact]
    public async Task AFailureTakesItsOwnBranchAndLeavesTheRestOfTheSheetRunning()
    {
        UINodeDocument document = new(
            [Constant("a", 1), new UINode("bad", nameof(FailingNode)), new UINode("below", nameof(DoublingNode)), Constant("c", 4), new UINode("apart", nameof(DoublingNode))],
            [
                new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "bad", nameof(FailingNode.Value)),
                new UINodeEdge("e2", "bad", nameof(FailingNode.Result), "below", nameof(DoublingNode.Value)),
                new UINodeEdge("e3", "c", nameof(ConstantNode.Result), "apart", nameof(DoublingNode.Value))
            ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Equal(["bad"], result.Failures.Select(failure => failure.NodeId));
        Assert.Equal(["below"], result.Skipped);
        Assert.False(result.TryGetOutput("below", nameof(DoublingNode.Result), out _));

        // The chain that does not pass through the failure is answered in full.
        Assert.True(result.TryGetOutput("apart", nameof(DoublingNode.Result), out var apart));
        Assert.Equal(8d, apart);
    }

    [Fact]
    public async Task ASkippedNodeIsReportedAsSkippedRatherThanAsFailed()
    {
        List<string> reported = [];
        UINodeRunner runner = new(Catalog())
        {
            OnStatus = (nodeId, state, progress, message) =>
            {
                reported.Add($"{nodeId}:{state}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new(
            [new UINode("bad", nameof(FailingNode)), new UINode("below", nameof(DoublingNode))],
            [new UINodeEdge("e1", "bad", nameof(FailingNode.Result), "below", nameof(DoublingNode.Value))]);

        _ = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(["bad:Running", "bad:Error", "below:Skipped"], reported);
    }

    [Fact]
    public async Task ANodesOwnLinesAndItsFailureReachTheLogInTheOrderTheyHappened()
    {
        List<string> logged = [];
        UINodeRunner runner = new(Catalog())
        {
            OnLog = (nodeId, level, message) =>
            {
                logged.Add($"{nodeId}:{level}:{message}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new([new UINode("waits", nameof(WaitingWriterNode)), new UINode("falls", nameof(FallingWriterNode))]);

        _ = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        // What the falling node kept goes when it is through — ahead of the failure it ends in, which is the log's own line.
        Assert.Equal(["waits:Info:sent", "falls:Warning:kept", "falls:Error:fell."], logged);
    }

    [Fact]
    public async Task ARunReportsHowFarItHasComeBeforeTheFirstNodeAndAfterEveryOne()
    {
        List<string> reported = [];
        UINodeRunner runner = new(Catalog())
        {
            OnRunProgress = (completed, total) =>
            {
                reported.Add($"{completed}/{total}");
                return ValueTask.CompletedTask;
            }
        };

        UINodeDocument document = new(
            [new UINode("bad", nameof(FailingNode)), new UINode("below", nameof(DoublingNode)), Constant("apart", 1)],
            [new UINodeEdge("e1", "bad", nameof(FailingNode.Result), "below", nameof(DoublingNode.Value))]);

        _ = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        // A failed node and a skipped one are through as surely as one that ran: the run ends at all of them.
        Assert.Equal(["0/3", "1/3", "2/3", "3/3"], reported);
    }

    [Fact]
    public async Task APinThatTakesSeveralGathersEveryConnectionThatReachesIt()
    {
        UINodeDocument document = new(
            [Constant("a", 1), Constant("b", 2), Constant("c", 3), new UINode("all", nameof(GatherNode))],
            [
                new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "all", nameof(GatherNode.Values)),
                new UINodeEdge("e2", "b", nameof(ConstantNode.Result), "all", nameof(GatherNode.Values)),
                new UINodeEdge("e3", "c", nameof(ConstantNode.Result), "all", nameof(GatherNode.Values))
            ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("all", nameof(GatherNode.Order), out var order));
        Assert.Equal("1,2,3", order);
    }

    [Fact]
    public async Task APinThatTakesSeveralPutsTheValuesTypedOnTheNodeAfterItsConnections()
    {
        UINode all = new("all", nameof(GatherNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(GatherNode.Values)] = new List<object?> { 10, 20 } });

        UINodeDocument document = new(
            [Constant("a", 1), Constant("b", 2), all],
            [
                new UINodeEdge("e1", "a", nameof(ConstantNode.Result), "all", nameof(GatherNode.Values)),
                new UINodeEdge("e2", "b", nameof(ConstantNode.Result), "all", nameof(GatherNode.Values))
            ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("all", nameof(GatherNode.Order), out var order));
        Assert.Equal("1,2,10,20", order);
    }

    [Fact]
    public async Task ARequiredValueTheNodeWasNotGivenStopsItBeforeItRuns()
    {
        UINodeDocument document = new([new UINode("named", nameof(NamedNode))]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Equal("named", result.FailedNodeId);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunRequired, ("pin", "Name")), result.Error);
        Assert.False(result.TryGetOutput("named", nameof(NamedNode.Result), out _));
    }

    [Fact]
    public async Task ARequiredValueTheNodeWasGivenLetsItRun()
    {
        UINodeDocument document = new([
            new UINode("named", nameof(NamedNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Name"] = "here" })
        ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.Success);
        Assert.True(result.TryGetOutput("named", nameof(NamedNode.Result), out var value));
        Assert.Equal("here", value);
    }

    [Fact]
    public async Task AnEnabledUnresolvedNodeFailsWithMissingKindAndSkipsDownstreamWhileMaterializeAndDisabledLeaveItOut()
    {
        UINodeCatalog catalog = Catalog();

        // 1. Enabled unresolved node fails cleanly with RunMissingKind, skips downstream, and leaves unrelated branches running.
        UINodeDocument withMissing = new(
            [
                Constant("feed", 4),
                new UINode("missing", "plugin.missing", values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Secret"] = "kept" }),
                new UINode("after", nameof(DoublingNode)),
                Constant("beside", 8)
            ],
            [
                new UINodeEdge("e1", "feed", nameof(ConstantNode.Result), "missing", "In"),
                new UINodeEdge("e2", "missing", "Out", "after", nameof(DoublingNode.Value))
            ]);

        // Materialize itself keeps its contract of omitting unknown types.
        UINodeNetwork materialized = catalog.Materialize(withMissing);
        Assert.False(materialized.TryGetNode("missing", out _));

        List<string> skipped = [];
        UINodeRunner runner = new(catalog)
        {
            OnStatus = (id, state, _, _) =>
            {
                if (state == UINodeState.Skipped)
                    skipped.Add(id);

                return ValueTask.CompletedTask;
            }
        };

        UINodeRunResult failedRun = await runner.RunAsync(withMissing, TestContext.Current.CancellationToken);
        Assert.False(failedRun.Success);
        Assert.Equal("missing", failedRun.FailedNodeId);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunMissingKind, ("type", "plugin.missing")), failedRun.Error);
        Assert.Equal(["after"], skipped);
        Assert.True(failedRun.TryGetOutput("beside", nameof(ConstantNode.Result), out var beside));
        Assert.Equal(8d, beside);

        // 2. Behind an upstream failure, an unresolved node is skipped rather than adding a second failure.
        skipped.Clear();
        UINodeDocument behindFailure = new(
            [
                new UINode("broken", nameof(FailingNode)),
                new UINode("missing", "plugin.missing")
            ],
            [new UINodeEdge("e1", "broken", nameof(FailingNode.Result), "missing", "In")]);

        UINodeRunResult upstreamFailed = await runner.RunAsync(behindFailure, TestContext.Current.CancellationToken);
        Assert.Equal("broken", Assert.Single(upstreamFailed.Failures).NodeId);
        Assert.Equal(["missing"], skipped);

        // 3. Turned off (`Enabled = false`), an unresolved node is passed over like any disabled node.
        UINodeDocument disabledMissing = new([
            new UINode("missing", "plugin.missing", enabled: false),
            Constant("ok", 6)
        ]);
        UINodeRunResult passedOver = await runner.RunAsync(disabledMissing, TestContext.Current.CancellationToken);
        Assert.True(passedOver.Success);
    }
}
