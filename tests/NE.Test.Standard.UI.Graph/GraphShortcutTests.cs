using System;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Abstractions.Navigation;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Actions;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Shell.Hosting;
using NE.Standard.UI.Shell.Navigation;
using NE.Standard.UI.Shell.Sessions;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Renderers.DI;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A canvas's own menu carries Save on Ctrl+S, which the canvas answers in its own focus: two canvases on one view are two of one
/// component and compile, while a control of the page claiming the same chord is still refused.
/// </summary>
public sealed class GraphShortcutTests
{
    private const string Route = "/graph-shortcuts";

    [Fact]
    public async Task TwoCanvasesOnOneViewCompile()
        => Assert.NotNull(await ResolveAsync<TwoCanvasesView>());

    [Fact]
    public async Task ACanvasAndAButtonOfTheSameChordAreRefused()
    {
        Exception exception = await Assert.ThrowsAnyAsync<Exception>(ResolveAsync<CanvasAndSaveButtonView>);

        Assert.Contains("'save'", MessagesOf(exception), StringComparison.Ordinal);
    }

    private static string MessagesOf(Exception? exception)
    {
        var messages = string.Empty;

        for (; exception is not null; exception = exception.InnerException)
            messages += exception.Message + "\n";

        return messages;
    }

    private static async Task<UIViewResolution> ResolveAsync<TView>()
        where TView : UIViewBase, IUIViewDefinition, new()
    {
        ServiceCollection services = new();

        _ = services.AddLogging();
        _ = services.AddStandardRenderers();
        _ = services.AddGraph();

        WebStartupBuilder.Configure<ShortcutsWebStartup<TView>, ShortcutsUIStartup<TView>>(services);

        using ServiceProvider provider = services.BuildServiceProvider(validateScopes: true);

        IUIHost host = provider.GetRequiredService<IUIHost>();
        UINavigationRequest navigation = new() { Route = Route };
        UserSessionInitData sessionInit = new() { ConnectionId = Guid.NewGuid().ToString("N"), ClientWindowId = "tab-1" };

        return await host.ResolveViewAsync(navigation, sessionInit, UIViewRequestPhase.Open, TestContext.Current.CancellationToken).ConfigureAwait(true);
    }

    private sealed class ShortcutsUIStartup<TView> : UIStartupBase
        where TView : UIViewBase, IUIViewDefinition, new()
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<TView, CatalogController>(Route);
    }

    private sealed class ShortcutsWebStartup<TView> : WebStartupBase<ShortcutsUIStartup<TView>>
        where TView : UIViewBase, IUIViewDefinition, new();

    private sealed class TwoCanvasesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.two-canvases";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("first"))
                .AddChild(new NodesComponent("second"));
    }

    private sealed class CanvasAndSaveButtonView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.canvas-and-save";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("canvas"))
                .AddChild(new ButtonComponent("save").SetTitle("Save").SetShortcut("Ctrl+S"));
    }
}
