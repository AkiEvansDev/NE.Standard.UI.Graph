using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using NE.Standard.UI.Abstractions.Styling;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Abstractions.Rendering;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Hosting;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// Every canvas (<see cref="NodesComponent"/>, <see cref="LayeredGraphComponent"/>, <see cref="ProductionGraphComponent"/>) renders
/// <see cref="IBorderedComponent"/> onto <c>.ui-graph__viewport</c>, keeping <c>NodeCornerRadius</c> separate on
/// the root for the sheet's nodes.
/// </summary>
public sealed partial class GraphBorderTests
{
    private const string Route = "/graph-borders";

    [Fact]
    public async Task PlainCanvasLeavesTheStylesheetsDefaultFrameUnwritten()
    {
        (var html, _) = await RenderAsync();
        var viewport = ViewportTag(html, "plain");

        Assert.DoesNotContain("--ui-border-", viewport, StringComparison.Ordinal);
        Assert.DoesNotContain("ui-border--", viewport, StringComparison.Ordinal);
        Assert.DoesNotContain("border-color", viewport, StringComparison.Ordinal);
    }

    [Fact]
    public async Task BottomOnlyAndEdgelessCanvasesMarkTheirViewportAndNotTheirRoot()
    {
        (var html, _) = await RenderAsync();
        var bottomRoot = RenderedView.NamedTag(html, "bottom-line");
        var bottomViewport = ViewportTag(html, "bottom-line");
        var edgelessViewport = ViewportTag(html, "edgeless");
        var productionViewport = ViewportTag(html, "tiered-production");

        Assert.DoesNotContain("--ui-border-", bottomRoot, StringComparison.Ordinal);
        Assert.DoesNotContain("ui-border--", bottomRoot, StringComparison.Ordinal);
        Assert.Contains("ui-border--bottom", bottomViewport, StringComparison.Ordinal);
        Assert.Contains("data-ui-has-border", bottomViewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-thickness: 0px 0px 1px 0px", bottomViewport, StringComparison.Ordinal);

        Assert.Contains("ui-border--none", edgelessViewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-thickness: 0px", edgelessViewport, StringComparison.Ordinal);

        Assert.Contains("--ui-border-thickness: 0px", productionViewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-thickness-md: 2px", productionViewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-radius: 0px", productionViewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-radius-md: 8px", productionViewport, StringComparison.Ordinal);
        Assert.Contains("border-color: var(--ui-color-primary)", productionViewport, StringComparison.Ordinal);
    }

    [Fact]
    public async Task BoundCanvasBorderTargetsTheViewportWhileNodeCornerRadiusStaysOnTheRoot()
    {
        (var html, WebRenderMetadata metadata) = await RenderAsync(
            thickness: UIResponsive<UIThickness>.Create(UIThickness.All(0, 0, 0, 1)),
            radius: UIResponsive<UICornerRadius>.Create(UICornerRadius.Uniform(0)),
            color: UIThemeColor.Border);
        var root = RenderedView.NamedTag(html, "bound");
        var viewport = ViewportTag(html, "bound");
        var serialized = WebShellRenderer.SerializeMetadata(metadata);

        Assert.Contains($"{NodesComponentRenderer.TopLeftCornerVariable}: 4px", root, StringComparison.Ordinal);
        Assert.DoesNotContain("--ui-border-", root, StringComparison.Ordinal);
        Assert.DoesNotContain("data-ui-bind-border-", root, StringComparison.Ordinal);
        Assert.Contains("ui-border--bottom", viewport, StringComparison.Ordinal);
        Assert.Contains("--ui-border-radius: 0px", viewport, StringComparison.Ordinal);
        Assert.Contains("border-color: var(--ui-color-border)", viewport, StringComparison.Ordinal);
        Assert.Contains("data-ui-bind-border-thickness", viewport, StringComparison.Ordinal);
        Assert.Contains("data-ui-bind-border-radius", viewport, StringComparison.Ordinal);
        Assert.Contains("data-ui-bind-border-color", viewport, StringComparison.Ordinal);
        Assert.Contains($"\"{WebDomConverters.BorderEdgeClass}\"", serialized, StringComparison.Ordinal);
    }

    private static string ViewportTag(string html, string canvasName)
    {
        var rootAt = html.IndexOf($"data-ui-name=\"{canvasName}\"", StringComparison.Ordinal);
        Assert.True(rootAt >= 0, $"No canvas named '{canvasName}'.");

        return RenderedView.TagWith(html[rootAt..], "class=\"ui-graph__viewport");
    }

    private static Task<(string Html, WebRenderMetadata Metadata)> RenderAsync(
        UIResponsive<UIThickness>? thickness = null,
        UIResponsive<UICornerRadius>? radius = null,
        UIThemeColor? color = null)
        => RenderedView.RenderRouteResultAsync<BorderWebStartup, BorderUIStartup>(
            Route,
            new NamedRenderValues(new Dictionary<string, object?>
            {
                [nameof(IBorderedComponent.BorderThickness)] = thickness,
                [nameof(IBorderedComponent.BorderRadius)] = radius,
                [nameof(IBorderedComponent.BorderColor)] = color
            }),
            static services => _ = services.AddGraph());

    private sealed class BorderUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<BorderView, BorderController>(Route);
    }

    private sealed class BorderWebStartup : WebStartupBase<BorderUIStartup>;

    private sealed partial class BorderController : UIControllerBase
    {
        [RecursiveMember]
        public partial UIResponsive<UIThickness>? Thickness { get; set; }

        [RecursiveMember]
        public partial UIResponsive<UICornerRadius>? Radius { get; set; }

        [RecursiveMember]
        public partial UIThemeColor? Color { get; set; }
    }

    private sealed class BorderView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.borders";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("plain"))
                .AddChild(new NodesComponent("bottom-line").SetBorderThickness(UIThickness.All(0, 0, 0, 1)))
                .AddChild(new LayeredGraphComponent("edgeless").SetBorderThickness(UIThickness.Uniform(0)))
                .AddChild(new ProductionGraphComponent("tiered-production")
                    .SetBorderThickness(UIThickness.Uniform(0), md: UIThickness.Uniform(2))
                    .SetBorderRadius(UICornerRadius.Uniform(0), md: UICornerRadius.Uniform(8))
                    .SetBorderColor(UIThemeColor.Primary))
                .AddChild(new NodesComponent("bound")
                    .SetNodeCornerRadius(UICornerRadius.Uniform(4))
                    .BindBorderThickness<BorderController>(static c => c.Thickness)
                    .BindBorderRadius<BorderController>(static c => c.Radius)
                    .BindBorderColor<BorderController>(static c => c.Color));
    }
}
