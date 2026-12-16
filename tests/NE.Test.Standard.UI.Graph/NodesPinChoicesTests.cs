using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using NE.Standard.UI.Abstractions.Items;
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
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// Runtime pin choices on <see cref="NodesComponent"/>: <see cref="GraphInputAttribute.ChoicesKey"/> compiles <c>SelectComponent</c>
/// templates with item-template bindings registered in metadata, turns on <c>ShowClearButton</c> for optional empty-default choices,
/// and <c>SetPinChoices</c> / <c>BindPinChoices</c> write the runtime dictionary onto the canvas root.
/// </summary>
public sealed partial class NodesPinChoicesTests
{
    private const string Route = "/pin-choices";

    internal enum ThinkingLevel
    {
        Balanced,
        Deep
    }

    [GraphNode(Key = "dynamic-prompt")]
    internal sealed class DynamicPromptNode
    {
        [GraphInput(ChoicesKey = "models", Placeholder = "Active model")]
        public string Model { get; set; } = string.Empty;

        [GraphInput(ChoicesKey = "models", Required = true)]
        public string RequiredModel { get; set; } = string.Empty;

        [GraphInput(ChoicesKey = "tags")]
        public string[] Tags { get; set; } = [];

        [GraphInput(ChoicesKey = "ports")]
        public int[] Ports { get; set; } = [];

        [GraphInput]
        public ThinkingLevel Thinking { get; set; } = ThinkingLevel.Balanced;

        [GraphInput]
        public ThinkingLevel? OptionalThinking { get; set; }
    }

