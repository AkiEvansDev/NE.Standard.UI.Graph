using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Abstractions.Identity;
using NE.Standard.UI.Abstractions.Navigation;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Compiled.Models;
using NE.Standard.UI.Compiled.Views;
using NE.Standard.UI.Components.BuiltIns.Models;
using NE.Standard.UI.Components.BuiltIns.Navigation;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Primitives.Styling;
using NE.Standard.UI.Shell.Commands;
using NE.Standard.UI.Shell.Hosting;
using NE.Standard.UI.Shell.Runtime;
using NE.Standard.UI.Shell.Sessions;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Testing;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

internal sealed class MenuEntryController : UIControllerBase
{
    public List<string> Ran { get; } = [];

    [UICommand]
    internal void Entry(string key, string kind, string target)
        => Ran.Add($"{key} {kind} {target}");
}

/// <summary>
/// A node canvas whose corner menu carries Run, whose sheet menu carries Paste and whose node menu carries Open, a disabled Locked, a hidden Secret and Share's Mail
/// under it; one command hears every pick, with what its menu was opened on.
/// </summary>
internal sealed class MenuEntryView : UIViewBase, IUIViewDefinition
{
    public static string ViewKey => "test.graph.menu-entries";

    protected override IVisualComponent CreateContent()
        => new NodesComponent("sheet")
            .AddMenuEntries(new MenuItem { Id = "run", Title = "Run" })
            .AddContextMenuEntries(new MenuItem { Id = "paste", Title = "Paste" })
            .AddNodeMenuEntries(
                new MenuItem { Id = "open", Title = "Open" },
                new MenuItem { Id = "locked", Title = "Locked", Enabled = false },
                new MenuItem { Id = "secret", Title = "Secret", Visibility = UIVisibility.Collapsed },
                CreateShare()
            )
            .OnMenuEntry(nameof(MenuEntryController.Entry), UIGraphArguments.Entry("key"), UIGraphArguments.TargetKind("kind"), UIGraphArguments.Target("target"));

    private static MenuItem CreateShare()
    {
        MenuItem share = new() { Id = "share", Title = "Share" };

        share.Items.Add(new MenuItem { Id = "share-mail", Title = "Mail" });

        return share;
    }
}

/// <summary>
/// An application's entry of a canvas's menu is that menu's own: its pick is raised on the entry, so the server runs the command only
/// for an entry the menu holds, enabled and shown, and names what the menu was opened on by the menu it stands in.
/// </summary>
public sealed class GraphMenuEntryGateTests
{
    private const string Route = "/menu-entries";

    [Fact]
    public async Task AnEntryTheMenuDoesNotHoldDisabledOrHiddenDoesNotRun()
    {
        await using UITestApp app = UITestApp.Create<MenuEntryUIStartup>();
        (IUIHost host, RuntimeResolution resolution) = await AttachAsync(app);
        MenuEntryController controller = Assert.IsType<MenuEntryController>(resolution.Runtime!.Controller);

        foreach (var key in new[] { "forged", "locked", "secret" })
            Assert.True((await RaiseAsync(host, resolution, EntryRoot(resolution.ViewResolution.View, UIGraphMenus.Node), key, "n1")).Refused, key);

        // Run stands in the corner menu, not the node's.
        Assert.True((await RaiseAsync(host, resolution, EntryRoot(resolution.ViewResolution.View, UIGraphMenus.Node), "run", "n1")).Refused);
        Assert.Empty(controller.Ran);
    }

    /// <summary>An entry another of the menu's templates draws — a group opening others, the colour's select — is no plain entry's pick.</summary>
    [Fact]
    public async Task AGroupOrASelectNamedOnThePlainEntrysTemplateDoesNotRun()
    {
        await using UITestApp app = UITestApp.Create<MenuEntryUIStartup>();
        (IUIHost host, RuntimeResolution resolution) = await AttachAsync(app);
        MenuEntryController controller = Assert.IsType<MenuEntryController>(resolution.Runtime!.Controller);

        foreach (var key in new[] { "share", UIGraphCommands.Color })
            Assert.True((await RaiseAsync(host, resolution, EntryRoot(resolution.ViewResolution.View, UIGraphMenus.Node), key, "n1")).Refused, key);

        Assert.Empty(controller.Ran);
    }

    [Fact]
    public async Task AnEntryTheMenuOffersRunsWithWhatItWasOpenedOn()
    {
        await using UITestApp app = UITestApp.Create<MenuEntryUIStartup>();
        (IUIHost host, RuntimeResolution resolution) = await AttachAsync(app);
        MenuEntryController controller = Assert.IsType<MenuEntryController>(resolution.Runtime!.Controller);
        CompiledView view = resolution.ViewResolution.View;

        Assert.True((await RaiseAsync(host, resolution, EntryRoot(view, UIGraphMenus.Node), "open", "n1")).Command.Success);
        Assert.True((await RaiseAsync(host, resolution, EntryRoot(view, UIGraphMenus.Main), "run", "")).Command.Success);
        Assert.True((await RaiseAsync(host, resolution, SheetEntryRoot(view), "paste", "")).Command.Success);
        Assert.True((await RaiseAsync(host, resolution, SubEntryRoot(view, UIGraphMenus.Node), "share", "share-mail", "n2")).Command.Success);

        Assert.Equal(["open node n1", "run canvas ", "paste canvas ", "share-mail node n2"], controller.Ran);
    }

