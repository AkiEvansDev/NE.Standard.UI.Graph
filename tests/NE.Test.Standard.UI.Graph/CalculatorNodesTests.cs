using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Graph.Calculator;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The calculator's kinds, from an assembly of their own: a catalogue takes them beside a kind of the application's, and a sheet of
/// them runs.
/// </summary>
public sealed class CalculatorNodesTests
{
    [GraphNode(Category = "Mine")]
    internal sealed class OwnNode : IGraphNode
    {
        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = 1;
    }

    [Fact]
    public void CatalogueTakesThePackagesKindsBesideTheApplicationsOwn()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes([.. CalculatorNodes.Kinds, typeof(OwnNode)]);

        // The package's kinds, the application's own, and the reroute every catalogue carries.
        Assert.Equal(CalculatorNodes.Kinds.Count + 2, catalog.Types.Count);
        Assert.True(catalog.TryGetType(ResultNode.NodeKey, out UINodeType result));
        Assert.Equal("Calculator/Output", result.Category);
        Assert.True(catalog.TryGetType(nameof(OwnNode), out _));
    }

    [Theory]
    [InlineData(2.5, 0, 3)]
    [InlineData(-2.5, 0, -3)]
    [InlineData(0.125, 2, 0.13)]
    public async Task RoundTakesAHalfAwayFromZero(double value, int digits, double expected)
    {
        UINodeDocument sheet = new(
            [
                Number("a", value),
                new UINode("round", RoundNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(RoundNode.Digits)] = digits })
            ],
            [new UINodeEdge("e1", "a", nameof(NumberNode.Result), "round", nameof(RoundNode.Value))]);

        UINodeRunResult result = await new UINodeRunner(UINodeCatalog.FromTypes([.. UINodeKinds.Common, .. CalculatorNodes.Kinds])).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("round", nameof(RoundNode.Result), out var rounded));
        Assert.Equal(expected, rounded);
    }

    [Fact]
    public async Task SheetOfCalculatorKindsRuns()
    {
        UINodeDocument sheet = new(
            [
                Number("a", 12),
                Number("b", 7),
                new UINode("times", OperationNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(OperationNode.Operation)] = "Multiply" }),
                new UINode("most", ClampNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ClampNode.Least)] = 0, [nameof(ClampNode.Most)] = 50 }),
                new UINode("answer", ResultNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ResultNode.Label)] = "Area" })
            ],
            [
                new UINodeEdge("e1", "a", nameof(NumberNode.Result), "times", nameof(OperationNode.Left)),
                new UINodeEdge("e2", "b", nameof(NumberNode.Result), "times", nameof(OperationNode.Right)),
                new UINodeEdge("e3", "times", nameof(OperationNode.Result), "most", nameof(ClampNode.Value)),
                new UINodeEdge("e4", "most", nameof(ClampNode.Result), "answer", nameof(ResultNode.Value))
            ]);

        UINodeRunResult result = await new UINodeRunner(UINodeCatalog.FromTypes([.. UINodeKinds.Common, .. CalculatorNodes.Kinds])).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(result.Success);
        Assert.True(result.TryGetOutput("answer", nameof(ResultNode.Text), out var text));
        Assert.Equal("Area: 50", text);
    }

    [Fact]
    public void EveryCatalogueCarriesTheReroute()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(OwnNode));

        Assert.True(catalog.TryGetType(RerouteNode.NodeKey, out UINodeType reroute));
        Assert.True(reroute.Compact);
    }

    [Fact]
    public async Task ARerouteHandsOnWhatReachesItAndToTextWritesItInItsFormat()
    {
        UINodeDocument sheet = new(
            [
                Number("a", 1234.5),
                new UINode("through", RerouteNode.NodeKey),
                new UINode("text", ToTextNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ToTextNode.Format)] = "N2" })
            ],
            [
                new UINodeEdge("e1", "a", nameof(NumberNode.Result), "through", nameof(RerouteNode.Value)),
                new UINodeEdge("e2", "through", nameof(RerouteNode.Result), "text", nameof(ToTextNode.Value))
            ]);

        UINodeRunResult result = await new UINodeRunner(UINodeCatalog.FromTypes([.. UINodeKinds.Common])).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("text", nameof(ToTextNode.Text), out var text));
        Assert.Equal("1,234.50", text);
    }

    [Fact]
    public async Task ToTextWithMalformedFormatFailsTheNodeRatherThanThrowingRawFormatException()
    {
        UINodeDocument sheet = new(
            [
                new UINode("date", nameof(DateNode), values: new Dictionary<string, object?>(StringComparer.Ordinal)),
                new UINode("text", ToTextNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(ToTextNode.Format)] = "%" })
            ],
            [
                new UINodeEdge("e1", "date", nameof(DateNode.Result), "text", nameof(ToTextNode.Value))
            ]);

        UINodeRunResult result = await new UINodeRunner(UINodeCatalog.FromTypes([.. UINodeKinds.Common, typeof(DateNode)])).RunAsync(sheet, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Equal("text", result.FailedNodeId);
    }

    [GraphNode]
    internal sealed class DateNode : IGraphNode
    {
        [GraphOutput]
        public DateTime Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = new DateTime(2026, 10, 30, 0, 0, 0, DateTimeKind.Utc);
    }

    private static UINode Number(string id, double value)
        => new(id, NumberNode.NodeKey, values: new Dictionary<string, object?>(StringComparer.Ordinal) { [nameof(NumberNode.Value)] = value });
}
