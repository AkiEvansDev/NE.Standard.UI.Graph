using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The common text kinds: values of any type joined or put into a template, a text cut into parts, changed, measured, searched,
/// recased, trimmed, sliced, read as a number and matched — run as a sheet, so what the pins carry is what a viewer would wire.
/// </summary>
public sealed class TextNodesTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common]);

    [Fact]
    public void TheTextKindsStandInTheirOwnCategory()
    {
        Assert.True(Catalog.TryGetType(JoinNode.NodeKey, out UINodeType join));
        Assert.Equal(UINodeKinds.TextCategory, join.Category);

        UINodePin values = Assert.Single(join.Inputs, pin => pin.Name == nameof(JoinNode.Values));

        Assert.True(values.Multiple);
        Assert.Equal(UINodePinTypes.Any, values.Type);
    }

    [Fact]
    public async Task JoinGathersEveryValueWiredInBySeparator()
    {
        UINodeRunResult result = await RunJoinAsync(template: string.Empty);

        Assert.True(result.Success, result.Error?.Key);
        Assert.True(result.TryGetOutput("join", nameof(JoinNode.Text), out var text));
        Assert.Equal("12.5 | kg", text);
    }

    [Fact]
    public async Task JoinPutsTheValuesIntoTheTemplatesPlaces()
    {
        UINodeRunResult result = await RunJoinAsync(template: "{1}: {0}");

        Assert.True(result.TryGetOutput("join", nameof(JoinNode.Text), out var text));
        Assert.Equal("kg: 12.5", text);
    }

    [Fact]
    public async Task ATemplateAskingPastTheValuesFailsTheNodeInPlainWords()
    {
        UINodeRunResult result = await RunJoinAsync(template: "{0} {1} {2}");

        Assert.False(result.Success);
        Assert.Equal("join", result.FailedNodeId);
        Assert.Contains("not wired in", result.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SplitCutsAtTheSeparatorAndTrimsTheParts()
    {
        UINodeRunResult result = await RunAsync(Node("split", SplitNode.NodeKey, (nameof(SplitNode.Text), " a , b,c ")));

        Assert.True(result.TryGetOutput("split", nameof(SplitNode.Parts), out var parts));
        Assert.Equal(["a", "b", "c"], Assert.IsType<string[]>(parts));
        Assert.True(result.TryGetOutput("split", nameof(SplitNode.Count), out var count));
        Assert.Equal(3, count);
    }

    [Fact]
    public async Task ReplaceChangesEveryOccurrenceAndIgnoresCaseWhenAsked()
    {
        UINodeRunResult result = await RunAsync(
            Node("exact", ReplaceNode.NodeKey, (nameof(ReplaceNode.Text), "Ore and ore"), (nameof(ReplaceNode.Find), "ore"), (nameof(ReplaceNode.With), "dust")),
            Node("any", ReplaceNode.NodeKey, (nameof(ReplaceNode.Text), "Ore and ore"), (nameof(ReplaceNode.Find), "ore"), (nameof(ReplaceNode.With), "dust"), (nameof(ReplaceNode.IgnoreCase), true)),
            Node("none", ReplaceNode.NodeKey, (nameof(ReplaceNode.Text), "Ore"), (nameof(ReplaceNode.With), "dust"))
        );

        Assert.True(result.TryGetOutput("exact", nameof(ReplaceNode.Result), out var exact));
        Assert.Equal("Ore and dust", exact);
        Assert.True(result.TryGetOutput("any", nameof(ReplaceNode.Result), out var any));
        Assert.Equal("dust and dust", any);
        Assert.True(result.TryGetOutput("none", nameof(ReplaceNode.Result), out var none));
        Assert.Equal("Ore", none);
    }

    [Fact]
    public async Task LengthContainsAndChangeCaseReadTheText()
    {
        UINodeRunResult result = await RunAsync(
            Node("length", TextLengthNode.NodeKey, (nameof(TextLengthNode.Text), "Steel")),
            Node("ends", ContainsNode.NodeKey, (nameof(ContainsNode.Text), "Steel Part"), (nameof(ContainsNode.Part), "PART"), (nameof(ContainsNode.Where), nameof(UITextMatch.AtEnd)), (nameof(ContainsNode.IgnoreCase), true)),
            Node("starts", ContainsNode.NodeKey, (nameof(ContainsNode.Text), "Steel Part"), (nameof(ContainsNode.Part), "Part"), (nameof(ContainsNode.Where), nameof(UITextMatch.AtStart))),
            Node("title", ChangeCaseNode.NodeKey, (nameof(ChangeCaseNode.Text), "  dense FERRIUM powder "), (nameof(ChangeCaseNode.Case), nameof(UITextCase.Title)), (nameof(ChangeCaseNode.Trim), true))
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.True(result.TryGetOutput("length", nameof(TextLengthNode.Length), out var length));
        Assert.Equal(5, length);
        Assert.True(result.TryGetOutput("ends", nameof(ContainsNode.Result), out var ends));
        Assert.Equal(true, ends);
        Assert.True(result.TryGetOutput("starts", nameof(ContainsNode.Result), out var starts));
        Assert.Equal(false, starts);
        Assert.True(result.TryGetOutput("title", nameof(ChangeCaseNode.Result), out var title));
        Assert.Equal("Dense Ferrium Powder", title);
    }

    [Fact]
    public async Task TrimTakesTheSpacesOffTheEndsAsked()
    {
        UINodeRunResult result = await RunAsync(
            Node("both", TrimNode.NodeKey, (nameof(TrimNode.Text), "  a b  ")),
            Node("start", TrimNode.NodeKey, (nameof(TrimNode.Text), "  a b  "), (nameof(TrimNode.From), nameof(UITextEnds.Start))),
            Node("end", TrimNode.NodeKey, (nameof(TrimNode.Text), "  a b  "), (nameof(TrimNode.From), nameof(UITextEnds.End)))
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal("a b", Output(result, "both", nameof(TrimNode.Result)));
        Assert.Equal("a b  ", Output(result, "start", nameof(TrimNode.Result)));
        Assert.Equal("  a b", Output(result, "end", nameof(TrimNode.Result)));
    }

    [Theory]
    [InlineData(1, 3, "bcd")]
    [InlineData(2, null, "cdef")]
    [InlineData(-2, null, "ef")]
    [InlineData(-3, 2, "de")]
    [InlineData(4, 10, "ef")]
    [InlineData(10, 2, "")]
    [InlineData(-10, 2, "ab")]
    [InlineData(int.MinValue, null, "abcdef")]
    [InlineData(0, 0, "")]
    public async Task SliceHoldsItsStartAndLengthToTheTextRatherThanFailing(int start, int? length, string expected)
    {
        UINodeRunResult result = await RunAsync(Node("slice", SliceNode.NodeKey, (nameof(SliceNode.Text), "abcdef"), (nameof(SliceNode.Start), start), (nameof(SliceNode.Length), length)));

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(expected, Output(result, "slice", nameof(SliceNode.Result)));
    }

    [Theory]
    [InlineData("12.5", 12.5, true)]
    [InlineData(" -3e2 ", -300d, true)]
    [InlineData("1,5", 0d, false)]
    [InlineData("1,500", 0d, false)]
    [InlineData("twelve", 0d, false)]
    [InlineData("NaN", 0d, false)]
    [InlineData("", 0d, false)]
    public async Task ToNumberReadsATextAsTheInvariantCultureWritesANumber(string text, double number, bool valid)
    {
        UINodeRunResult result = await RunAsync(Node("number", ToNumberNode.NodeKey, (nameof(ToNumberNode.Text), text)));

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(number, Output(result, "number", nameof(ToNumberNode.Number)));
        Assert.Equal(valid, Output(result, "number", nameof(ToNumberNode.Valid)));
    }

    [Fact]
    public async Task MatchSaysWhetherAPatternMatchesAndWhatItsGroupsCaught()
    {
        UINodeRunResult result = await RunAsync(
            Node("match", MatchNode.NodeKey, (nameof(MatchNode.Text), "Order 42-7 shipped"), (nameof(MatchNode.Pattern), @"(\d+)-(\d+)(x)?")),
            Node("case", MatchNode.NodeKey, (nameof(MatchNode.Text), "ORDER"), (nameof(MatchNode.Pattern), "order"), (nameof(MatchNode.IgnoreCase), true)),
            Node("none", MatchNode.NodeKey, (nameof(MatchNode.Text), "ORDER"), (nameof(MatchNode.Pattern), "order"))
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(true, Output(result, "match", nameof(MatchNode.Matched)));
        Assert.Equal("42-7", Output(result, "match", nameof(MatchNode.Match)));
        // The group that caught nothing is there, empty, so the places of the others hold.
        Assert.Equal(["42", "7", ""], Assert.IsType<string[]>(Output(result, "match", nameof(MatchNode.Groups))));
        Assert.Equal(true, Output(result, "case", nameof(MatchNode.Matched)));
        Assert.Equal(false, Output(result, "none", nameof(MatchNode.Matched)));
        Assert.Equal(string.Empty, Output(result, "none", nameof(MatchNode.Match)));
        Assert.Empty(Assert.IsType<string[]>(Output(result, "none", nameof(MatchNode.Groups))));
    }

    [Fact]
    public async Task APatternThatCannotBeReadFailsTheNodeSayingSo()
    {
        UINodeRunResult result = await RunAsync(Node("match", MatchNode.NodeKey, (nameof(MatchNode.Text), "abc"), (nameof(MatchNode.Pattern), "(a")));

        Assert.Equal("match", result.FailedNodeId);
        Assert.Contains("not a regular expression", result.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task APatternThatBacktracksWithoutEndFailsTheNodeRatherThanHoldingTheRun()
    {
        UINodeRunResult result = await RunAsync(Node("match", MatchNode.NodeKey, (nameof(MatchNode.Text), new string('a', 40) + "!"), (nameof(MatchNode.Pattern), @"^(\w+\s?)*$")));

        Assert.Equal("match", result.FailedNodeId);
        Assert.Contains("longer than", result.Error?.Key, StringComparison.Ordinal);
    }

    // A number and a text wired into one Values pin, in the order the connections were made.
    private static Task<UINodeRunResult> RunJoinAsync(string template)
    {
        UINodeDocument sheet = new(
            [
                Node("amount", NumberNode.NodeKey, (nameof(NumberNode.Value), 12.5)),
                Node("unit", TextNode.NodeKey, (nameof(TextNode.Value), "kg")),
                Node("join", JoinNode.NodeKey, (nameof(JoinNode.Template), template), (nameof(JoinNode.Separator), " | "))
            ],
            [
                new UINodeEdge("e1", "amount", nameof(NumberNode.Result), "join", nameof(JoinNode.Values)),
                new UINodeEdge("e2", "unit", nameof(TextNode.Result), "join", nameof(JoinNode.Values))
            ]);

        return new UINodeRunner(Catalog).RunAsync(sheet, TestContext.Current.CancellationToken);
    }

    private static Task<UINodeRunResult> RunAsync(params UINode[] nodes)
        => new UINodeRunner(Catalog).RunAsync(new UINodeDocument(nodes, []), TestContext.Current.CancellationToken);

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
}
