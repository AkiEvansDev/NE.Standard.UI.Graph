using System;
using System.IO;
using DemoApp.Graph.Planner;
using Microsoft.Extensions.DependencyInjection;

namespace DemoApp.Graph;

public sealed class GraphAppStartup : UIStartupBase
{
    /// <summary>Where the planner's database lives: shared under <c>DemoApp.Graph/data/</c> in the repository, else beside the host.</summary>
    public static string DataDirectory { get; } = ResolveDataDirectory();

    private static string ResolveDataDirectory()
    {
        DirectoryInfo? directory = new(AppContext.BaseDirectory);

        while (directory is not null)
        {
            var shared = Path.Combine(directory.FullName, "DemoApp.Graph");

            if (File.Exists(Path.Combine(shared, "DemoApp.Graph.csproj")))
                return Path.Combine(shared, "data");

            directory = directory.Parent;
        }

        return Path.Combine(AppContext.BaseDirectory, "data");
    }

    protected override void ConfigureServices(IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        _ = services.AddSingleton(new PlannerDatabase(DataDirectory));
        _ = services.AddSingleton<PlannerStore>();
        _ = services.AddSingleton<PlannerPictures>();

        // The resources' pictures are the one content this demo serves, so the planner's store is the application's provider.
        _ = services.AddSingleton<IUIContentProvider>(static provider => provider.GetRequiredService<PlannerPictures>());
    }

    protected override void ConfigureApplication(UIApplicationBuilder application)
    {
        ArgumentNullException.ThrowIfNull(application);

        // A page is read fresh each time it is opened: the builds must see the resources as the other page last wrote them, and a
        // runtime kept for the window would show them as they were.
        _ = application.ConfigurePersistence(static persistence => persistence.Lifetime = UIRuntimeLifetime.PerPage);

        _ = application.AddLocalizationSource(PlannerDemoWords.Build());

        // The framework's and its packages' own words in the demo's other languages, as they ship.
        _ = application.AddFrameworkWords("zh-Hans");

        // Only a string starting "planner." is a key: every other string on a translatable property — a resource's, a build's or a
        // module's name — is content, so the missing-word report in Development names only words the demo has not translated.
        _ = application.ConfigureLocalization(options => options.KeyPrefixes.Add(PlannerDemoWords.KeyPrefix));

        // The focus ring in the brand's primary colour, as on every demo: the framework's default purple read 2.3:1 on the dark page.
        _ = application.ConfigureTheme(theme => theme
            .ConfigureLightPalette(static palette => palette with { FocusRing = palette.Primary })
            .ConfigureDarkPalette(static palette => palette with { FocusRing = palette.Primary }));

        _ = application.Route<ResourcesView, ResourcesController>(GraphDemoView.ResourcesRoute);
        _ = application.Route<BuildsView, BuildsController>(GraphDemoView.BuildsRoute);
        _ = application.Route<GraphView, DependenciesController>(GraphDemoView.GraphRoute);
        _ = application.Route<ConstructorView, ConstructorController>(GraphDemoView.ConstructorRoute);
    }
}