    [Fact]
    public async Task ChoicesKeyAndBindCatalogCompileCanonicalTemplatesAndRegisterMetadataBindings()
    {
        NamedRenderValues values = new(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(NodesComponent.PinChoices)] = new Dictionary<string, IReadOnlyList<UIChoice>>(StringComparer.Ordinal)
            {
                ["models"] = [new UIChoice("claude", "Claude 4")],
                ["tags"] = [new UIChoice("fast", "Fast")],
                ["ports"] = [new UIChoice("443", "HTTPS")]
            },
            [nameof(NodesComponent.Catalog)] = UINodeCatalog.FromTypes(typeof(DynamicPromptNode))
        });

        (var html, WebRenderMetadata metadata) = await RenderedView.RenderRouteResultAsync<PinChoicesWebStartup, PinChoicesUIStartup>(Route, values, static services => _ = services.AddGraph());

        var boundCanvas = RenderedView.TagWith(html, "data-ui-name=\"bound\"");
        var staticCanvas = RenderedView.TagWith(html, "data-ui-name=\"static\"");
        var emptyCanvas = RenderedView.TagWith(html, "data-ui-name=\"empty\"");
        var runtimeCatalogCanvas = RenderedView.TagWith(html, "data-ui-name=\"runtime-catalog\"");

        Assert.Contains(NodesComponentRenderer.PinChoicesAttribute, boundCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;models&quot;:[{&quot;value&quot;:&quot;claude&quot;", boundCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;choicesKey&quot;:&quot;models&quot;", boundCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;choicesKey&quot;:&quot;tags&quot;", boundCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;placeholder&quot;:&quot;Active model&quot;", boundCanvas, StringComparison.Ordinal);

        Assert.Contains(NodesComponentRenderer.PinChoicesAttribute, staticCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;models&quot;:[{&quot;value&quot;:&quot;gemini&quot;", staticCanvas, StringComparison.Ordinal);

        Assert.DoesNotContain(NodesComponentRenderer.PinChoicesAttribute, emptyCanvas, StringComparison.Ordinal);

        // BindCatalog writes runtime catalog JSON onto the root and registers a live attribute binding with GraphConverters.CatalogJson.
        Assert.Contains(NodesComponentRenderer.CatalogAttribute, runtimeCatalogCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;key&quot;:&quot;dynamic-prompt&quot;", runtimeCatalogCanvas, StringComparison.Ordinal);
        WebRenderPropertyDefinitionMetadata catalogDef = Assert.Single(
            metadata.PropertyDefinitions,
            static definition => definition.Operations.Any(static op =>
                string.Equals(op.Name, NodesComponentRenderer.CatalogAttribute, StringComparison.Ordinal)
                && string.Equals(op.Converter, GraphConverters.CatalogJson, StringComparison.Ordinal)));
        Assert.Contains(metadata.Bindings, binding => string.Equals(binding.PropertyId, catalogDef.PropertyId, StringComparison.Ordinal));

        // Canonical Choice and ListChoice templates always register item-template bindings in metadata and expose client property hooks.
        HashSet<int> registeredBindingIds = [.. metadata.Bindings.Select(static binding => binding.BindingId.Value)];

        var choiceTemplate = EditorTemplate(html, UIGraphRegions.EditorChoice);
        var listChoiceTemplate = EditorTemplate(html, UIGraphRegions.EditorListChoice);

        AssertAllItemTemplateBindingsRegistered(choiceTemplate, registeredBindingIds);
        AssertAllItemTemplateBindingsRegistered(listChoiceTemplate, registeredBindingIds);

        var choiceRoot = SelectRootTag(choiceTemplate);
        var listChoiceRoot = SelectRootTag(listChoiceTemplate);

        Assert.Contains("data-ui-items-host", choiceTemplate, StringComparison.Ordinal);
        Assert.Contains("data-ui-into-placeholder", choiceTemplate, StringComparison.Ordinal);
        Assert.Contains("data-ui-into-show-clear-button", choiceRoot, StringComparison.Ordinal);
        Assert.Contains("data-ui-items-host", listChoiceTemplate, StringComparison.Ordinal);
        Assert.Contains("data-ui-into-placeholder", listChoiceTemplate, StringComparison.Ordinal);
        Assert.DoesNotContain("data-ui-into-show-clear-button", listChoiceRoot, StringComparison.Ordinal);

        // Every canonical editor shape is rendered even when Catalog is runtime-bound.
        string[] canonicalRegions =
        [
            UIGraphRegions.EditorText,
            UIGraphRegions.EditorTextArea,
            UIGraphRegions.EditorNumber,
            UIGraphRegions.EditorBoolean,
            UIGraphRegions.EditorChoice,
            UIGraphRegions.EditorDate,
            UIGraphRegions.EditorTime,
            UIGraphRegions.EditorDateTime,
            UIGraphRegions.EditorImage,
            UIGraphRegions.EditorImageLarge,
            UIGraphRegions.EditorListText,
            UIGraphRegions.EditorListNumber,
            UIGraphRegions.EditorListChoice,
            UIGraphRegions.EditorListDate,
            UIGraphRegions.EditorListTime,
            UIGraphRegions.EditorListDateTime
        ];

        foreach (var region in canonicalRegions)
            Assert.Contains($"data-ui-graph-editor=\"{region}\"", html, StringComparison.Ordinal);
    }

    [Fact]
    public void MaterializePreservesEmptyStringOnStringChoicesAndNullOnNullableChoices()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(DynamicPromptNode));
        UINodeDocument document = new(
            [
                new UINode("cleared", "dynamic-prompt", values: new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    [nameof(DynamicPromptNode.Model)] = string.Empty,
                    [nameof(DynamicPromptNode.OptionalThinking)] = null
                }),
                new UINode("chosen", "dynamic-prompt", values: new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    [nameof(DynamicPromptNode.Model)] = "claude",
                    [nameof(DynamicPromptNode.OptionalThinking)] = nameof(ThinkingLevel.Deep)
                })
            ]);

        UINodeNetwork network = catalog.Materialize(document);

        Assert.True(network.TryGetNode("cleared", out UINodeInstance clearedInstance));
        DynamicPromptNode cleared = Assert.IsType<DynamicPromptNode>(clearedInstance.Node);
        Assert.Equal(string.Empty, cleared.Model);
        Assert.Null(cleared.OptionalThinking);

        Assert.True(network.TryGetNode("chosen", out UINodeInstance chosenInstance));
        DynamicPromptNode chosen = Assert.IsType<DynamicPromptNode>(chosenInstance.Node);
        Assert.Equal("claude", chosen.Model);
        Assert.Equal(ThinkingLevel.Deep, chosen.OptionalThinking);
    }

    [GraphNode(Key = "picture-limits")]
    internal sealed class PictureLimitNode
    {
        [GraphInput(Image = true, MaxFileSize = 2_097_152)]
        public string Cover { get; set; } = string.Empty;

        [GraphInput(Image = true, Large = true)]
        public string Gallery { get; set; } = string.Empty;
    }

    [Fact]
    public async Task MaxImageSizeAndPerPinMaxFileSizeValidateAndRenderMetadata()
    {
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new NodesComponent().SetMaxImageSize(0));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new NodesComponent().SetMaxImageSize(-8));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new NodesComponent { MaxImageSize = 0 }.ValidateConfiguration());
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new GraphInputAttribute { MaxFileSize = -1 });
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("Img", "Img", UINodePinTypes.Image, UINodeEditor.Image, maxFileSize: 0));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("Img", "Img", UINodePinTypes.Image, UINodeEditor.Image) { MaxFileSize = -4 });

        GraphInputAttribute unsetLimit = new() { Image = true, MaxFileSize = 0 };
        Assert.Equal(0, unsetLimit.MaxFileSize);

        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(PictureLimitNode));
        UINodeType nodeType = Assert.Single(catalog.Types, static kind => kind.Key == "picture-limits");
        Assert.Equal(2_097_152L, Assert.Single(nodeType.Inputs, static pin => pin.Name == nameof(PictureLimitNode.Cover)).MaxFileSize);
        Assert.Null(Assert.Single(nodeType.Inputs, static pin => pin.Name == nameof(PictureLimitNode.Gallery)).MaxFileSize);

        NamedRenderValues values = new(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            [nameof(NodesComponent.MaxImageSize)] = 8_388_608L
        });

        (var html, WebRenderMetadata metadata) = await RenderedView.RenderRouteResultAsync<PinChoicesWebStartup, PinChoicesUIStartup>(Route, values, static services => _ = services.AddGraph());

        var staticLimitCanvas = RenderedView.TagWith(html, "data-ui-name=\"static\"");
        var boundLimitCanvas = RenderedView.TagWith(html, "data-ui-name=\"bound\"");
        var emptyCanvas = RenderedView.TagWith(html, "data-ui-name=\"empty\"");

        Assert.Contains($"{NodesComponentRenderer.MaxImageSizeAttribute}=\"4194304\"", staticLimitCanvas, StringComparison.Ordinal);
        Assert.Contains($"{NodesComponentRenderer.MaxImageSizeAttribute}=\"8388608\"", boundLimitCanvas, StringComparison.Ordinal);
        Assert.Contains("&quot;maxFileSize&quot;:2097152", boundLimitCanvas, StringComparison.Ordinal);
        Assert.DoesNotContain(NodesComponentRenderer.MaxImageSizeAttribute, emptyCanvas, StringComparison.Ordinal);

        WebRenderPropertyDefinitionMetadata maxSizeDef = Assert.Single(
            metadata.PropertyDefinitions,
            static definition => definition.Operations.Any(static op =>
                string.Equals(op.Name, NodesComponentRenderer.MaxImageSizeAttribute, StringComparison.Ordinal)
                && string.Equals(op.Converter, WebDomConverters.PositiveCount, StringComparison.Ordinal)));
        Assert.Contains(metadata.Bindings, binding => string.Equals(binding.PropertyId, maxSizeDef.PropertyId, StringComparison.Ordinal));
    }

    private static string EditorTemplate(string html, string region)
    {
        var marker = $"data-ui-graph-editor=\"{region}\"";
        var start = html.IndexOf(marker, StringComparison.Ordinal);

        Assert.True(start >= 0, $"Missing editor template for '{region}'.");

        var openEnd = html.IndexOf('>', start, StringComparison.Ordinal) + 1;
        var cursor = openEnd;
        var depth = 1;

        while (depth > 0)
        {
            var nextOpen = html.IndexOf("<template", cursor, StringComparison.Ordinal);
            var nextClose = html.IndexOf("</template>", cursor, StringComparison.Ordinal);

            Assert.True(nextClose >= 0, $"Unclosed editor template for '{region}'.");

            if (nextOpen >= 0 && nextOpen < nextClose)
            {
                depth++;
                cursor = nextOpen + "<template".Length;
            }
            else
            {
                depth--;

                if (depth == 0)
                    return html[openEnd..nextClose];

                cursor = nextClose + "</template>".Length;
            }
        }

        throw new InvalidOperationException($"Unreachable template scan for '{region}'.");
    }

    private static void AssertAllItemTemplateBindingsRegistered(string editorHtml, HashSet<int> registeredBindingIds)
    {
        HashSet<int> templateIds = ReadBindingIds(editorHtml);

        Assert.NotEmpty(templateIds);
        Assert.All(templateIds, id => Assert.Contains(id, registeredBindingIds));
    }

    private static HashSet<int> ReadBindingIds(string editorHtml)
    {
        var open = editorHtml.IndexOf("<template data-ui-template=\"default\">", StringComparison.Ordinal);
        var close = editorHtml.IndexOf("</template>", open, StringComparison.Ordinal);
        var itemTemplate = editorHtml[open..close];

        return [.. BindingAttributeRegex().Matches(itemTemplate).Select(static match => int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture))];
    }

    [GeneratedRegex(@"data-ui-bind-[a-z0-9-]+=""(\d+)""")]
    private static partial Regex BindingAttributeRegex();

    private static string SelectRootTag(string editorHtml)
    {
        var start = editorHtml.IndexOf("<div class=\"ui-select ", StringComparison.Ordinal);

        Assert.True(start >= 0, "Expected SelectComponent root tag.");

        return editorHtml[start..(editorHtml.IndexOf('>', start, StringComparison.Ordinal) + 1)];
    }

    private sealed class PinChoicesUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<PinChoicesView, PinChoicesController>(Route);
    }

    private sealed class PinChoicesWebStartup : WebStartupBase<PinChoicesUIStartup>;

    private sealed class PinChoicesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.pin-choices";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("bound")
                    .SetCatalog(typeof(DynamicPromptNode), typeof(PictureLimitNode))
                    .BindPinChoices<PinChoicesController>(x => x.Choices)
                    .BindMaxImageSize<PinChoicesController>(x => x.MaxImageSize)
                )
                .AddChild(new NodesComponent("static")
                    .SetCatalog(typeof(DynamicPromptNode))
                    .SetMaxImageSize(4_194_304)
                    .SetPinChoices(new Dictionary<string, IReadOnlyList<UIChoice>>(StringComparer.Ordinal)
                    {
                        ["models"] = [new UIChoice("gemini", "Gemini")]
                    })
                )
                .AddChild(new NodesComponent("empty")
                    .SetCatalog(typeof(DynamicPromptNode))
                )
                .AddChild(new NodesComponent("runtime-catalog")
                    .BindCatalog<PinChoicesController>(x => x.Catalog)
                );
    }
}

internal sealed partial class PinChoicesController : UIControllerBase
{
    [RecursiveMember]
    public partial IReadOnlyDictionary<string, IReadOnlyList<UIChoice>>? Choices { get; set; }

    [RecursiveMember]
    public partial UINodeCatalog? Catalog { get; set; }

    [RecursiveMember]
    public partial long? MaxImageSize { get; set; }
}
