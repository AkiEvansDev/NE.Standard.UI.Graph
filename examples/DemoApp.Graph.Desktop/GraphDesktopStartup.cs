using System;
using DemoApp.Graph.Web;
using Microsoft.Extensions.DependencyInjection;

namespace DemoApp.Graph.Desktop;

internal sealed class GraphDesktopStartup : DesktopStartupBase<GraphAppStartup>
{
    protected override void ConfigureHost(DesktopHostOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.WindowTitle = "NE.Standard — Graph";
        options.InitialWidth = 1400;
        options.InitialHeight = 880;
    }

    protected override void ConfigureServices(IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        GraphWebServices.Register(services);
    }
}