    /// <summary>A literal command's pick is the menu's own too: the canvas itself raises no menu event, every menu's entries do.</summary>
    [Fact]
    public void ALiteralCommandStandsOnEveryMenusEntriesAndNotOnTheCanvas()
    {
        NodesComponent canvas = new NodesComponent("nodes").OnMenuEntryLiteral("Duplicate", new KeyValuePair<string, object?>("sheet", "main"));

        Assert.DoesNotContain(canvas.Events, static candidate => candidate.Name == GraphEvents.MenuEntry);

        foreach (MenuComponent menu in new[] { canvas.Menu, canvas.CanvasMenu, canvas.NodeMenu, canvas.GroupMenu, canvas.EdgeMenu })
            Assert.Contains(((ITemplatedComponent)menu).Templates.Values.SelectMany(static template => template.Events), static candidate => candidate.Name == GraphEvents.MenuEntry);
    }

    /// <summary>
    /// The row the client raises a pick from, as the renderer writes it: the keyed row, and right in it the entry's own component
    /// element, the template root by its id, which the canvas raises the event on (`menu-entry.test.ts` builds the same).
    /// </summary>
    [Fact]
    public async Task AnEntrysRowHoldsTheEntrysOwnComponentElement()
    {
        var html = await RenderedView.RenderRouteAsync<MenuEntryWebStartup, MenuEntryUIStartup>(Route, services: static services => _ = services.AddGraph());

        Assert.Matches("<div class=\"ui-menu__item\" data-ui-key=\"open\"><a class=\"ui-menu-item [^>]*data-ui-id=\"\\d+\"", html);
    }

    private static async Task<(IUIHost Host, RuntimeResolution Resolution)> AttachAsync(UITestApp app)
    {
        IUIHost host = app.Services.GetRequiredService<IUIHost>();
        UIViewResolution view = await host.ResolveViewAsync(
            new UINavigationRequest { Route = Route },
            new UserSessionInitData { ConnectionId = "menu-page", ClientWindowId = "menu-window" },
            cancellationToken: TestContext.Current.CancellationToken
        ).ConfigureAwait(false);
        RuntimeResolution resolution = await host.AttachRuntimeAsync(view, new UIInstance { Id = "menu-page", WindowId = "menu-window", Navigation = view.Navigation }, TestContext.Current.CancellationToken).ConfigureAwait(false);

        return (host, resolution);
    }

    /// <summary>A pick as the canvas raises it: on the entry, its keys and then the id of what the menu was opened on.</summary>
    private static Task<UICommandExecutionResult> RaiseAsync(IUIHost host, RuntimeResolution resolution, UIComponentId root, params object?[] dynamicParameters)
    {
        CompiledUIEvent pick = resolution.ViewResolution.View.Events.All.Single(candidate => candidate.Address.ComponentId == root && candidate.Address.EventName == GraphEvents.MenuEntry);

        return host.ProcessEventAsync(resolution.Handle, new UICommandRequest { EventId = pick.Id, DynamicParameters = dynamicParameters }, TestContext.Current.CancellationToken);
    }

    /// <summary>The root of the template a menu's plain entries are drawn by.</summary>
    private static UIComponentId EntryRoot(CompiledView view, string menu)
        => view.Graph.GetRequiredSlot(MenuOf(view, menu), UIComponentSlotKind.Template).RootComponentId;

    private static UIComponentId MenuOf(CompiledView view, string menu)
        => view.Graph.GetRequiredSlot(view.Graph.GetRequiredComponentId("sheet"), UIComponentSlotKind.Region, menu).RootComponentId;

    /// <summary>The root of the template the sheet's own menu — the canvas's context menu — draws its plain entries by.</summary>
    private static UIComponentId SheetEntryRoot(CompiledView view)
    {
        UIComponentId menu = view.Graph.GetRequiredSlot(view.Graph.GetRequiredComponentId("sheet"), UIComponentSlotKind.ContextMenu).RootComponentId;

        return view.Graph.GetRequiredSlot(menu, UIComponentSlotKind.Template).RootComponentId;
    }

    /// <summary>The root of the template an entry's sub-entries are drawn by, in the menu its sub-entries are shown through.</summary>
    private static UIComponentId SubEntryRoot(CompiledView view, string menu)
    {
        UIComponentId nested = view.Graph.GetRequiredSlot(MenuOf(view, menu), UIComponentSlotKind.TemplateVariant, MenuComponent.SubmenuTemplateKey).RootComponentId;

        return view.Graph.GetRequiredSlot(nested, UIComponentSlotKind.Template).RootComponentId;
    }

    private sealed class MenuEntryUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<MenuEntryView, MenuEntryController>(Route);
    }

    private sealed class MenuEntryWebStartup : WebStartupBase<MenuEntryUIStartup>;
}
