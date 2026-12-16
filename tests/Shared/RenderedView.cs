using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Abstractions.Binding.Addresses;
using NE.Standard.UI.Abstractions.Interaction;
using NE.Standard.UI.Abstractions.Navigation;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Compiled.Views;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Shell.Controllers;
using NE.Standard.UI.Shell.Hosting;
using NE.Standard.UI.Shell.Navigation;
using NE.Standard.UI.Shell.Sessions;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Abstractions.Rendering;
using NE.Standard.UI.Web.Renderers.DI;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Shared;

/// <summary>A controller the rendered test views bind against; the render reads its values from the stub, never from here.</summary>
internal sealed partial class RenderedViewController : UIControllerBase
{
    [RecursiveMember]
    public partial string? Text { get; set; }

    [RecursiveMember]
    public partial string? Key { get; set; }

    [RecursiveMember]
    public partial UIValidationMessage? Validation { get; set; }

    /// <summary>A command a test view may hang an event on; a render never runs it.</summary>
    [UICommand]
    public void Act()
    {
    }
}

/// <summary>
/// Renders one view to the HTML a browser would get, with or without a session's values; linked into every test project that reads a
/// render, a package's own included.
/// </summary>
internal static class RenderedView
{
    public const string Route = "/rendered";

    public static async Task<string> RenderAsync<TView>(IWebRenderValues? values = null)
        where TView : UIViewBase, IUIViewDefinition, new()
        => (await RenderResultAsync<TView>(values).ConfigureAwait(true)).Html;

    /// <summary>The render against a controller of the test's own, for a view binding what <see cref="RenderedViewController"/> lacks.</summary>
    public static async Task<string> RenderAsync<TView, TController>(IWebRenderValues? values = null)
        where TView : UIViewBase, IUIViewDefinition, new()
        where TController : IUIController, IUIContextController
        => (await RenderResultAsync<TView, TController>(values).ConfigureAwait(true)).Html;

    public static Task<(string Html, WebRenderMetadata Metadata)> RenderResultAsync<TView>(IWebRenderValues? values = null)
        where TView : UIViewBase, IUIViewDefinition, new()
        => RenderResultAsync<TView, RenderedViewController>(values);

    public static Task<(string Html, WebRenderMetadata Metadata)> RenderResultAsync<TView, TController>(IWebRenderValues? values = null)
        where TView : UIViewBase, IUIViewDefinition, new()
        where TController : IUIController, IUIContextController
        => RenderRouteResultAsync<RenderedViewWebStartup<TView, TController>, RenderedViewUIStartup<TView, TController>>(Route, values);

    /// <summary>
    /// The render of <paramref name="route"/> through a startup pair of the test's own, for an application's options or a package's
    /// services (<paramref name="services"/>, registered ahead of the framework's, which only add what is missing).
    /// </summary>
    public static async Task<string> RenderRouteAsync<TWebStartup, TUIStartup>(string route = Route, IWebRenderValues? values = null, Action<IServiceCollection>? services = null)
        where TWebStartup : WebStartupBase<TUIStartup>, new()
        where TUIStartup : UIStartupBase, new()
        => (await RenderRouteResultAsync<TWebStartup, TUIStartup>(route, values, services).ConfigureAwait(true)).Html;

    /// <inheritdoc cref="RenderRouteAsync{TWebStartup, TUIStartup}"/>
    public static async Task<(string Html, WebRenderMetadata Metadata)> RenderRouteResultAsync<TWebStartup, TUIStartup>(string route = Route, IWebRenderValues? values = null, Action<IServiceCollection>? services = null)
        where TWebStartup : WebStartupBase<TUIStartup>, new()
        where TUIStartup : UIStartupBase, new()
    {
        using ServiceProvider provider = CreateProvider<TWebStartup, TUIStartup>(services);

        UIViewResolution resolution = await ResolveAsync(provider, route).ConfigureAwait(true);
        WebRenderResult render = provider.GetRequiredService<IWebViewRenderer>().Render(resolution, values);

        return (Write(render), render.Metadata);
    }

    /// <summary>The services a render runs on, for a test that reads more of them than the HTML: the standard renderers and a package's.</summary>
    public static ServiceProvider CreateProvider<TWebStartup, TUIStartup>(Action<IServiceCollection>? services = null)
        where TWebStartup : WebStartupBase<TUIStartup>, new()
        where TUIStartup : UIStartupBase, new()
    {
        ServiceCollection collection = new();

        _ = collection.AddLogging();
        _ = collection.AddStandardRenderers();
        services?.Invoke(collection);

        WebStartupBuilder.Configure<TWebStartup, TUIStartup>(collection);

        return collection.BuildServiceProvider(validateScopes: true);
    }

