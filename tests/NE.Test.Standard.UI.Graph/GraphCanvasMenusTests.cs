using System.Collections.Generic;
using System.Linq;
using NE.Standard.UI.Authoring.BuiltIns.Models;
using NE.Standard.UI.Components.BuiltIns.Models;
using NE.Standard.UI.Components.BuiltIns.Navigation;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Styling;
using NE.Standard.UI.Web.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The canvas's menus: each the framework's own menu, the canvas's fixed entries first and an application's under them.
/// </summary>
public sealed class GraphCanvasMenusTests
{
    [Fact]
    public void TheCornerMenuIsTheSheetsCommandsAndAddingIsTheRightButtons()
    {
        NodesComponent nodes = new();
        LayeredGraphComponent graph = new();
        ProductionGraphComponent production = new();
        string[] expectedLayout =
        [
            UIGraphCommands.Arrange,
            UIGraphCommands.Fit,
            "-",
            UIGraphCommands.EdgeShape,
            UIGraphCommands.SnapToGrid,
            "-",
            UIGraphCommands.Save
        ];

        foreach (MenuComponent menu in new[] { nodes.Menu, graph.Menu, production.Menu })
        {
            Assert.Equal(expectedLayout, Layout(menu.Items));

            MenuItem edgeShape = Entry(menu, UIGraphCommands.EdgeShape);
            MenuItem snapToGrid = Entry(menu, UIGraphCommands.SnapToGrid);

            Assert.Equal(UIMenuItemKind.Select, edgeShape.Kind);
            Assert.Equal([UIGraphCommands.EdgeShapeOrthogonal, UIGraphCommands.EdgeShapeBezier, UIGraphCommands.EdgeShapeStraight], Layout(edgeShape.Items));
            Assert.All(edgeShape.Items, static choice => Assert.Equal(UIMenuItemKind.Check, choice.Kind));
            Assert.Equal(UIMenuItemKind.Check, snapToGrid.Kind);
        }

        Assert.Contains(UIGraphCommands.AddNode, Probe(nodes.CanvasMenu.Items).Keys);
        Assert.Contains(UIGraphCommands.AddNode, Probe(production.CanvasMenu.Items).Keys);
    }

    [Fact]
    public void BuiltInEntriesCanBeRemovedFromEveryMenuWithoutOrphanedSeparators()
    {
        LayeredGraphComponent withoutSave = new LayeredGraphComponent()
            .RemoveMenuEntries(UIGraphCommands.Save);

        Assert.Equal([UIGraphCommands.Arrange, UIGraphCommands.Fit, "-", UIGraphCommands.EdgeShape, UIGraphCommands.SnapToGrid], Layout(withoutSave.Menu.Items));

        LayeredGraphComponent withoutSettings = new LayeredGraphComponent()
            .RemoveMenuEntries(UIGraphCommands.EdgeShape, UIGraphCommands.SnapToGrid);

        Assert.Equal([UIGraphCommands.Arrange, UIGraphCommands.Fit, "-", UIGraphCommands.Save], Layout(withoutSettings.Menu.Items));

        NodesComponent replacedMenu = new NodesComponent()
            .RemoveMenuEntries(UIGraphCommands.Arrange, UIGraphCommands.Fit, UIGraphCommands.EdgeShape, UIGraphCommands.SnapToGrid, UIGraphCommands.Save)
            .AddMenuEntries(new MenuItem { Id = "run", Title = "Run" });

        Assert.Equal(["run"], Layout(replacedMenu.Menu.Items));

        LayeredGraphComponent twoShapes = new LayeredGraphComponent()
            .RemoveMenuEntries(UIGraphCommands.EdgeShapeBezier);

        Assert.Equal([UIGraphCommands.EdgeShapeOrthogonal, UIGraphCommands.EdgeShapeStraight], Layout(Entry(twoShapes.Menu, UIGraphCommands.EdgeShape).Items));

        NodesComponent editedMenus = new NodesComponent()
            .RemoveContextMenuEntries(UIGraphCommands.Arrange, UIGraphCommands.Fit)
            .RemoveNodeMenuEntries(UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Copy, UIGraphCommands.Paste, UIGraphCommands.Duplicate, UIGraphCommands.DisconnectAll, UIGraphCommands.Disable, UIGraphCommands.ResetValues, UIGraphCommands.ResetState, UIGraphCommands.Color)
            .AddNodeMenuEntries(new MenuItem { Id = "inspect", Title = "Inspect" })
            .RemoveGroupMenuEntries(UIGraphCommands.Disable, UIGraphCommands.Color)
            .RemoveEdgeMenuEntries(UIGraphCommands.AddReroute);

        Assert.Equal([UIGraphCommands.AddNode, UIGraphCommands.AddGroup, UIGraphCommands.AddReroute, "-", UIGraphCommands.GroupSelection, UIGraphCommands.CopySelection, UIGraphCommands.Paste, UIGraphCommands.DuplicateSelection, UIGraphCommands.DeleteSelection], Layout(editedMenus.CanvasMenu.Items));
        Assert.Equal(["inspect", "-", UIGraphCommands.Delete], Layout(editedMenus.NodeMenu.Items));
        Assert.Equal([UIGraphCommands.Pin, UIGraphCommands.Rename], Layout(editedMenus.GroupMenu.Items));
        Assert.Equal([UIGraphCommands.DeleteEdge], Layout(editedMenus.EdgeMenu.Items));
    }

