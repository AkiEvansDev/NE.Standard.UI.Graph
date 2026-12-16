using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The document as it travels: what the browser writes on a node comes back off the wire whole, or a sheet would open as another.
/// </summary>
public sealed class UINodeDocumentTests
{
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web);
    private static readonly UINodeCatalog Catalog = UINodeCatalog.FromTypes(typeof(FieldsNode));

    [GraphNode(Key = "fields")]
    internal sealed class FieldsNode
    {
        [GraphInput]
        public double Amount { get; set; } = 1;

        [GraphInput(Image = true)]
        public string? Picture { get; set; }

        [GraphInput]
        public double[] Values { get; set; } = [];

        [GraphInput(PinOnly = true)]
        public object? Anything { get; set; }

        [GraphInput(Display = true)]
        public object? Shown { get; set; }

        [GraphInput(State = true, Hidden = true)]
        public int Kept { get; set; }

        [GraphOutput]
        public double Result { get; set; }
    }

    [GraphNode(Key = "shown")]
    internal sealed class ShownNode
    {
        [GraphInput(Choices = ["Add", "Divide"])]
        public string Operation { get; set; } = "Add";

        [GraphInput(NoPin = true, VisibleWhen = nameof(Operation), VisibleValues = ["Divide"])]
        public double Fallback { get; set; }
    }

    [Fact]
    public void ANodesPinAndFoldComeBackOffTheWire()
    {
        UINodeDocument document = new([new UINode("a", "Kind", 10, 20, pinned: true, collapsed: true)]);
        UINodeDocument? read = JsonSerializer.Deserialize<UINodeDocument>(JsonSerializer.Serialize(document, Wire), Wire);

        Assert.NotNull(read);

        UINode node = Assert.Single(read.Nodes);

        Assert.True(node.Pinned);
        Assert.True(node.Collapsed);
    }

    [Fact]
    public void ANodeTurnedOffComesBackOffTheWireAndOutlivesAValueSet()
    {
        UINodeDocument document = new([new UINode("a", "Kind", enabled: false), new UINode("b", "Kind")]);
        var json = JsonSerializer.Serialize(document, Wire);
        UINodeDocument? read = JsonSerializer.Deserialize<UINodeDocument>(json, Wire);

        Assert.Contains("\"enabled\":false", json, StringComparison.Ordinal);
        Assert.NotNull(read);
        Assert.Equal([false, true], read.Nodes.Select(static node => node.Enabled));
        Assert.False(read.WithValue("a", "Value", 3).Nodes[0].Enabled);
    }

    [Fact]
    public void AKeyComesBackOffTheWireAndOutlivesAValueSet()
    {
        UINodeDocument document = new UINodeDocument([new UINode("a", "Kind")]).WithKey("sheet-1");
        UINodeDocument? read = JsonSerializer.Deserialize<UINodeDocument>(JsonSerializer.Serialize(document, Wire), Wire);

        Assert.NotNull(read);
        Assert.Equal("sheet-1", read.Key);
        Assert.Equal("sheet-1", read.WithValue("a", "Value", 3).Key);
    }

    [Fact]
    public void ParametersComeBackOffTheWireAndOutliveAKeyAndAValueSet()
    {
        UINodeDocument document = new UINodeDocument([new UINode("a", "Kind")]).WithParameters(new UINodeParameter("a", "Value"));
        var json = JsonSerializer.Serialize(document, Wire);
        UINodeDocument? read = JsonSerializer.Deserialize<UINodeDocument>(json, Wire);

        Assert.Contains("\"parameters\":[{\"node\":\"a\",\"pin\":\"Value\"}]", json, StringComparison.Ordinal);
        Assert.NotNull(read);

        UINodeParameter parameter = Assert.Single(read.WithKey("sheet-1").WithValue("a", "Value", 3).Parameters);

        Assert.Equal("a", parameter.Node);
        Assert.Equal("Value", parameter.Pin);
    }

    [Fact]
    public void OnlyAnUnwiredInputWithAFieldOfItsOwnCanBeAParameter()
    {
        UINodeDocument document = Sheet();

        Assert.True(Catalog.CanBeParameter(document, new UINodeParameter("b", "Amount")));
        Assert.False(Catalog.CanBeParameter(document, new UINodeParameter("a", "Amount")));

        foreach (var pin in new[] { "Picture", "Values", "Anything", "Shown", "Kept", "Result", "Missing" })
            Assert.False(Catalog.CanBeParameter(document, new UINodeParameter("b", pin)), pin);

        Assert.False(Catalog.CanBeParameter(document, new UINodeParameter("gone", "Amount")));
    }

    [Fact]
    public void ADocumentOffTheWireKeepsItsParametersButTheCatalogueReadsOnlyThoseThatMayStand()
    {
        UINodeDocument sheet = Sheet();
        UINodeDocument document = new(sheet.Nodes, sheet.Edges, parameters: [new UINodeParameter("a", "Amount"), new UINodeParameter("b", "Picture"), new UINodeParameter("b", "Amount"), new UINodeParameter("gone", "Amount")]);

        Assert.Equal(4, document.Parameters.Length);

        UINodeParameter parameter = Assert.Single(Catalog.ParametersOf(document));

        Assert.Equal("b", parameter.Node);
        Assert.Equal("Amount", parameter.Pin);
    }

    [Fact]
    public void AParameterWhoseInputItsNodeHidesIsKeptButStandsOnlyOnceItShows()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(ShownNode));
        UINodeParameter fallback = new("n", nameof(ShownNode.Fallback));
        UINodeDocument hidden = new UINodeDocument([new UINode("n", "shown")]).WithParameters(fallback);

        _ = Assert.Single(hidden.Parameters);
        Assert.False(catalog.CanBeParameter(hidden, fallback));
        Assert.Empty(catalog.ParametersOf(hidden));

        UINodeDocument shown = hidden.WithValue("n", nameof(ShownNode.Operation), "Divide");

        Assert.True(catalog.CanBeParameter(shown, fallback));

        // Off the wire, as the browser sends it back: the value the rule reads is JSON.
        UINodeDocument? read = JsonSerializer.Deserialize<UINodeDocument>(JsonSerializer.Serialize(shown, Wire), Wire);

        Assert.NotNull(read);
        _ = Assert.Single(catalog.ParametersOf(read));
        Assert.Empty(catalog.ParametersOf(read.WithValue("n", nameof(ShownNode.Operation), "Add")));
    }

    [Fact]
    public void AnApplicationCannotSetOutAWiredInputOrOneOfANodeTheSheetLacks()
    {
        UINodeDocument document = Sheet();

        _ = Assert.Throws<ArgumentException>(() => document.WithParameters(new UINodeParameter("a", "Amount")));
        _ = Assert.Throws<ArgumentException>(() => document.WithParameters(new UINodeParameter("gone", "Amount")));
        _ = Assert.Single(document.WithParameters(new UINodeParameter("b", "Amount")).Parameters);
    }

    [Fact]
    public async Task DeserializedDocumentNormalizesJsonElementValuesForMaterializeAndRun()
    {
        const string json = """
            {
              "nodes": [
                {
                  "id": "n1",
                  "type": "json-fields",
                  "values": {
                    "Title": "loaded",
                    "Count": 6,
                    "Ratio": 2.5,
                    "Active": true,
                    "Mode": "Careful",
                    "OptionalNote": null,
                    "Tags": ["alpha", "beta"],
                    "Numbers": [2, 4, 8]
                  }
                }
              ],
              "edges": []
            }
            """;

        UINodeDocument? document = JsonSerializer.Deserialize<UINodeDocument>(json, Wire);

        Assert.NotNull(document);

        UINode rawNode = Assert.Single(document.Nodes);
        Assert.All(rawNode.Values.Values, static value => Assert.False(value is JsonElement));
        Assert.Null(rawNode.Values[nameof(JsonFieldsNode.OptionalNote)]);

        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(JsonFieldsNode));
        UINodeNetwork network = catalog.Materialize(document);
        JsonFieldsNode materialized = Assert.IsType<JsonFieldsNode>(Assert.Single(network.Nodes).Node);

        Assert.Equal("loaded", materialized.Title);
        Assert.Equal(6, materialized.Count);
        Assert.Equal(2.5d, materialized.Ratio);
        Assert.True(materialized.Active);
        Assert.Equal(UINodeCatalogTests.Mode.Careful, materialized.Mode);
        Assert.Null(materialized.OptionalNote);
        Assert.Equal(["alpha", "beta"], materialized.Tags);
        Assert.Equal([2, 4, 8], materialized.Numbers);

        UINodeRunner runner = new(catalog);
        UINodeRunResult run = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(run.Success, run.Error?.Key);
        Assert.True(run.TryGetOutput("n1", nameof(JsonFieldsNode.Summary), out var summary));
        Assert.Equal("loaded:6:2.5:True:Careful::alpha,beta:14", summary);
    }

    /// <summary>Two nodes of one kind, the second's result wired into the first's amount.</summary>
    private static UINodeDocument Sheet()
        => new([new UINode("a", "fields"), new UINode("b", "fields")], [new UINodeEdge("e", "b", "Result", "a", "Amount")]);

    [GraphNode(Key = "json-fields")]
    internal sealed class JsonFieldsNode : IGraphNode
    {
        [GraphInput]
        public string Title { get; set; } = string.Empty;

        [GraphInput]
        public int Count { get; set; } = 1;

        [GraphInput]
        public double Ratio { get; set; } = 1d;

        [GraphInput]
        public bool Active { get; set; }

        [GraphInput]
        public UINodeCatalogTests.Mode Mode { get; set; }

        [GraphInput]
        public string? OptionalNote { get; set; } = "initial";

        [GraphInput]
        public string[] Tags { get; set; } = [];

        [GraphInput]
        public List<int> Numbers { get; set; } = [];

        [GraphOutput]
        public string Summary { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Summary = $"{Title}:{Count}:{Ratio.ToString(System.Globalization.CultureInfo.InvariantCulture)}:{Active}:{Mode}:{OptionalNote}:{string.Join(',', Tags)}:{Numbers.Sum()}";
    }
}