    /// <summary>The view at <paramref name="route"/> opened as a fresh tab of a session with no values of its own.</summary>
    public static Task<UIViewResolution> ResolveAsync(IServiceProvider provider, string route = Route)
    {
        ArgumentNullException.ThrowIfNull(provider);

        UINavigationRequest navigation = new() { Route = route };
        UserSessionInitData sessionInit = new() { ConnectionId = Guid.NewGuid().ToString("N"), ClientWindowId = "tab-1" };

        return provider.GetRequiredService<IUIHost>().ResolveViewAsync(navigation, sessionInit, UIViewRequestPhase.Open, TestContext.Current.CancellationToken);
    }

    /// <summary>The HTML a render writes.</summary>
    public static string Write(WebRenderResult render)
    {
        ArgumentNullException.ThrowIfNull(render);

        using StringWriter writer = new();

        render.Content.WriteTo(writer);

        return writer.ToString();
    }

    /// <summary>The view as compiled, for what the page's shell reads off it beside the render.</summary>
    public static Task<CompiledView> CompileAsync<TView>()
        where TView : UIViewBase, IUIViewDefinition, new()
        => CompileAsync<TView, RenderedViewController>();

    /// <summary>As <see cref="CompileAsync{TView}"/>, against a controller of the test's own.</summary>
    public static async Task<CompiledView> CompileAsync<TView, TController>()
        where TView : UIViewBase, IUIViewDefinition, new()
        where TController : IUIController, IUIContextController
    {
        using ServiceProvider provider = CreateProvider<RenderedViewWebStartup<TView, TController>, RenderedViewUIStartup<TView, TController>>();

        return (await ResolveAsync(provider).ConfigureAwait(true)).View;
    }

    /// <summary>The opening tag of the first element wearing <paramref name="className"/>, and everything after it.</summary>
    public static string From(string html, string className)
    {
        var start = html.IndexOf($"class=\"{className} ", StringComparison.Ordinal);

        if (start < 0)
            start = html.IndexOf($"class=\"{className}\"", StringComparison.Ordinal);

        Assert.True(start >= 0, $"No {className} in the render.");

        return html[html.LastIndexOf('<', start, StringComparison.Ordinal)..];
    }

    /// <summary>The opening tag of the element named <paramref name="name"/>.</summary>
    public static string NamedTag(string html, string name)
        => TagWith(html, $"data-ui-name=\"{name}\"");

    /// <summary>The opening tag of the first element carrying <paramref name="mark"/>.</summary>
    public static string TagWith(string html, string mark)
    {
        var at = html.IndexOf(mark, StringComparison.Ordinal);

        Assert.True(at >= 0, $"No element with {mark}.");

        return html[html.LastIndexOf('<', at, StringComparison.Ordinal)..(html.IndexOf('>', at, StringComparison.Ordinal) + 1)];
    }

    /// <summary>The first opening tag of <paramref name="html"/>.</summary>
    public static string FirstTag(string html)
        => html[..(html.IndexOf('>', StringComparison.Ordinal) + 1)];
}

internal sealed class RenderedViewUIStartup<TView, TController> : UIStartupBase
    where TView : UIViewBase, IUIViewDefinition, new()
    where TController : IUIController, IUIContextController
{
    protected override void ConfigureApplication(UIApplicationBuilder application)
        => application.Route<TView, TController>(RenderedView.Route);
}

internal sealed class RenderedViewWebStartup<TView, TController> : WebStartupBase<RenderedViewUIStartup<TView, TController>>
    where TView : UIViewBase, IUIViewDefinition, new()
    where TController : IUIController, IUIContextController;

/// <summary>Answers a session's value by property name, and a component's items by its authored id.</summary>
internal sealed class NamedRenderValues(IReadOnlyDictionary<string, object?>? values = null, IReadOnlyDictionary<int, IReadOnlyList<object?>>? items = null) : IWebRenderValues
{
    public bool TryGetValue(UIPropertyAddress address, out object? value)
    {
        value = null;

        return values is not null && values.TryGetValue(address.Property.Name, out value);
    }

    public bool TryGetItems(UIComponentAddress component, out IReadOnlyList<object?> result)
    {
        result = [];

        if (items is null || !items.TryGetValue(component.Id.Value, out IReadOnlyList<object?>? found))
            return false;

        result = found;
        return true;
    }
}