    /// <summary>
    /// A frame is every canvas's own, so Add group stands in every sheet menu, after the kind's Add node and ahead of the rule over
    /// Group selection; the node canvas's Add reroute closes the block.
    /// </summary>
    [Fact]
    public void EverySheetMenuAddsAGroupAfterItsAddNode()
    {
        string[] rest = [UIGraphCommands.GroupSelection, UIGraphCommands.CopySelection, UIGraphCommands.Paste, UIGraphCommands.DuplicateSelection, UIGraphCommands.DeleteSelection, "-", UIGraphCommands.Arrange, UIGraphCommands.Fit];

        Assert.Equal([UIGraphCommands.AddNode, UIGraphCommands.AddGroup, UIGraphCommands.AddReroute, "-", .. rest], Layout(new NodesComponent().CanvasMenu.Items));
        Assert.Equal([UIGraphCommands.AddNode, UIGraphCommands.AddGroup, "-", .. rest], Layout(new LayeredGraphComponent().CanvasMenu.Items));
        Assert.Equal([UIGraphCommands.AddNode, UIGraphCommands.AddGroup, "-", .. rest], Layout(new ProductionGraphComponent().CanvasMenu.Items));
    }

    [Fact]
    public void AnApplicationsEntriesStandUnderTheCanvassOwnInEveryMenu()
    {
        ProductionGraphComponent graph = new ProductionGraphComponent()
            .AddMenuEntries(new MenuItem { Id = "run", Title = "Run" })
            .AddContextMenuEntries(new MenuItem { Id = "paste-list", Title = "Paste a list" })
            .AddNodeMenuEntries(new MenuItem { Id = "open", Title = "Open" })
            .AddGroupMenuEntries(new MenuItem { Id = "export", Title = "Export" })
            .AddEdgeMenuEntries(new MenuItem { Id = "explain", Title = "Explain" });

        Assert.Equal("run", Probe(graph.Menu.Items).Keys[^1]);
        Assert.Equal("paste-list", Probe(graph.CanvasMenu.Items).Keys[^1]);
        // A node's Delete stays last, under a rule of its own: the application's entries go in ahead of that rule.
        Assert.Equal(["open", UIGraphCommands.Delete], Probe(graph.NodeMenu.Items).Keys[^2..]);
        Assert.Equal(UIMenuItemKind.Separator, graph.NodeMenu.Items![^2].Kind);
        Assert.Equal("export", Probe(graph.GroupMenu.Items).Keys[^1]);
        Assert.Equal("explain", Probe(graph.EdgeMenu.Items).Keys[^1]);

        // A rule parts the two, and the canvas's own stay where they were.
        Assert.Equal(UIMenuItemKind.Separator, graph.NodeMenu.Items![^4].Kind);
        Assert.Equal(UIGraphCommands.CraftTime, ((MenuItem)graph.NodeMenu.Items![0]).Id);
    }

