using System;
using System.Threading.Tasks;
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

/// <summary>A canvas's parameters column holds its fields and the names that bring a node into view, so a link may not hold one.</summary>
public sealed class GraphLinkTests
{
    private const string Route = "/graph-link";

    [Fact]
    public async Task ALinkHoldingAParametersColumnIsRefused()
    {
        Exception exception = await Assert.ThrowsAnyAsync<Exception>(static () => RenderedView.RenderRouteAsync<LinkWebStartup, LinkUIStartup>(Route, services: static services => _ = services.AddGraph()));
        var messages = string.Empty;

        for (Exception? at = exception; at is not null; at = at.InnerException)
            messages += at.Message + "\n";

        Assert.Contains("'card' links to an address and holds 'column'", messages, StringComparison.Ordinal);
    }

    private sealed class LinkUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => _ = application.Route<LinkView, CatalogController>(Route);
    }

    private sealed class LinkWebStartup : WebStartupBase<LinkUIStartup>;

    private sealed class LinkView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.link";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new CardComponent("card").SetUrl("/sheets/1").SetContent(new NodesParametersComponent("column").SetCanvas("sheet")))
                .AddChild(new NodesComponent("sheet"));
    }
}
