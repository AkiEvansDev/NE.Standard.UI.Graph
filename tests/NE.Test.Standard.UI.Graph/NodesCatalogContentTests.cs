using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Sessions;
using NE.Standard.UI.Shell.Hosting;
using NE.Standard.UI.Shell.Localization;
using NE.Standard.UI.Shell.Sessions;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Abstractions.Rendering;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A node catalogue's text is the application's content, like a node's own name: shown as written in every language, never looked
/// up and never reported missing, with or without key prefixes; only the canvas's own chrome is words.
/// </summary>
public sealed class NodesCatalogContentTests
{
    private const string Route = "/nodes";
    private const string ChineseAddNode = "添加节点";

    private static readonly Dictionary<string, string> Chinese = new(StringComparer.Ordinal)
    {
        [GraphStrings.AddNode] = ChineseAddNode,
        ["Weigh"] = "称重",
        ["Kitchen"] = "厨房",
        ["Amount"] = "数量",
        ["grams"] = "克",
        ["Quick run"] = "快速",
        ["Weight"] = "重量"
    };

    // Every text the catalogue carries; the second language has words for some of them, as if they were keys.
    private static readonly string[] CatalogueTexts = ["Weigh", "Kitchen", "Weighs what it is given.", "Amount", "grams", "Pace", "Quick run", "Careful", "Weight"];

    internal enum Pace
    {
        [Description("Quick run")]
        Fast,
        Careful
    }

    [GraphNode(Key = "test.weigh", Category = "Kitchen", Title = "Weigh", Description = "Weighs what it is given.")]
    internal sealed class WeighNode
    {
        [GraphInput(Title = "Amount", Unit = "grams")]
        public double Amount { get; set; }

        [GraphInput(Title = "Pace")]
        public Pace Pace { get; set; }

        [GraphOutput(Title = "Weight")]
        public double Weight { get; set; }
    }

    [Fact]
    public async Task ACataloguesTextIsShownAsWrittenAndNotRecordedAsMissingInAnotherLanguage()
    {
        (var html, WebRenderMetadata metadata, IReadOnlyList<UIMissingWord> missing) = await RenderAsync();

        // The page is in the second language: the canvas's own words are.
        Assert.Contains(ChineseAddNode, html, StringComparison.Ordinal);

        foreach (var text in CatalogueTexts)
        {
            Assert.DoesNotContain(missing, word => string.Equals(word.Key, text, StringComparison.Ordinal));

            if (Chinese.TryGetValue(text, out var translated))
                Assert.DoesNotContain(translated, html, StringComparison.Ordinal);
        }

        Assert.Contains("&quot;title&quot;:&quot;Weigh&quot;", html, StringComparison.Ordinal);
        Assert.Contains("&quot;title&quot;:&quot;Amount&quot;", html, StringComparison.Ordinal);
        Assert.Contains("&quot;unit&quot;:&quot;grams&quot;", html, StringComparison.Ordinal);
        Assert.Contains("&quot;caption&quot;:{&quot;text&quot;:&quot;Quick run&quot;}", html, StringComparison.Ordinal);
        Assert.Contains("data-ui-into-enabled", RenderedView.TagWith(html, "ui-number-input"), StringComparison.Ordinal);
        Assert.Contains("data-ui-into-title", html, StringComparison.Ordinal);
        Assert.Contains("data-ui-into-suffix-text", html, StringComparison.Ordinal);

        // Every exposed text property on canonical editor templates carries Content = true so client properties.set never looks up catalogue words.
        HashSet<string> textPropertyIds =
        [
            .. metadata.PropertyDefinitions
                .Where(static definition => definition.PropertyName is "Title" or "AccessibleName" or "Placeholder" or "SuffixText")
                .Select(static definition => definition.PropertyId)
        ];
        List<WebRenderPropertyMetadata> exposedTextProperties = [.. metadata.ExposedProperties.Where(exposed => textPropertyIds.Contains(exposed.PropertyId))];

        Assert.NotEmpty(exposedTextProperties);
        Assert.All(exposedTextProperties, static exposed => Assert.True(exposed.Content, $"Exposed property '{exposed.ComponentId.Value}:{exposed.PropertyId}' must be marked AsContent."));
    }

    private static async Task<(string Html, WebRenderMetadata Metadata, IReadOnlyList<UIMissingWord> Missing)> RenderAsync()
    {
        using ServiceProvider provider = RenderedView.CreateProvider<CatalogWebStartup, CatalogUIStartup>(static services =>
        {
            _ = services.AddGraph();
            _ = services.AddSingleton<IUserSessionResolver, ChineseSessionResolver>();
        });

        UIViewResolution resolution = await RenderedView.ResolveAsync(provider, Route).ConfigureAwait(true);
        WebRenderResult result = provider.GetRequiredService<IWebViewRenderer>().Render(resolution, null);
        var html = RenderedView.Write(result);
        IUIMissingWords words = provider.GetRequiredService<UIApplication>().MissingWords ?? throw new InvalidOperationException("Missing words are not collected.");

        return (html, result.Metadata, words.Snapshot().ToList());
    }

    /// <summary>English and a second language, no key prefixes, and missing words collected: every string may be a key.</summary>
    private sealed class CatalogUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
        {
            _ = application.AddLocalizationSource(new Dictionary<string, IReadOnlyDictionary<string, string>>(StringComparer.Ordinal) { ["zh-Hans"] = Chinese });
            _ = application.ConfigureLocalization(options => options.ReportMissingWords = true);
            _ = application.Route<CatalogView, CatalogController>(Route);
        }
    }

    private sealed class CatalogWebStartup : WebStartupBase<CatalogUIStartup>;

    /// <summary>Every visitor reads the page in the second language.</summary>
    private sealed class ChineseSessionResolver : UserSessionResolverBase
    {
        protected override Task<UserSessionContext> ResolveCoreAsync(UserSessionInitData initData, CancellationToken cancellationToken)
            => Task.FromResult(Anonymous(initData, "zh-Hans"));
    }

    private sealed class CatalogView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.catalog";

        protected override IVisualComponent CreateContent()
            => new NodesComponent("nodes").SetCatalog(typeof(WeighNode));
    }
}

/// <summary>The controller the catalogue's test view renders against; it holds nothing.</summary>
internal sealed class CatalogController : UIControllerBase;
