using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Web.Abstractions.Rendering;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The graph as it travels: a node reaches the browser under the names the client reads, and the layout the browser writes comes back
/// whole — the places, the bends and the groups.
/// </summary>
public sealed class UIGraphDocumentTests
{
    private static readonly JsonSerializerOptions Wire = new(JsonSerializerDefaults.Web);

    [Fact]
    public void ANodeReachesTheBrowserWithItsLinks()
    {
        UIGraphNode node = new("storage") { Title = "Storage", BadgeTitle = "3", Links = [new UIGraphLink("storage>runtime", "runtime", "feeds")] };

        using JsonDocument json = JsonDocument.Parse(JsonSerializer.Serialize(node, Wire));
        JsonElement root = json.RootElement;
        JsonElement link = Assert.Single(root.GetProperty("links").EnumerateArray());

        Assert.Equal("storage", root.GetProperty("id").GetString());
        Assert.Equal("Storage", root.GetProperty("title").GetString());
        Assert.Equal("3", root.GetProperty("badgeTitle").GetString());
        Assert.Equal("storage>runtime", link.GetProperty("id").GetString());
        Assert.Equal("runtime", link.GetProperty("to").GetString());
        Assert.Equal("feeds", link.GetProperty("caption").GetString());
    }

    [Fact]
    public void ALayoutComesBackOffTheWire()
    {
        UIGraphDocument document = new(
            [new UIGraphPlacement("storage", 10, 20, pinned: true)],
            [new UIGraphRoute("storage>runtime", [new UIGraphPoint(5, 6)])],
            [new UIGraphGroup("g", 0, 0, 100, 50, "Data")]);

        UIGraphDocument? read = JsonSerializer.Deserialize<UIGraphDocument>(JsonSerializer.Serialize(document, Wire), Wire);

        Assert.NotNull(read);

        UIGraphPlacement placement = Assert.Single(read.Nodes);
        UIGraphRoute route = Assert.Single(read.Edges);

        Assert.Equal(20, placement.Y);
        Assert.True(placement.Pinned);
        Assert.Equal(new UIGraphPoint(5, 6), Assert.Single(route.Points));
        Assert.Equal("Data", Assert.Single(read.Groups).Title);
    }

    [Fact]
    public void ADraftComesOffTheWireAsTheBrowserWritesIt()
    {
        const string json = """
            {
              "nodes": [{ "id": "a", "x": 1, "y": 2, "pinned": false }],
              "draft": {
                "nodes": [{ "id": "n", "title": "New", "shape": "Icon", "links": [{ "id": "n>a", "to": "a", "caption": "uses" }], "created": true, "baseline": null }],
                "removed": ["b"]
              }
            }
            """;

        UIGraphDocument? read = JsonSerializer.Deserialize<UIGraphDocument>(json, WebWireJson.CreateOptions());

        Assert.NotNull(read);

        UIGraphNodeDraft node = Assert.Single(read.Draft.Nodes);

        Assert.Equal(UIGraphNodeShape.Icon, node.Shape);
        Assert.True(node.Created);
        Assert.Equal("uses", Assert.Single(node.Links).Caption);
        Assert.Equal(["b"], read.Draft.Removed);
        Assert.True(read.WithoutDraft().Draft.IsEmpty);
    }

    [Fact]
    public void ADraftAppliedChangesWhatDiffersAddsWhatIsNewAndDropsWhatWasRemovedWithItsLinks()
    {
        UIGraphNode a = new("a") { Title = "A", Links = [new UIGraphLink("a>b", "b"), new UIGraphLink("a>c", "c")] };
        UIGraphNode b = new("b") { Title = "B" };
        UIGraphNode c = new("c") { Title = "C" };
        List<UIGraphNode> nodes = [a, b, c];

        UIGraphDraft draft = new(
            [new UIGraphNodeDraft("a", "A2", links: [new UIGraphLink("a>b", "b"), new UIGraphLink("a>c", "c")]), new UIGraphNodeDraft("d", "D", links: [new UIGraphLink("d>a", "a")], created: true)],
            ["c"]);

        Assert.True(draft.ApplyTo(nodes, editStructure: true));

        Assert.Equal(["a", "b", "d"], nodes.Select(node => node.Id));
        Assert.Same(a, nodes[0]);
        Assert.Equal("A2", a.Title);
        Assert.Equal(["a>b"], a.Links.Select(link => link.Id));
        Assert.Equal("D", nodes[2].Title);
        Assert.Equal("a", Assert.Single(nodes[2].Links).To);
    }

    [Fact]
    public void ADraftsNodeOrLinkTheBrowserSentAsNothingIsNoneAndTheRestIsApplied()
    {
        UIGraphNode a = new("a") { Title = "A" };
        List<UIGraphNode> nodes = [a];

        UIGraphDraft draft = new(
            [null!, new UIGraphNodeDraft(null!, "nameless"), new UIGraphNodeDraft("b", "B", links: [null!, new UIGraphLink("b>", null!), new UIGraphLink(null!, "a"), new UIGraphLink("b>a", "a")], created: true)],
            [null!]);

        Assert.Equal(2, draft.Nodes.Length);
        Assert.Empty(draft.Removed);

        Assert.True(draft.ApplyTo(nodes, editStructure: true));

        Assert.Equal(["a", "b"], nodes.Select(node => node.Id));
        Assert.Equal("b>a", Assert.Single(nodes[1].Links).Id);
    }
}
