using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Abstractions.Styling;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.BuiltIns.Models;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Components.BuiltIns.Models;
using NE.Standard.UI.Components.BuiltIns.Navigation;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Styling;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Abstractions.Rendering;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A node's action bar: the canvas's own frequent entries are marked for it — a node's pin, rename and its own delete — the colour,
/// a group's entries and a pin's are not, and the canvas tells its client its nodes carry one only when the application asked.
/// </summary>
public sealed class GraphActionBarTests
{
    private const string Route = "/bars";

    [Fact]
    public void ANodesPinRenameAndDeleteStandInItsBarAndItsColourBehindMore()
    {
        foreach (IReadOnlyList<IMenuItemModel>? items in new[] { new NodesComponent().NodeMenu.Items, new LayeredGraphComponent().NodeMenu.Items, new ProductionGraphComponent().NodeMenu.Items })
        {
            List<MenuItem> entries = [.. (items ?? []).OfType<MenuItem>()];

            Assert.Equal([UIGraphCommands.Pin, UIGraphCommands.Rename, UIGraphCommands.Delete], [.. entries.Where(static entry => entry.InActionBar == true).Select(static entry => entry.Id)]);
            Assert.Equal(UIGraphCommands.Delete, entries[^1].Id);
            Assert.Equal(UIMenuItemKind.Separator, entries[^2].Kind);
        }
    }

    [Fact]
    public void ANodeCanvassOwnNodeEntriesStandAheadOfTheRuleOverColourBehindTheMore()
    {
        List<MenuItem> entries = [.. (new NodesComponent().NodeMenu.Items ?? []).OfType<MenuItem>()];

        Assert.Equal([UIGraphCommands.Disable, UIGraphCommands.ResetValues, UIGraphCommands.ResetState], entries[^7..^4].Select(static entry => entry.Id));
        Assert.Equal(UIMenuItemKind.Separator, entries[^4].Kind);
        Assert.Equal(UIGraphCommands.Color, entries[^3].Id);
        Assert.All(entries[^7..^4], static entry => Assert.NotEqual(true, entry.InActionBar));
    }

    [Fact]
    public void TheNodesDeleteIsDrawnInTheDangerColour()
    {
        MenuItem delete = new NodesComponent().NodeMenu.Items!.OfType<MenuItem>().Single(static entry => entry.Id == UIGraphCommands.Delete);

        Assert.Equal(UIThemeColor.Danger, delete.IconColor);
        Assert.Equal(UIThemeColor.Danger, delete.TitleColor);
        Assert.Equal(UIGraphWords.Delete, delete.Title?.Key);
    }

    [Fact]
    public void AGroupsBandHasNoBarAndItsEntriesAreNotMarked()
        => Assert.DoesNotContain(new NodesComponent().GroupMenu.Items!.OfType<MenuItem>(), static entry => entry.InActionBar == true);

    [Fact]
    public void APinKeepsItsMenuAloneAndItsEntriesAreNotMarked()
    {
        MenuComponent pinMenu = (MenuComponent)new NodesComponent().Regions[UIGraphMenus.Pin];

        Assert.DoesNotContain(pinMenu.Items!.OfType<MenuItem>(), static entry => entry.InActionBar == true);
    }

    [Fact]
    public async Task TheCanvasSaysItsNodesCarryABarOnlyWhenAsked()
    {
        var html = await RenderAsync();
        var placed = RenderedView.TagWith(html, "data-ui-name=\"placed\"");
        var plain = RenderedView.TagWith(html, "data-ui-name=\"plain\"");

        Assert.Contains(GraphCanvasRendererBase<UINodeDocument>.NodeActionBarAttribute, placed, StringComparison.Ordinal);
        Assert.DoesNotContain(GraphCanvasRendererBase<UINodeDocument>.NodeActionBarAttribute, plain, StringComparison.Ordinal);

        // The canvas is not a host of the framework's bar: the bar stands over its nodes, which the client draws.
        Assert.DoesNotContain(WebAttributes.ActionBar + "=", placed, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ANodeBarsMoreOpensTheRestUnlessTheCanvasAsksToRepeatTheBar()
    {
        var html = await RenderAsync();

        Assert.DoesNotContain(GraphCanvasRendererBase<UINodeDocument>.NodeActionBarRepeatInMoreAttribute, RenderedView.TagWith(html, "data-ui-name=\"placed\""), StringComparison.Ordinal);
        Assert.Contains(GraphCanvasRendererBase<UINodeDocument>.NodeActionBarRepeatInMoreAttribute, RenderedView.TagWith(html, "data-ui-name=\"repeating\""), StringComparison.Ordinal);
    }

    private static Task<string> RenderAsync()
        => RenderedView.RenderRouteAsync<BarsWebStartup, BarsUIStartup>(Route, services: static services => _ = services.AddGraph());

    private sealed class BarsUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<BarsView, CatalogController>(Route);
    }

    private sealed class BarsWebStartup : WebStartupBase<BarsUIStartup>;

    private sealed class BarsView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.bars";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("placed").SetNodeActionBar())
                .AddChild(new NodesComponent("repeating").SetNodeActionBar().SetNodeActionBarRepeatInMore(true))
                .AddChild(new NodesComponent("plain"));
    }
}
