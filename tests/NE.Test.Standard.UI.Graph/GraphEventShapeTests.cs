using System.Collections.Generic;
using System.Linq;
using NE.Standard.UI.Abstractions.Interaction;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Interaction;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>A canvas's events take literal arguments as their other forms take bound ones, and the run panel's Stop takes either.</summary>
public sealed class GraphEventShapeTests
{
    private static readonly KeyValuePair<string, object?> Sheet = new("sheet", "main");

    [Fact]
    public void ACanvasEventsTakeLiteralArguments()
    {
        NodesComponent canvas = new NodesComponent("nodes")
            .OnSaveLiteral("Save", Sheet)
            .OnRunLiteral("Run", Sheet)
            .OnMenuEntryLiteral("Duplicate", Sheet)
            .OnNodeClickLiteral("Inspect", Sheet)
            .OnStopLiteral("Stop", Sheet);

        foreach (var eventName in new[] { GraphEvents.Save, GraphEvents.Run, GraphEvents.NodeClick, GraphEvents.RunStop })
            AssertLiteral(Assert.Single(canvas.Events, candidate => candidate.Name == eventName));

        // A menu entry's pick is its menu's own event, on the templates its entries and checks are drawn by.
        UIEvent[] picks = [.. ((ITemplatedComponent)canvas.NodeMenu).Templates.Values.SelectMany(static template => template.Events).Where(static candidate => candidate.Name == GraphEvents.MenuEntry)];

        Assert.NotEmpty(picks);
        Assert.All(picks, AssertLiteral);
    }

    private static void AssertLiteral(UIEvent registered)
    {
        Assert.Equal(UIActionArgumentKind.Literal, registered.Action.Arguments["sheet"].Kind);
        Assert.Equal("main", registered.Action.Arguments["sheet"].Value);
    }

    [Fact]
    public void TheStopTakesBoundArguments()
    {
        NodesComponent canvas = new NodesComponent("nodes").OnStop("Stop", UIAction.ArgRoot("sheet", "Sheet"));

        Assert.Equal(UIActionArgumentKind.Binding, Assert.Single(canvas.Events).Action.Arguments["sheet"].Kind);
    }
}