    /// <summary>
    /// What is done to a node leads what its bar's "…" shows — Duplicate and Disconnect all on every canvas, the node canvas's run
    /// entries with them — then Colour under a rule, Delete last under its own.
    /// </summary>
    [Fact]
    public void ANodesCommandsLeadItsMenuAheadOfColourAndDelete()
    {
        NodesComponent nodes = new();
        ProductionGraphComponent production = new();

        Assert.Equal(
            [
                UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Copy, UIGraphCommands.Paste, UIGraphCommands.Duplicate, UIGraphCommands.DisconnectAll, UIGraphCommands.Disable, UIGraphCommands.ResetValues, UIGraphCommands.ResetState,
                "-", UIGraphCommands.Color, "-", UIGraphCommands.Delete
            ],
            Layout(nodes.NodeMenu.Items)
        );
        Assert.Equal(
            [
                UIGraphCommands.TakeServer, UIGraphCommands.KeepMine, UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Copy, UIGraphCommands.Paste, UIGraphCommands.Duplicate, UIGraphCommands.DisconnectAll,
                "-", UIGraphCommands.Color, "-", UIGraphCommands.Delete
            ],
            Layout(new LayeredGraphComponent().NodeMenu.Items)
        );
        // A group's Disabled is the node canvas's alone, for the nodes in its frame, over the colour as a node's is.
        Assert.Equal([UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Disable, "-", UIGraphCommands.Color], Layout(nodes.GroupMenu.Items));
        Assert.Equal([UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Color], Layout(production.GroupMenu.Items));
        Assert.Equal(UIMenuItemKind.Check, Entry(nodes.NodeMenu, UIGraphCommands.Disable).Kind);
        Assert.Equal(UIMenuItemKind.Check, Entry(nodes.GroupMenu, UIGraphCommands.Disable).Kind);
        Assert.Equal(UIMenuItemKind.Item, Entry(production.NodeMenu, UIGraphCommands.Duplicate).Kind);
        Assert.DoesNotContain(UIGraphCommands.Disable, Probe(production.NodeMenu.Items).Keys);

        // Copy, Paste and Duplicate carry their chords on both the sheet's and the node's menus.
        Assert.Equal([UIGraphCommands.GroupSelection, UIGraphCommands.CopySelection, UIGraphCommands.Paste, UIGraphCommands.DuplicateSelection, UIGraphCommands.DeleteSelection], Probe(production.CanvasMenu.Items).Keys[2..7]);
        Assert.Equal("Ctrl+C", Entry(production.CanvasMenu, UIGraphCommands.CopySelection).Shortcut);
        Assert.Equal("Ctrl+V", Entry(production.CanvasMenu, UIGraphCommands.Paste).Shortcut);
        Assert.Equal("Ctrl+D", Entry(production.CanvasMenu, UIGraphCommands.DuplicateSelection).Shortcut);
        Assert.Equal("Ctrl+C", Entry(nodes.NodeMenu, UIGraphCommands.Copy).Shortcut);
        Assert.Equal("Ctrl+V", Entry(nodes.NodeMenu, UIGraphCommands.Paste).Shortcut);
        Assert.Equal("Ctrl+D", Entry(nodes.NodeMenu, UIGraphCommands.Duplicate).Shortcut);
    }

    /// <summary>Delete is found by its command, so a node menu an application emptied still takes entries, at its end.</summary>
    [Fact]
    public void ANodeMenuWithoutItsDeleteTakesAnApplicationsEntriesAtItsEnd()
    {
        ProductionGraphComponent graph = new();

        _ = graph.NodeMenu.SetItems([]);
        _ = graph.AddNodeMenuEntries(new MenuItem { Id = "open", Title = "Open" });

        Assert.Equal(["open"], Layout(graph.NodeMenu.Items));
    }

    [Fact]
    public void EveryBuiltInEntryIsNamedByAKeyTheWebPackageTranslates()
    {
        IReadOnlyDictionary<string, string> english = new GraphStrings().English;
        NodesComponent nodes = new();
        LayeredGraphComponent graph = new();
        ProductionGraphComponent production = new();
        List<MenuItem> entries = [];
        MenuComponent[] menus =
        [
            nodes.Menu, nodes.CanvasMenu, nodes.NodeMenu, nodes.GroupMenu, nodes.EdgeMenu,
            graph.Menu, graph.CanvasMenu, graph.NodeMenu, graph.GroupMenu, graph.EdgeMenu,
            production.Menu, production.CanvasMenu, production.NodeMenu, production.GroupMenu, production.EdgeMenu, production.LinkMenu
        ];

        foreach (MenuComponent menu in menus)
            Collect(menu.Items, entries);

        // The default colour choices among them: an application that names its own choices translates them itself.
        foreach (MenuItem entry in entries.Where(static entry => UIGraphCommands.IsBuiltIn(entry.Id)))
            Assert.True(english.ContainsKey(entry.Title?.Key ?? ""), $"{entry.Id} is titled \"{entry.Title}\", which the package does not translate.");
    }

    private static void Collect(IEnumerable<IMenuItemModel>? items, List<MenuItem> entries)
    {
        foreach (MenuItem entry in (items ?? []).OfType<MenuItem>())
        {
            entries.Add(entry);
            Collect(entry.Items, entries);
        }
    }

    /// <summary>A menu's entries by key, a rule as "-".</summary>
    private static string[] Layout(IReadOnlyList<IMenuItemModel>? items)
        => [.. (items ?? []).Select(static item => item.Kind == UIMenuItemKind.Separator ? "-" : ((MenuItem)item).Id)];

    private static MenuItem Entry(MenuComponent menu, string key)
        => (menu.Items ?? []).OfType<MenuItem>().Single(entry => entry.Id == key);

    private static MenuComponentProbe Probe(IReadOnlyList<IMenuItemModel>? items)
        => new([.. (items ?? []).Where(static item => item.Kind != UIMenuItemKind.Separator).Select(static item => ((MenuItem)item).Id)]);

    private sealed record MenuComponentProbe(string[] Keys);
}
