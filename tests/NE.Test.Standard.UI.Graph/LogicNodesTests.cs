using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The common logic kinds: one of two values picked by a yes or no, yeses and noes weighed and turned, and two values of any type
/// compared — run as a sheet, so what the pins carry is what a viewer would wire.
/// </summary>
public sealed class LogicNodesTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, typeof(GivenNode)]);

    [Fact]
    public void TheLogicKindsStandInTheirOwnCategory()
    {
        Assert.True(Catalog.TryGetType(ChooseNode.NodeKey, out UINodeType choose));
        Assert.Equal(UINodeKinds.LogicCategory, choose.Category);

        UINodePin result = Assert.Single(choose.Outputs, pin => pin.Name == nameof(ChooseNode.Result));

        Assert.Equal(nameof(ChooseNode.Yes), result.TypeOf);

        Assert.True(Catalog.TryGetType(AndNode.NodeKey, out UINodeType and));

        UINodePin values = Assert.Single(and.Inputs, pin => pin.Name == nameof(AndNode.Values));

        Assert.True(values.Multiple);
        Assert.Equal(UINodePinTypes.Boolean, values.Type);
    }

    [Fact]
    public async Task ChooseHandsOnYesWhenOnAndNoWhenOff()
    {
        foreach ((var when, var expected) in new[] { (true, "steel"), (false, "iron") })
        {
            UINodeDocument sheet = new(
                [
                    Node("yes", TextNode.NodeKey, (nameof(TextNode.Value), "steel")),
                    Node("no", TextNode.NodeKey, (nameof(TextNode.Value), "iron")),
                    Node("choose", ChooseNode.NodeKey, (nameof(ChooseNode.When), when))
                ],
                [
                    new UINodeEdge("e1", "yes", nameof(TextNode.Result), "choose", nameof(ChooseNode.Yes)),
                    new UINodeEdge("e2", "no", nameof(TextNode.Result), "choose", nameof(ChooseNode.No))
                ]);

            UINodeRunResult result = await RunAsync(sheet);

            Assert.True(result.Success, result.Error?.Key);
            Assert.True(result.TryGetOutput("choose", nameof(ChooseNode.Result), out var chosen));
            Assert.Equal(expected, chosen);
        }
    }

    [Fact]
    public async Task AndOrAndNotWeighEveryYesOrNoWiredIn()
    {
        UINodeDocument sheet = new(
            [
                Node("on", YesNoNode.NodeKey, (nameof(YesNoNode.Value), true)),
                Node("off", YesNoNode.NodeKey, (nameof(YesNoNode.Value), false)),
                Node("and", AndNode.NodeKey),
                Node("or", OrNode.NodeKey),
                Node("not", NotNode.NodeKey)
            ],
            [
                new UINodeEdge("e1", "on", nameof(YesNoNode.Result), "and", nameof(AndNode.Values)),
                new UINodeEdge("e2", "off", nameof(YesNoNode.Result), "and", nameof(AndNode.Values)),
                new UINodeEdge("e3", "on", nameof(YesNoNode.Result), "or", nameof(OrNode.Values)),
                new UINodeEdge("e4", "off", nameof(YesNoNode.Result), "or", nameof(OrNode.Values)),
                new UINodeEdge("e5", "off", nameof(YesNoNode.Result), "not", nameof(NotNode.Value))
            ]);

        UINodeRunResult result = await RunAsync(sheet);

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(false, Output(result, "and", nameof(AndNode.Result)));
        Assert.Equal(true, Output(result, "or", nameof(OrNode.Result)));
        Assert.Equal(true, Output(result, "not", nameof(NotNode.Result)));
    }

    [Fact]
    public async Task AndOfNothingIsYesAndOrOfNothingIsNo()
    {
        UINodeRunResult result = await RunAsync(new UINodeDocument([Node("and", AndNode.NodeKey), Node("or", OrNode.NodeKey)], []));

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(true, Output(result, "and", nameof(AndNode.Result)));
        Assert.Equal(false, Output(result, "or", nameof(OrNode.Result)));
    }

    [Fact]
    public async Task EqualsHoldsAWholeNumberAndTheSameDecimalTheSame()
    {
        // Length hands out an int, Number a double: 2 and 2.0.
        UINodeDocument sheet = new(
            [
                Node("length", TextLengthNode.NodeKey, (nameof(TextLengthNode.Text), "ab")),
                Node("two", NumberNode.NodeKey, (nameof(NumberNode.Value), 2.0)),
                Node("three", NumberNode.NodeKey, (nameof(NumberNode.Value), 3.0)),
                Node("same", EqualsNode.NodeKey),
                Node("apart", EqualsNode.NodeKey)
            ],
            [
                new UINodeEdge("e1", "length", nameof(TextLengthNode.Length), "same", nameof(EqualsNode.Left)),
                new UINodeEdge("e2", "two", nameof(NumberNode.Result), "same", nameof(EqualsNode.Right)),
                new UINodeEdge("e3", "length", nameof(TextLengthNode.Length), "apart", nameof(EqualsNode.Left)),
                new UINodeEdge("e4", "three", nameof(NumberNode.Result), "apart", nameof(EqualsNode.Right))
            ]);

        UINodeRunResult result = await RunAsync(sheet);

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(true, Output(result, "same", nameof(EqualsNode.Result)));
        Assert.Equal(false, Output(result, "apart", nameof(EqualsNode.Result)));
    }

    [Theory]
    [InlineData("Steel", "steel", false, false)]
    [InlineData("Steel", "steel", true, true)]
    [InlineData("Steel", "Steel", false, true)]
    public async Task EqualsComparesTextsIgnoringCaseOnlyWhenAsked(string left, string right, bool ignoreCase, bool expected)
    {
        UINodeRunResult result = await RunEqualsAsync(left, right, ignoreCase);

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(expected, Output(result, "equals", nameof(EqualsNode.Result)));
    }

    [Fact]
    public async Task EqualsHoldsANumberAndATextThatReadsAsItApart()
        => Assert.Equal(false, Output(await RunEqualsAsync(2.0, "2", false), "equals", nameof(EqualsNode.Result)));

    [Fact]
    public async Task EqualsComparesDatesAsDatesADayAtItsMidnight()
    {
        DateOnly day = new(2026, 9, 26);

        Assert.Equal(true, Output(await RunEqualsAsync(day, new DateTime(2026, 9, 26, 0, 0, 0, DateTimeKind.Unspecified), false), "equals", nameof(EqualsNode.Result)));
        Assert.Equal(false, Output(await RunEqualsAsync(day, new DateTime(2026, 9, 26, 12, 0, 0, DateTimeKind.Unspecified), false), "equals", nameof(EqualsNode.Result)));
    }

    [Fact]
    public async Task EqualsComparesListsItemByItem()
    {
        object?[] whole = [1, "a", null];
        object?[] decimals = [1.0, "a", null];
        object?[] longer = [1, "a", "b"];
        string[] upper = ["A", "B"];
        object?[] lower = ["a", "b"];

        Assert.Equal(true, Output(await RunEqualsAsync(whole, decimals, false), "equals", nameof(EqualsNode.Result)));
        Assert.Equal(false, Output(await RunEqualsAsync(whole, longer, false), "equals", nameof(EqualsNode.Result)));
        Assert.Equal(false, Output(await RunEqualsAsync(upper, lower, false), "equals", nameof(EqualsNode.Result)));
        Assert.Equal(true, Output(await RunEqualsAsync(upper, lower, true), "equals", nameof(EqualsNode.Result)));
    }

    [Fact]
    public async Task EqualsHoldsNothingAndNothingTheSameButNothingAndAValueApart()
    {
        Assert.Equal(true, Output(await RunEqualsAsync(null, null, false), "equals", nameof(EqualsNode.Result)));
        Assert.Equal(false, Output(await RunEqualsAsync(null, 0.0, false), "equals", nameof(EqualsNode.Result)));
    }

    private static Task<UINodeRunResult> RunEqualsAsync(object? left, object? right, bool ignoreCase)
        => RunAsync(
            new UINodeDocument(
                [
                    Node("left", nameof(GivenNode), (nameof(GivenNode.Value), left)),
                    Node("right", nameof(GivenNode), (nameof(GivenNode.Value), right)),
                    Node("equals", EqualsNode.NodeKey, (nameof(EqualsNode.IgnoreCase), ignoreCase))
                ],
                [
                    new UINodeEdge("e1", "left", nameof(GivenNode.Result), "equals", nameof(EqualsNode.Left)),
                    new UINodeEdge("e2", "right", nameof(GivenNode.Result), "equals", nameof(EqualsNode.Right))
                ]
            )
        );

    private static Task<UINodeRunResult> RunAsync(UINodeDocument sheet)
        => new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);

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
