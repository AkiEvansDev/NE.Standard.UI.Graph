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
/// A node canvas's <c>NodeCornerRadius</c> reaches its root as one variable a corner, which the stylesheet's node, head and chosen
/// ring read; unset, none, and the theme's card radius stands.
/// </summary>
public sealed partial class NodeCornerRadiusTests
{
    private const string Route = "/node-corners";

    [Fact]
    public async Task ASetRadiusIsWrittenOnTheRootACornerEach()
    {
        (var html, _) = await RenderAsync(null);

        Assert.Equal(["0px", "0px", "0px", "0px"], Corners(RenderedView.NamedTag(html, "square")));
        Assert.Equal(["12px", "12px", "0px", "0px"], Corners(RenderedView.NamedTag(html, "top")));
    }

    [Fact]
    public async Task AnUnsetRadiusWritesNoCorner()
    {
        (var html, _) = await RenderAsync(null);

        Assert.DoesNotContain("--ui-graph-node-corner", RenderedView.NamedTag(html, "plain"), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ABoundRadiusIsWrittenAndAPatchPicksEachCornerOutOfIt()
    {
        (var html, WebRenderMetadata metadata) = await RenderAsync(UICornerRadius.All(1, 2, 3, 4));
        var serialized = WebShellRenderer.SerializeMetadata(metadata);

        Assert.Equal(["1px", "2px", "3px", "4px"], Corners(RenderedView.NamedTag(html, "bound")));

        foreach (var converter in new[] { GraphConverters.TopLeftCornerCss, GraphConverters.TopRightCornerCss, GraphConverters.BottomRightCornerCss, GraphConverters.BottomLeftCornerCss })
            Assert.Contains($"\"{converter}\"", serialized, StringComparison.Ordinal);
    }

    /// <summary>The four corner variables of a canvas's opening tag, top-left first and clockwise.</summary>
    private static string[] Corners(string tag)
        =>
        [
            Variable(tag, NodesComponentRenderer.TopLeftCornerVariable),
            Variable(tag, NodesComponentRenderer.TopRightCornerVariable),
            Variable(tag, NodesComponentRenderer.BottomRightCornerVariable),
            Variable(tag, NodesComponentRenderer.BottomLeftCornerVariable)
        ];

    private static string Variable(string tag, string name)
    {
        var at = tag.IndexOf(name + ":", StringComparison.Ordinal);

        Assert.True(at >= 0, $"No {name} in {tag}");

        var start = at + name.Length + 1;
        var end = tag.IndexOfAny([';', '"'], start);

        return tag[start..end].Trim();
    }

    private static Task<(string Html, WebRenderMetadata Metadata)> RenderAsync(UICornerRadius? bound)
        => RenderedView.RenderRouteResultAsync<CornersWebStartup, CornersUIStartup>(Route, new NamedRenderValues(new Dictionary<string, object?> { [nameof(NodesComponent.NodeCornerRadius)] = bound }), static services => _ = services.AddGraph());

    private sealed class CornersUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<CornersView, CornersController>(Route);
    }

    private sealed class CornersWebStartup : WebStartupBase<CornersUIStartup>;

    private sealed partial class CornersController : UIControllerBase
    {
        [RecursiveMember]
        public partial UICornerRadius? Corners { get; set; }
    }

    private sealed class CornersView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.node-corners";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("square").SetNodeCornerRadius(UICornerRadius.Uniform(0)))
                .AddChild(new NodesComponent("top").SetNodeCornerRadius(UICornerRadius.Top(12)))
                .AddChild(new NodesComponent("plain"))
                .AddChild(new NodesComponent("bound").BindNodeCornerRadius(nameof(CornersController.Corners)));
    }
}
