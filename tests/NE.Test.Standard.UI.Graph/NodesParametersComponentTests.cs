using System;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using NE.Standard.UI.Abstractions.Styling;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A node canvas's parameters in a component of their own beside it: the column names the canvas by the id the page finds it by,
/// carries its title, list and empty line, and the canvas itself carries no panel of parameters.
/// </summary>
public sealed partial class NodesParametersComponentTests
{
    private const string Route = "/parameters";

    [Fact]
    public async Task TheColumnNamesItsCanvasByThePagesId()
    {
        var html = await RenderAsync();
        var canvasId = ComponentIdRegex().Match(RenderedView.TagWith(html, "data-ui-name=\"sheet\"")).Groups["id"].Value;
        var column = RenderedView.TagWith(html, "data-ui-name=\"column\"");

        Assert.NotEmpty(canvasId);
        Assert.Contains($"{NodesParametersComponentRenderer.TargetAttribute}=\"{canvasId}\"", column, StringComparison.Ordinal);
        Assert.StartsWith("<section", column, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AColumnWithNoCanvasNamesNoneAndInvalidCanvasTargetsFailCompilation()
    {
        var html = await RenderAsync();

        Assert.DoesNotContain(NodesParametersComponentRenderer.TargetAttribute, RenderedView.TagWith(html, "data-ui-name=\"loose\""), StringComparison.Ordinal);

        NodesComponent typed = new("typed-sheet");
        Assert.Equal("typed-sheet", new NodesParametersComponent().SetCanvas(typed).Canvas);

        InvalidOperationException missing = await Assert.ThrowsAsync<InvalidOperationException>(
            static () => RenderedView.RenderRouteAsync<StrayParametersWebStartup, StrayParametersUIStartup>(Route, services: static services => _ = services.AddGraph()));
        Assert.Contains("nowhere", missing.Message, StringComparison.Ordinal);

        InvalidOperationException wrongType = await Assert.ThrowsAsync<InvalidOperationException>(
            static () => RenderedView.RenderRouteAsync<WrongCanvasWebStartup, WrongCanvasUIStartup>(Route, services: static services => _ = services.AddGraph()));
        Assert.Contains(LayeredGraphComponent.ComponentTypeKey, wrongType.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheColumnCarriesItsTitleListAndEmptyLine()
    {
        var html = await RenderAsync();
        var at = html.IndexOf("data-ui-name=\"column\"", StringComparison.Ordinal);
        var column = html[at..html.IndexOf("</section>", at, StringComparison.Ordinal)];

        Assert.Contains("ui-graph-parameters__title ui-text-type--subtitle", column, StringComparison.Ordinal);
        Assert.Contains("data-ui-graph-parameters-list", column, StringComparison.Ordinal);
        Assert.Contains("ui-graph__parameters-empty", column, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheCanvasCarriesNoPanelOfParameters()
    {
        var html = await RenderAsync();

        Assert.DoesNotContain("data-ui-graph-parameters-panel", html, StringComparison.Ordinal);
        Assert.DoesNotContain("data-ui-graph-parameters=", RenderedView.TagWith(html, "data-ui-name=\"sheet\""), StringComparison.Ordinal);
        Assert.DoesNotContain("ui-graph__lead", html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheColumnRendersAuthoredSurfaceAndBorderChrome()
    {
        var html = await RenderAsync();
        var plain = RenderedView.TagWith(html, "data-ui-name=\"column\"");
        var styled = RenderedView.TagWith(html, "data-ui-name=\"styled\"");

        Assert.DoesNotContain("--ui-border-", plain, StringComparison.Ordinal);
        Assert.DoesNotContain("--ui-padding", plain, StringComparison.Ordinal);
        Assert.DoesNotContain("--ui-surface-color", plain, StringComparison.Ordinal);

        Assert.Contains("ui-border--left", styled, StringComparison.Ordinal);
        Assert.Contains("--ui-border-thickness: 0px 0px 0px 1px", styled, StringComparison.Ordinal);
        Assert.Contains("--ui-border-radius: 0px", styled, StringComparison.Ordinal);
        Assert.Contains("border-color: var(--ui-color-border)", styled, StringComparison.Ordinal);
        Assert.Contains("--ui-padding: 16px", styled, StringComparison.Ordinal);
        Assert.Contains("--ui-surface-color: var(--ui-color-background)", styled, StringComparison.Ordinal);
    }

    private static Task<string> RenderAsync()
        => RenderedView.RenderRouteAsync<ParametersWebStartup, ParametersUIStartup>(Route, services: static services => _ = services.AddGraph());

    [GeneratedRegex("data-ui-id=\"(?<id>[0-9]+)\"")]
    private static partial Regex ComponentIdRegex();

    private sealed class ParametersUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<ParametersView, CatalogController>(Route);
    }

    private sealed class ParametersWebStartup : WebStartupBase<ParametersUIStartup>;

    // The column stands before the canvas: it names it all the same.
    private sealed class ParametersView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.parameters";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesParametersComponent("column").SetCanvas("sheet"))
                .AddChild(new NodesComponent("sheet"))
                .AddChild(new NodesParametersComponent("loose"))
                .AddChild(new NodesParametersComponent("styled")
                    .SetCanvas("sheet")
                    .SetPadding(UIThickness.Uniform(16))
                    .SetBackground(UIThemeColor.Background)
                    .SetBorderThickness(UIThickness.All(1, 0, 0, 0))
                    .SetBorderRadius(UICornerRadius.Uniform(0))
                    .SetBorderColor(UIThemeColor.Border));
    }

    private sealed class StrayParametersUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<StrayParametersView, CatalogController>(Route);
    }

    private sealed class StrayParametersWebStartup : WebStartupBase<StrayParametersUIStartup>;

    private sealed class StrayParametersView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.parameters.stray";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesParametersComponent("stray").SetCanvas("nowhere"));
    }

    private sealed class WrongCanvasUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<WrongCanvasView, CatalogController>(Route);
    }

    private sealed class WrongCanvasWebStartup : WebStartupBase<WrongCanvasUIStartup>;

    private sealed class WrongCanvasView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.parameters.wrong";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new LayeredGraphComponent("layered"))
                .AddChild(new NodesParametersComponent("wrong").SetCanvas("layered"));
    }
}
