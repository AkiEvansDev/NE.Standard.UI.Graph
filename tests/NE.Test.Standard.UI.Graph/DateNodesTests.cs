using System;
using System.Collections.Generic;
using System.Globalization;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The common date kinds: a date moved by an amount of time, the time between two dates, and a date taken apart — a day or a date
/// and time alike, the calendar deciding what a month is.
/// </summary>
public sealed class DateNodesTests
{
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes([.. UINodeKinds.Common, typeof(GivenNode)]);

    [Fact]
    public void TheDateKindsStandInTheirOwnCategoryAndHandBackTheTypeThatCameIn()
    {
        Assert.True(Catalog.TryGetType(AddToDateNode.NodeKey, out UINodeType add));

        UINodePin date = Assert.Single(add.Inputs, pin => pin.Name == nameof(AddToDateNode.Date));
        UINodePin result = Assert.Single(add.Outputs, pin => pin.Name == nameof(AddToDateNode.Result));

        Assert.Equal(UINodeKinds.DatesCategory, add.Category);
        Assert.Equal(UINodeKinds.DateColor, add.Color);
        // Any type, so a day and a date and time both wire in.
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.Date, date.Type));
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.DateAndTime, date.Type));
        Assert.Equal(nameof(AddToDateNode.Date), result.TypeOf);
    }

    [Theory]
    [InlineData("2026-01-31", 1, "2026-02-28")]
    [InlineData("2024-01-31", 1, "2024-02-29")]
    [InlineData("2026-03-31", -1, "2026-02-28")]
    [InlineData("2026-01-15", 13, "2027-02-15")]
    public async Task AMonthIsTheCalendarsHeldToTheMonthsLastDay(string day, double months, string expected)
    {
        UINodeRunResult result = await RunFromDateNodeAsync(Day(day), (nameof(AddToDateNode.Amount), months), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Months)));

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(Day(expected), Output(result, "add", nameof(AddToDateNode.Result)));
    }

    [Fact]
    public async Task AYearFromTheTwentyNinthOfFebruaryIsTheTwentyEighth()
    {
        UINodeRunResult result = await RunFromDateNodeAsync(new DateOnly(2024, 2, 29), (nameof(AddToDateNode.Amount), 1d), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Years)));

        Assert.Equal(new DateOnly(2025, 2, 28), Output(result, "add", nameof(AddToDateNode.Result)));
    }

    [Fact]
    public async Task HoursMoveADateAndTimeAndADayKeepsOnlyTheDayTheyLandOn()
    {
        UINodeRunResult result = await RunSheetAsync(
            new UINodeDocument(
                [
                    Node("clockIn", nameof(GivenNode), (nameof(GivenNode.Value), new DateTime(2026, 9, 26, 22, 0, 0, DateTimeKind.Unspecified))),
                    Node("dayIn", DateNode.NodeKey, (nameof(DateNode.Value), new DateOnly(2026, 9, 26))),
                    Node("clock", AddToDateNode.NodeKey, (nameof(AddToDateNode.Amount), 3d), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Hours))),
                    Node("day", AddToDateNode.NodeKey, (nameof(AddToDateNode.Amount), 36d), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Hours))),
                    Node("weeks", AddToDateNode.NodeKey, (nameof(AddToDateNode.Amount), -2d), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Weeks)))
                ],
                [
                    new UINodeEdge("e1", "clockIn", nameof(GivenNode.Result), "clock", nameof(AddToDateNode.Date)),
                    new UINodeEdge("e2", "dayIn", nameof(DateNode.Result), "day", nameof(AddToDateNode.Date)),
                    new UINodeEdge("e3", "dayIn", nameof(DateNode.Result), "weeks", nameof(AddToDateNode.Date))
                ]
            )
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(new DateTime(2026, 9, 27, 1, 0, 0, DateTimeKind.Unspecified), Output(result, "clock", nameof(AddToDateNode.Result)));
        Assert.Equal(new DateOnly(2026, 9, 27), Output(result, "day", nameof(AddToDateNode.Result)));
        Assert.Equal(new DateOnly(2026, 9, 12), Output(result, "weeks", nameof(AddToDateNode.Result)));
    }

    [Fact]
    public async Task APartOfAMonthFailsTheNode()
    {
        UINodeRunResult result = await RunFromDateNodeAsync(new DateOnly(2026, 1, 1), (nameof(AddToDateNode.Amount), 1.5), (nameof(AddToDateNode.Unit), nameof(UIDateUnit.Months)));

        Assert.Equal("add", result.FailedNodeId);
        Assert.Contains("whole", result.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ADatePastTheCalendarsEndFailsTheNodeInPlainWords()
    {
        UINodeRunResult result = await RunFromDateNodeAsync(new DateOnly(9999, 12, 31), (nameof(AddToDateNode.Amount), 1d));

        Assert.Equal("add", result.FailedNodeId);
        Assert.Contains("outside the calendar", result.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ATextWhereADateBelongsFailsTheNode()
    {
        UINodeRunResult result = await RunSheetAsync(
            new UINodeDocument(
                [Node("text", TextNode.NodeKey, (nameof(TextNode.Value), "2026-09-26")), Node("parts", DatePartsNode.NodeKey)],
                [new UINodeEdge("e1", "text", nameof(TextNode.Result), "parts", nameof(DatePartsNode.Date))]
            )
        );

        Assert.Equal("parts", result.FailedNodeId);
        Assert.Contains("takes a date", result.Error?.Key, StringComparison.Ordinal);
    }

    [Fact]
    public async Task NoDateWiredInStopsTheNode()
    {
        UINodeRunResult result = await RunAsync(Node("add", AddToDateNode.NodeKey));

        Assert.False(result.Success);
        Assert.Equal("add", result.FailedNodeId);
    }

    [Theory]
    [InlineData("2026-01-15", "2026-03-14", 1)]
    [InlineData("2026-01-15", "2026-03-15", 2)]
    [InlineData("2026-03-15", "2026-01-16", -1)]
    [InlineData("2026-03-15", "2026-01-15", -2)]
    [InlineData("2026-01-31", "2026-02-28", 1)]
    public async Task MonthsBetweenAreWholeCalendarMonths(string from, string to, double months)
    {
        UINodeRunResult result = await RunDifferenceAsync(Day(from), Day(to), UIDateUnit.Months);

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(months, Output(result, "difference", nameof(DateDifferenceNode.Amount)));
    }

    [Fact]
    public async Task YearsBetweenAreWholeYearsAndSmallerUnitsKeepTheirFraction()
    {
        Assert.Equal(5d, Output(await RunDifferenceAsync(Day("2020-06-01"), Day("2026-05-31"), UIDateUnit.Years), "difference", nameof(DateDifferenceNode.Amount)));

        DateTime noonNextDay = new(2026, 9, 27, 12, 0, 0, DateTimeKind.Unspecified);

        Assert.Equal(1.5, Output(await RunDifferenceAsync(Day("2026-09-26"), noonNextDay, UIDateUnit.Days), "difference", nameof(DateDifferenceNode.Amount)));
        Assert.Equal(36d, Output(await RunDifferenceAsync(Day("2026-09-26"), noonNextDay, UIDateUnit.Hours), "difference", nameof(DateDifferenceNode.Amount)));
        Assert.Equal(-2d, Output(await RunDifferenceAsync(Day("2026-09-26"), Day("2026-09-12"), UIDateUnit.Weeks), "difference", nameof(DateDifferenceNode.Amount)));
    }

    [Fact]
    public async Task DatePartsTakeADateApartCountingTheWeekFromMonday()
    {
        UINodeRunResult result = await RunSheetAsync(
            new UINodeDocument(
                [
                    Node("satIn", nameof(GivenNode), (nameof(GivenNode.Value), new DateTime(2026, 9, 26, 14, 5, 0, DateTimeKind.Unspecified))),
                    Node("sunIn", DateNode.NodeKey, (nameof(DateNode.Value), new DateOnly(2026, 9, 27))),
                    Node("saturday", DatePartsNode.NodeKey),
                    Node("sunday", DatePartsNode.NodeKey)
                ],
                [
                    new UINodeEdge("e1", "satIn", nameof(GivenNode.Result), "saturday", nameof(DatePartsNode.Date)),
                    new UINodeEdge("e2", "sunIn", nameof(DateNode.Result), "sunday", nameof(DatePartsNode.Date))
                ]
            )
        );

        Assert.True(result.Success, result.Error?.Key);
        Assert.Equal(2026, Output(result, "saturday", nameof(DatePartsNode.Year)));
        Assert.Equal(9, Output(result, "saturday", nameof(DatePartsNode.Month)));
        Assert.Equal(26, Output(result, "saturday", nameof(DatePartsNode.Day)));
        Assert.Equal(6, Output(result, "saturday", nameof(DatePartsNode.DayOfWeek)));
        Assert.Equal(14, Output(result, "saturday", nameof(DatePartsNode.Hour)));
        Assert.Equal(5, Output(result, "saturday", nameof(DatePartsNode.Minute)));
        Assert.Equal(7, Output(result, "sunday", nameof(DatePartsNode.DayOfWeek)));
        Assert.Equal(0, Output(result, "sunday", nameof(DatePartsNode.Hour)));
    }

    // A day picked on the common Date node, wired into Add to date — what a viewer would build.
    private static Task<UINodeRunResult> RunFromDateNodeAsync(DateOnly day, params (string Name, object? Value)[] values)
        => RunSheetAsync(
            new UINodeDocument(
                [Node("day", DateNode.NodeKey, (nameof(DateNode.Value), day)), Node("add", AddToDateNode.NodeKey, values)],
                [new UINodeEdge("e1", "day", nameof(DateNode.Result), "add", nameof(AddToDateNode.Date))]
            )
        );

    private static DateOnly Day(string text)
        => DateOnly.Parse(text, CultureInfo.InvariantCulture);

    private static Task<UINodeRunResult> RunAsync(params UINode[] nodes)
        => RunSheetAsync(new UINodeDocument(nodes, []));

    private static Task<UINodeRunResult> RunDifferenceAsync(object from, object to, UIDateUnit unit)
        => RunSheetAsync(
            new UINodeDocument(
                [
                    Node("from", nameof(GivenNode), (nameof(GivenNode.Value), from)),
                    Node("to", nameof(GivenNode), (nameof(GivenNode.Value), to)),
                    Node("difference", DateDifferenceNode.NodeKey, (nameof(DateDifferenceNode.Unit), unit.ToString()))
                ],
                [
                    new UINodeEdge("e1", "from", nameof(GivenNode.Result), "difference", nameof(DateDifferenceNode.From)),
                    new UINodeEdge("e2", "to", nameof(GivenNode.Result), "difference", nameof(DateDifferenceNode.To))
                ]
            )
        );

    private static Task<UINodeRunResult> RunSheetAsync(UINodeDocument sheet)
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
