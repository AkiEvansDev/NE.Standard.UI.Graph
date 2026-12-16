using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NE.Standard.UI.Abstractions.Effects;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Graph.Calculator;
using NE.Standard.UI.Primitives.Localization;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// What a run hands on rather than runs again, what a Stop leaves behind, and the edges of what a node's pins take: a required value
/// type, an edge into a pin the kind draws none for, a node's own cancellation.
/// </summary>
public sealed class NodeCacheAndStopTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, .. UINodeKinds.Files, .. CalculatorNodes.Kinds, typeof(CountedNode), typeof(AlwaysNode), typeof(HeldNode), typeof(OwnTimeoutNode), typeof(FlakyNode)]);

    private static int _counted;
    private static int _always;
    private static bool _fail;

    [GraphNode(Key = "test.counted")]
    internal sealed class CountedNode : IGraphNode
    {
        [GraphInput]
        public double Value { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
        {
            _ = Interlocked.Increment(ref _counted);
            Result = Value * 2;
        }
    }

    [GraphNode(Key = "test.always", AlwaysRuns = true)]
    internal sealed class AlwaysNode : IGraphNode
    {
        [GraphInput]
        public double Value { get; set; }

        public void Execute(UINodeRunContext context)
            => _ = Interlocked.Increment(ref _always);
    }

    // Waits until the run is stopped, so a test can stop a run with a node under way.
    [GraphNode(Key = "test.held", AlwaysRuns = true)]
    internal sealed class HeldNode : IGraphNodeAsync
    {
        [GraphInput]
        public string? Path { get; set; }

        public static TaskCompletionSource Reached { get; set; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken = default)
        {
            _ = Reached.TrySetResult();
            await Task.Delay(Timeout.Infinite, cancellationToken).ConfigureAwait(false);
        }
    }

    [GraphNode(Key = "test.own-timeout")]
    internal sealed class OwnTimeoutNode : IGraphNode
    {
        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => throw new OperationCanceledException("The node's own wait ran out.");
    }

    // Fails while the test says so: what it was handed may be something a kept run can no longer stand behind.
    [GraphNode(Key = "test.flaky", AlwaysRuns = true)]
    internal sealed class FlakyNode : IGraphNode
    {
        [GraphInput]
        public double Value { get; set; }

        public void Execute(UINodeRunContext context)
        {
            if (_fail)
                throw new InvalidOperationException("What reached the node is gone.");
        }
    }

    [Fact]
    public async Task ANodeRunOnTheInputsItLastRanOnIsHandedOnAndAChangedOneRuns()
    {
        UINodeRunCache cache = new();
        List<(string Node, UINodeState State)> states = [];
        UINodeRunner runner = new(Catalog)
        {
            Cache = cache,
            OnStatus = (node, state, _, _) =>
            {
                states.Add((node, state));
                return ValueTask.CompletedTask;
            }
        };
        UINodeDocument sheet = new(
            [new UINode("n", NumberNode.NodeKey, values: Values(("Value", 3d))), new UINode("c", "test.counted"), new UINode("a", "test.always")],
            [new UINodeEdge("e1", "n", nameof(NumberNode.Result), "c", nameof(CountedNode.Value)), new UINodeEdge("e2", "c", nameof(CountedNode.Result), "a", nameof(AlwaysNode.Value))]);

        _counted = 0;
        _always = 0;

        UINodeRunResult first = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);
        UINodeRunResult second = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Equal((1, 2), (_counted, _always));
        Assert.Contains(("c", UINodeState.Cached), states);
        Assert.True(second.TryGetOutput("c", nameof(CountedNode.Result), out var handedOn));
        Assert.Equal(6d, handedOn);

        _ = await runner.RunAsync(sheet.WithValue("n", "Value", 4d), TestContext.Current.CancellationToken);

        Assert.Equal(2, _counted);
        Assert.True(first.Success);
    }

    [Fact]
    public async Task AFailedNodeMakesTheNextRunWorkEverythingAboveItAfresh()
    {
        UINodeRunner runner = new(Catalog) { Cache = new UINodeRunCache() };
        UINodeDocument sheet = new(
            [new UINode("c", "test.counted", values: Values(("Value", 3d))), new UINode("f", "test.flaky")],
            [new UINodeEdge("e1", "c", nameof(CountedNode.Result), "f", nameof(FlakyNode.Value))]);

        _counted = 0;
        _fail = false;
        _ = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        _fail = true;
        UINodeRunResult failed = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Equal(1, _counted);
        Assert.Equal("f", Assert.Single(failed.Failures).NodeId);

        _fail = false;
        UINodeRunResult again = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Equal(2, _counted);
        Assert.True(again.Success);
    }

    [Fact]
    public async Task ANoteIsPassedOverByARun()
    {
        List<string> reported = [];
        List<int> totals = [];
        UINodeRunner runner = new(Catalog)
        {
            Cache = new UINodeRunCache(),
            OnStatus = (node, _, _, _) =>
            {
                reported.Add(node);
                return ValueTask.CompletedTask;
            },
            OnRunProgress = (_, total) =>
            {
                totals.Add(total);
                return ValueTask.CompletedTask;
            }
        };
        UINodeDocument sheet = new([new UINode("note", NoteNode.NodeKey, values: Values(("Text", "Read me."))), new UINode("n", NumberNode.NodeKey)]);

        UINodeRunResult result = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.DoesNotContain("note", reported);
        Assert.All(totals, total => Assert.Equal(1, total));
        Assert.False(result.Outputs.ContainsKey("note"));
        Assert.True(result.Success);
    }

    [Fact]
    public async Task AStoppedRunLeavesNoStateAndPutsItsNodeBack()
    {
        HeldNode.Reached = new(TaskCreationOptions.RunContinuationsAsynchronously);

        List<(string Node, UINodeState State)> states = [];
        List<string> logs = [];
        var kept = 0;
        using CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        UINodeRunner runner = new(Catalog)
        {
            OnStatus = (node, state, _, _) =>
            {
                states.Add((node, state));
                return ValueTask.CompletedTask;
            },
            OnLog = (_, _, message) =>
            {
                logs.Add(message.Key);
                return ValueTask.CompletedTask;
            },
            OnState = (_, _, _) =>
            {
                kept++;
                return ValueTask.CompletedTask;
            }
        };
        UINodeDocument sheet = new(
            [new UINode("count", CounterNode.NodeKey, values: Values(("From", 1d), ("To", 3d))), new UINode("held", "test.held")],
            [new UINodeEdge("e1", "count", nameof(CounterNode.Value), "held", nameof(HeldNode.Path))]);

        Task<UINodeRunResult> run = runner.RunAsync(sheet, stop.Token);

        await HeldNode.Reached.Task.WaitAsync(TestContext.Current.CancellationToken);
        await stop.CancelAsync();

        _ = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
        Assert.Equal(0, kept);
        Assert.Equal(("held", UINodeState.Idle), states[^1]);
        Assert.Contains(UIGraphWords.RunStopped, logs);
    }

    [Fact]
    public async Task ANodesOwnCancellationFailsItsBranchAlone()
    {
        UINodeDocument sheet = new([new UINode("late", "test.own-timeout"), new UINode("n", NumberNode.NodeKey)]);

        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Equal("late", Assert.Single(result.Failures).NodeId);
        Assert.True(result.TryGetOutput("n", nameof(NumberNode.Result), out _));
    }

    [Fact]
    public async Task ARequiredNumberWithNoWireAndNoFieldIsMissing()
    {
        UINodeDocument alone = new([new UINode("answer", ResultNode.NodeKey)]);
        UINodeDocument wired = new(
            [new UINode("n", NumberNode.NodeKey), new UINode("answer", ResultNode.NodeKey)],
            [new UINodeEdge("e1", "n", nameof(NumberNode.Result), "answer", nameof(ResultNode.Value))]);

        UINodeRunResult missing = await new UINodeRunner(Catalog).RunAsync(alone, TestContext.Current.CancellationToken);
        UINodeRunResult fed = await new UINodeRunner(Catalog).RunAsync(wired, TestContext.Current.CancellationToken);

        UIPhrase required = Assert.Single(missing.Failures).Error;

        Assert.Equal(UIGraphWords.RunRequired, required.Key);
        Assert.True(required.Arguments?["pin"] is string, "The input's title fills the word as a plain argument: catalogue text, never looked up.");
        Assert.True(fed.Success, fed.Error?.Key);
    }

    [Fact]
    public async Task AnEdgeIntoAStateTakesNothing()
    {
        UINodeDocument sheet = new(
            [new UINode("n", NumberNode.NodeKey, values: Values(("Value", 7d))), new UINode("count", CounterNode.NodeKey)],
            [new UINodeEdge("e1", "n", nameof(NumberNode.Result), "count", nameof(CounterNode.Next))]);

        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("count", nameof(CounterNode.Value), out var value));
        Assert.Equal(0d, value);
    }

    [Fact]
    public async Task ARunOfAllEndsWhenASequenceFailsThoughAnotherHasMore()
    {
        UINodeDocument sheet = new(
        [
            new UINode("files", FilesInFolderNode.NodeKey, values: Values(("Folder", Path.Combine(Path.GetTempPath(), "ne-no-such-folder-" + Guid.NewGuid().ToString("N"))))),
            new UINode("count", CounterNode.NodeKey, values: Values(("From", 1d), ("To", 3d), ("Wrap", true)))
        ]);

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(sheet, 50, TestContext.Current.CancellationToken);

        Assert.Equal(1, all.Runs);
        Assert.Equal("files", Assert.Single(all.Last.Failures).NodeId);
    }

    [Fact]
    public async Task ACounterWithADecimalStepReachesItsEnd()
    {
        UINodeDocument sheet = new([new UINode("count", CounterNode.NodeKey, values: Values(("From", 0d), ("To", 0.3), ("Step", 0.1)))]);
        List<object?> handed = [];
        UINodeRunner runner = new(Catalog);

        for (var run = 0; run < 4; run++)
        {
            UINodeRunResult result = await runner.RunAsync(sheet, TestContext.Current.CancellationToken);

            Assert.True(result.TryGetOutput("count", nameof(CounterNode.Value), out var value));
            handed.Add(value);
            sheet = result.ApplyState(sheet);

            Assert.Equal(run < 3, result.HasMore);
        }

        Assert.Equal(0.3, handed[^1]);
    }

    [Fact]
    public async Task ACounterWhoseStepLeadsAwayFromItsEndFails()
    {
        UINodeDocument sheet = new([new UINode("count", CounterNode.NodeKey, values: Values(("From", 5d), ("To", 1d), ("Wrap", true)))]);

        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.Contains("past its end", Assert.Single(result.Failures).Error.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task NeighbouringSeedsDrawNoPattern()
    {
        List<double> faces = [];

        for (var seed = 0; seed < 60; seed++)
        {
            UINodeDocument sheet = new([new UINode("dice", RandomNode.NodeKey, values: Values(("From", 1d), ("To", 6d), ("Whole", true), ("Mode", nameof(UIRandomMode.Fixed)), ("Seed", seed)))]);
            UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

            Assert.True(result.TryGetOutput("dice", nameof(RandomNode.Value), out var face));
            faces.Add((double)face!);
        }

        // A seeded System.Random rolls 5, 2, 5, 2, 5, 3, 6, 3 for seeds 0 to 7: every face turning up, and not by twos, is the fix.
        Assert.All(Enumerable.Range(1, 6), face => Assert.Contains(face, faces));
        Assert.Contains(Enumerable.Range(2, 58), at => faces[at] != faces[at - 2]);
        Assert.True(Enumerable.Range(2, 58).Count(at => faces[at] == faces[at - 2]) < 25);
    }

    [Fact]
    public async Task ADateLeftEmptyIsTheDayOfTheRun()
    {
        UINodeRunResult result = await new UINodeRunner(Catalog).RunAsync(new UINodeDocument([new UINode("d", DateNode.NodeKey)]), TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("d", nameof(DateNode.Result), out var day));
        Assert.Equal(DateOnly.FromDateTime(DateTime.Today), day);
    }

    [Fact]
    public async Task RunsStopAndOneAtATime()
    {
        HeldNode.Reached = new(TaskCreationOptions.RunContinuationsAsynchronously);

        UINodeDocument sheet = new([new UINode("held", "test.held")]);
        List<ClientEffect> sent = [];
        UINodeRuns runs = new("canvas", Catalog, () => sheet, next => sheet = next) { ShowRunPanel = true };

        Task Send(IReadOnlyList<ClientEffect> effects, CancellationToken cancellationToken)
        {
            lock (sent)
                sent.AddRange(effects);

            return Task.CompletedTask;
        }

        Task<UINodeRunOutcome?> first = runs.SavedAsync(Send, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);

        await HeldNode.Reached.Task.WaitAsync(TestContext.Current.CancellationToken);

        Assert.True(runs.IsRunning);
        Assert.Null(await runs.SavedAsync(Send, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken));

        runs.Stop();

        UINodeRunOutcome outcome = Assert.IsType<UINodeRunOutcome>(await first.ConfigureAwait(true));

        Assert.True(outcome.Stopped);
        Assert.False(runs.IsRunning);
        runs.Stop();
    }

    [Fact]
    public async Task ARunWritesTheStateItLeavesInTheRuntimesTurn()
    {
        UINodeDocument sheet = new([new UINode("count", CounterNode.NodeKey, values: Values(("From", 1d), ("To", 3d)))]);
        var inTurn = false;
        List<bool> writes = [];
        UINodeRuns runs = new("canvas", Catalog, () => sheet, next =>
        {
            writes.Add(inTurn);
            sheet = next;
        })
        {
            ShowRunPanel = true
        };

        Task Turn(Action write, CancellationToken cancellationToken)
        {
            inTurn = true;

            try
            {
                write();
            }
            finally
            {
                inTurn = false;
            }

            return Task.CompletedTask;
        }

        UINodeRunOutcome? outcome = await runs.SavedAsync(static (_, _) => Task.CompletedTask, Turn, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);

        Assert.True(outcome?.Last?.Success);
        Assert.True(Assert.Single(writes));
        Assert.Equal(2d, sheet.Nodes[0].Values[nameof(CounterNode.Next)]);
    }

    [Fact]
    public async Task CancellingCallerTokenStillSendsRunningFalseCleanupEffect()
    {
        HeldNode.Reached = new(TaskCreationOptions.RunContinuationsAsynchronously);

        UINodeDocument sheet = new([new UINode("held", "test.held")]);
        List<ClientEffect> sent = [];
        UINodeRuns runs = new("canvas", Catalog, () => sheet, next => sheet = next) { ShowRunPanel = true };
        using CancellationTokenSource callerCts = new();

        Task Send(IReadOnlyList<ClientEffect> effects, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();

            lock (sent)
                sent.AddRange(effects);

            return Task.CompletedTask;
        }

        Task<UINodeRunOutcome?> runningTask = runs.SavedAsync(Send, Invoke, null, UIGraphArguments.RunReason, callerCts.Token);

        await HeldNode.Reached.Task.WaitAsync(TestContext.Current.CancellationToken);
        await callerCts.CancelAsync();

        _ = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => runningTask);

        Assert.False(runs.IsRunning);
        SetRunningEffect last = Assert.IsType<SetRunningEffect>(sent[^1]);
        Assert.False(last.Running);
    }

    private static Task Invoke(Action write, CancellationToken cancellationToken)
    {
        write();
        return Task.CompletedTask;
    }

    private static Dictionary<string, object?> Values(params (string Name, object? Value)[] values)
    {
        Dictionary<string, object?> map = [with(StringComparer.Ordinal)];

        foreach ((var name, var value) in values)
            map[name] = value;

        return map;
    }
}
