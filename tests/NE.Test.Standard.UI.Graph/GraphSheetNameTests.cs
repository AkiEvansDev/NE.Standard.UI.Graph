using System;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The corner menu: a folding panel over the leading corner, as the plan is over the trailing one — its switch the menu's glyph, the
/// sheet's name or else the word for the menu, and the chevron; the core's menu in its body.
/// </summary>
public sealed class GraphSheetNameTests
{
    private const string Route = "/sheet-names";

    [Fact]
    public void EveryCanvasCarriesItsMenuAsTheCornerPanelsRegion()
    {
        NodesComponent nodes = new();
        LayeredGraphComponent layered = new();
        ProductionGraphComponent production = new();

        Assert.Same(nodes.Menu, nodes.Regions[UIGraphMenus.Main]);
        Assert.Same(layered.Menu, layered.Regions[UIGraphMenus.Main]);
        Assert.Same(production.Menu, production.Regions[UIGraphMenus.Main]);

        Assert.Null(nodes.SheetName);
        // The panel folds, not the menu: nothing of the menu's own fold is used.
        Assert.NotEqual(true, nodes.Menu.ShowCollapseToggle);
        Assert.Null(nodes.Menu.ToggleContent);
    }

    [Fact]
    public void ANameGivenIsTheSheetsName()
    {
        NodesComponent canvas = new NodesComponent().SetSheetName("Orders");

        Assert.Equal("Orders", canvas.SheetName?.Key);
    }

    [Fact]
    public async Task ThePanelsSwitchSaysTheSheetsNameOrElseTheTranslatedWordForTheMenuItsMenuInItsBody()
    {
        var html = await RenderAsync();
        var menu = new GraphStrings().English[UIGraphWords.Menu];

        Assert.Equal(("Orders", menu, false), SwitchWordsOf(html, "named"));
        Assert.Equal(("", menu, false), SwitchWordsOf(html, "unnamed"));
        // A bound name is the patch's to write: rendered without the controller's values, the word stands until it arrives.
        Assert.Equal(("", menu, true), SwitchWordsOf(html, "bound"));
    }

    /// <summary>
    /// The name and the word on the corner panel's switch of the canvas named <paramref name="name"/>, and whether the name is bound,
    /// after checking the panel folds toward the leading side as the plan's does, open, with the menu's glyph on its switch and the
    /// menu's entries in its body.
    /// </summary>
    private static (string Name, string Word, bool Bound) SwitchWordsOf(string html, string name)
    {
        var canvas = html.IndexOf($"data-ui-name=\"{name}\"", StringComparison.Ordinal);

        Assert.True(canvas >= 0, $"No canvas {name}.");

        var panel = html.IndexOf("data-ui-graph-menu-panel=\"graph-menu\"", canvas, StringComparison.Ordinal);
        var toggle = html.IndexOf("ui-graph__menu-panel-toggle", panel, StringComparison.Ordinal);
        var body = html.IndexOf("ui-graph__menu-panel-body", toggle, StringComparison.Ordinal);

        Assert.True(panel >= 0 && toggle > panel && body > toggle, $"No menu panel in the corner of {name}.");

        var aside = html[html.LastIndexOf("<aside", panel, StringComparison.Ordinal)..html.IndexOf('>', panel, StringComparison.Ordinal)];

        Assert.Contains("ui-collapsible", aside, StringComparison.Ordinal);
        Assert.Contains("ui-side--left", aside, StringComparison.Ordinal);
        Assert.DoesNotContain("data-ui-collapsed", aside, StringComparison.Ordinal);
        // The trailing column Fit leaves out is a side panel's alone: the corner's is kept clear of as the chrome along the top.
        Assert.DoesNotContain("data-ui-graph-side", aside, StringComparison.Ordinal);

        var button = html[html.LastIndexOf('<', toggle, StringComparison.Ordinal)..body];

        Assert.Contains("data-ui-collapse-toggle", button, StringComparison.Ordinal);
        Assert.Contains("aria-expanded=\"true\"", button, StringComparison.Ordinal);
        Assert.Contains("ui-graph__menu-panel-icon", button, StringComparison.Ordinal);
        Assert.Contains("ui-graph__menu-panel-chevron", button, StringComparison.Ordinal);
        Assert.True(html.IndexOf("graph:arrange", body, StringComparison.Ordinal) > body, $"No corner menu in the panel of {name}.");

        Match nameSpan = Span(button, "ui-graph__menu-panel-name");

        return (nameSpan.Groups["text"].Value, Span(button, "ui-graph__menu-panel-word").Groups["text"].Value, nameSpan.Value.Contains("data-ui-bind-sheet-name", StringComparison.Ordinal));
    }

    private static Match Span(string markup, string className)
    {
        Match span = Regex.Match(markup, $"<span[^>]*class=\"{className}\"[^>]*>(?<text>[^<]*)</span>");

        Assert.True(span.Success, $"No {className} in {markup}");
        return span;
    }

    private static Task<string> RenderAsync()
        => RenderedView.RenderRouteAsync<NamesWebStartup, NamesUIStartup>(Route, services: static services => _ = services.AddGraph());

    private sealed class NamesUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<NamesView, SheetNamesController>(Route);
    }

    private sealed class NamesWebStartup : WebStartupBase<NamesUIStartup>;

    private sealed class NamesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.sheet-names";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("named").SetSheetName("Orders"))
                .AddChild(new LayeredGraphComponent("unnamed"))
                .AddChild(new ProductionGraphComponent("bound").BindSheetName(nameof(SheetNamesController.Name)));
    }
}

internal sealed partial class SheetNamesController : UIControllerBase
{
    [RecursiveMember]
    public partial string Name { get; set; } = "Kitchen";
}
