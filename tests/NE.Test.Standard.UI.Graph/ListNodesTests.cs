using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The common list kinds: an item taken by its place, a list counted, walked one item a run, sorted, turned and thinned out — over
/// the universal array, so a text's parts from Split wire straight in.
/// </summary>
public sealed class ListNodesTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, typeof(GivenNode)]);

    [Fact]
    public void AListPinIsTheUniversalArraySoAnyArrayWiresIn()
    {
        Assert.True(Catalog.TryGetType(SplitNode.NodeKey, out UINodeType split));
        Assert.True(Catalog.TryGetType(SortNode.NodeKey, out UINodeType sort));

        UINodePin parts = Assert.Single(split.Outputs, pin => pin.Name == nameof(SplitNode.Parts));
        UINodePin list = Assert.Single(sort.Inputs, pin => pin.Name == nameof(SortNode.List));
        UINodePin result = Assert.Single(sort.Outputs, pin => pin.Name == nameof(SortNode.Result));

        Assert.Equal(UINodeKinds.ListsCategory, sort.Category);
        Assert.Equal(UINodePinTypes.Array, list.Type);
        Assert.True(UINodePinTypes.CanConnect(parts.Type, list.Type));
        Assert.True(UINodePinTypes.CanConnect(result.Type, UINodePinTypes.ArrayPrefix + UINodePinTypes.Number));
        Assert.Equal(nameof(SortNode.List), result.TypeOf);
    }

    [Theory]
    [InlineData(0, true, "a")]
    [InlineData(1, true, "b")]
    [InlineData(-1, true, "c")]
    [InlineData(-3, true, "a")]
    [InlineData(3, false, null)]
    [InlineData(-4, false, null)]
    [InlineData(int.MinValue, false, null)]
    public async Task ItemAtCountsFromEitherEndAndFindsNothingPastThem(int index, bool found, string? item)
    {
        UINodeRunResult result = await RunFromSplitAsync("a,b,c", Node("list", ItemAtNode.NodeKey, (nameof(ItemAtNode.Index), index)), nameof(ItemAtNode.List));

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(found, Output(result, "list", nameof(ItemAtNode.Found)));
        Assert.Equal(item, Output(result, "list", nameof(ItemAtNode.Item)));
    }

    [Fact]
    public async Task AnEmptyListHasNoItemAndCountsNothing()
    {
        UINodeRunResult result = await RunAsync(
            Node("at", ItemAtNode.NodeKey, (nameof(ItemAtNode.List), Array.Empty<object>()), (nameof(ItemAtNode.Index), -1)),
            Node("count", ListCountNode.NodeKey, (nameof(ListCountNode.List), Array.Empty<object>()))
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(false, Output(result, "at", nameof(ItemAtNode.Found)));
        Assert.Equal(0, Output(result, "count", nameof(ListCountNode.Count)));
    }

    [Fact]
    public async Task CountSaysHowManyItemsAListHolds()
    {
        UINodeRunResult result = await RunFromSplitAsync("a,b,c", Node("list", ListCountNode.NodeKey), nameof(ListCountNode.List));

        Assert.Equal(3, Output(result, "list", nameof(ListCountNode.Count)));
    }

    [Fact]
    public async Task ARunOfAllHandsOutEveryItemOnceThenEnds()
    {
        List<object?> shown = [];
        UINodeRunner runner = new(Catalog)
        {
            OnDisplay = (_, _, value) =>
            {
                shown.Add(value);
                return ValueTask.CompletedTask;
            }
        };

        UINodeRunAllResult all = await runner.RunAllAsync(ForEachSheet("a,b,c"), 100, TestContext.Current.CancellationToken);

        Assert.Equal(3, all.Runs);
        Assert.Equal(["a", "b", "c"], shown);
        Assert.True(all.Last.Success, all.Last.Error?.Key);
        Assert.False(all.Last.HasMore);
        Assert.Equal(2, Output(all.Last, "each", nameof(ForEachNode.Index)));
        Assert.Equal(true, Output(all.Last, "each", nameof(ForEachNode.Wrapped)));
        Assert.Equal(3, all.Last.State["each"][nameof(ForEachNode.Taken)]);

        // Past its last item, a list that does not start over stops the next run until it is reset.
        UINodeRunResult after = await runner.RunAsync(all.Document, TestContext.Current.CancellationToken);

        Assert.Contains("reset", Assert.Single(after.Failures).Error.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AListThatStartsOverGoesBackToTheFirstItem()
    {
        UINodeDocument sheet = ForEachSheet("a,b", (nameof(ForEachNode.Wrap), true));
        List<(object? Item, object? Wrapped)> runs = [];

        for (var i = 0; i < 3; i++)
        {
            UINodeRunResult run = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

            Assert.True(run.HasMore);
            runs.Add((Output(run, "each", nameof(ForEachNode.Item)), Output(run, "each", nameof(ForEachNode.Wrapped))));
            sheet = run.ApplyState(sheet);
        }

        Assert.Equal([("a", false), ("b", true), ("a", false)], runs);
    }

    [Fact]
    public async Task AnEmptyListFailsForEachAndEndsARunOfAll()
    {
        UINodeDocument sheet = new([Node("each", ForEachNode.NodeKey, (nameof(ForEachNode.List), Array.Empty<object>()))]);

        UINodeRunAllResult all = await new UINodeRunner(Catalog).RunAllAsync(sheet, 100, TestContext.Current.CancellationToken);

        Assert.Equal(1, all.Runs);
        Assert.Contains("empty", all.Last.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ACounterWrappingIntoForEachsAdvanceIsALoopInsideALoop()
    {
        UINodeDocument sheet = new(
            [
                Node("split", SplitNode.NodeKey, (nameof(SplitNode.Text), "a,b")),
                Node("each", ForEachNode.NodeKey),
                Node("count", CounterNode.NodeKey, (nameof(CounterNode.From), 1d), (nameof(CounterNode.To), 2d), (nameof(CounterNode.Wrap), true))
            ],
            [
                new UINodeEdge("e1", "split", nameof(SplitNode.Parts), "each", nameof(ForEachNode.List)),
                new UINodeEdge("e2", "count", nameof(CounterNode.Wrapped), "each", nameof(ForEachNode.Advance))
            ]);
        List<(object? Count, object? Item)> pairs = [];
        UINodeRunResult? run = null;

        while (run is null || run.HasMore)
        {
            run = await new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
            pairs.Add((Output(run, "count", nameof(CounterNode.Value)), Output(run, "each", nameof(ForEachNode.Item))));
            sheet = run.ApplyState(sheet);
        }

        Assert.Equal([(1d, "a"), (2d, "a"), (1d, "b"), (2d, "b")], pairs);
    }

    [Fact]
    public async Task SortPutsNumbersInOrderWholeOrNot()
    {
        object?[] numbers = [3, 1.5, 10, 2L];

        UINodeRunResult result = await RunFromListAsync(
            numbers,
            (Node("up", SortNode.NodeKey), nameof(SortNode.List)),
            (Node("down", SortNode.NodeKey, (nameof(SortNode.Descending), true)), nameof(SortNode.List))
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal<object?>([1.5, 2L, 3, 10], List(result, "up", nameof(SortNode.Result)));
        Assert.Equal<object?>([10, 3, 2L, 1.5], List(result, "down", nameof(SortNode.Result)));
    }

    [Fact]
    public async Task SortComparesTextsByTheirCharactersAndIgnoresCaseWhenAsked()
    {
        object?[] texts = ["b", "B", "a"];

        UINodeRunResult result = await RunFromListAsync(
            texts,
            (Node("exact", SortNode.NodeKey), nameof(SortNode.List)),
            (Node("any", SortNode.NodeKey, (nameof(SortNode.IgnoreCase), true)), nameof(SortNode.List))
        );

        Assert.Equal(["B", "a", "b"], List(result, "exact", nameof(SortNode.Result)));
        // "b" and "B" come out the same, and keep the order they had.
        Assert.Equal(["a", "b", "B"], List(result, "any", nameof(SortNode.Result)));
    }

    [Fact]
    public async Task SortStandsEachKindOfValueApart()
    {
        object?[] mixed = ["x", new DateOnly(2026, 1, 1), 2, true, null];

        UINodeRunResult result = await RunFromListAsync(mixed, (Node("sort", SortNode.NodeKey), nameof(SortNode.List)));

        Assert.Equal<object?>([null, true, 2, new DateOnly(2026, 1, 1), "x"], List(result, "sort", nameof(SortNode.Result)));
    }

    [Fact]
    public async Task SortTakesATextsPartsOverTheWire()
    {
        UINodeRunResult result = await RunFromSplitAsync("c,a,b", Node("list", SortNode.NodeKey), nameof(SortNode.List));

        Assert.Equal(["a", "b", "c"], List(result, "list", nameof(SortNode.Result)));
    }

    [Fact]
    public async Task ReverseTurnsAListTheOtherWayRound()
    {
        UINodeRunResult result = await RunFromSplitAsync("a,b,c", Node("list", ReverseNode.NodeKey), nameof(ReverseNode.List));

        Assert.Equal(["c", "b", "a"], List(result, "list", nameof(ReverseNode.Result)));
    }

    [Fact]
    public async Task DistinctLeavesOutRepeatsByTheRuleEqualsHolds()
    {
        object?[] items = [1, 1.0, "a", "A", 2, "a"];

        UINodeRunResult result = await RunFromListAsync(
            items,
            (Node("exact", DistinctNode.NodeKey), nameof(DistinctNode.List)),
            (Node("any", DistinctNode.NodeKey, (nameof(DistinctNode.IgnoreCase), true)), nameof(DistinctNode.List))
        );

        Assert.Equal<object?>([1, "a", "A", 2], List(result, "exact", nameof(DistinctNode.Result)));
        Assert.Equal<object?>([1, "a", 2], List(result, "any", nameof(DistinctNode.Result)));
    }

    // A For each over a text's parts, its item shown on a display — what a run of all hands out, run by run.
    private static UINodeDocument ForEachSheet(string text, params (string Name, object? Value)[] values)
        => new(
            [
                Node("split", SplitNode.NodeKey, (nameof(SplitNode.Text), text)),
                Node("each", ForEachNode.NodeKey, values),
                Node("show", DisplayNode.NodeKey)
            ],
            [
                new UINodeEdge("e1", "split", nameof(SplitNode.Parts), "each", nameof(ForEachNode.List)),
                new UINodeEdge("e2", "each", nameof(ForEachNode.Item), "show", nameof(DisplayNode.Value))
            ]);

    // A text cut by Split, its parts wired into the list pin of the node given, whose id is "list".
    private static Task<UINodeRunResult> RunFromSplitAsync(string text, UINode node, string listPin)
    {
        UINodeDocument sheet = new(
            [Node("split", SplitNode.NodeKey, (nameof(SplitNode.Text), text)), node],
            [new UINodeEdge("e1", "split", nameof(SplitNode.Parts), "list", listPin)]);

        return new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
    }

    private static Task<UINodeRunResult> RunFromListAsync(object?[] items, params (UINode Node, string ListPin)[] consumers)
    {
        List<UINode> nodes = [Node("source", nameof(GivenNode), (nameof(GivenNode.Value), items))];
        List<UINodeEdge> edges = [];

        for (var i = 0; i < consumers.Length; i++)
        {
            nodes.Add(consumers[i].Node);
            edges.Add(new UINodeEdge($"e{i + 1}", "source", nameof(GivenNode.Result), consumers[i].Node.Id, consumers[i].ListPin));
        }

        return new UINodeRunner(Catalog).RunAsync(new UINodeDocument([.. nodes], [.. edges]), TestContext.Current.CancellationToken);
    }

    private static Task<UINodeRunResult> RunAsync(params UINode[] nodes)
        => new UINodeRunner(Catalog).RunAsync(new UINodeDocument(nodes, []), TestContext.Current.CancellationToken);

    private static object?[] List(UINodeRunResult result, string nodeId, string pinName)
        => Assert.IsType<object?[]>(Output(result, nodeId, pinName));

    private static object? Output(UINodeRunResult result, string nodeId, string pinName)
    {
        Assert.True(result.TryGetOutput(nodeId, pinName, out var value), $"{nodeId}.{pinName} has no output: {result.Error?.Key}");

        return value;
    }

    private static UINode Node(string id, string kind, params (string Name, object? Value)[] values)
    {
        Dictionary<string, object?> map = [with(StringComparer.Ordinal)];

        foreach ((var name, var value) in values)
            map[name] = value;

        return new UINode(id, kind, values: map);
    }

    [GraphNode]
    private sealed class GivenNode : IGraphNode
    {
        [GraphInput(NoPin = true)]
        public object? Value { get; set; }

        [GraphOutput]
        public object? Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Value;
    }
}
