using DemoApp.Graph;
using DemoApp.Graph.Web;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Logging;

WebApplicationBuilder builder = WebApplication.CreateBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddConsole();

#if DEBUG
builder.Logging.SetMinimumLevel(LogLevel.Debug);
#else
builder.Logging.SetMinimumLevel(LogLevel.Warning);
#endif

WebStartupBuilder.Configure<GraphWebStartup, GraphAppStartup>(builder.Services);

WebApplication app = builder.Build();

app.MapStandardUIWeb();

await app.RunAsync().ConfigureAwait(false);
