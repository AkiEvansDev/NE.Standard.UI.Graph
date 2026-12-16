using System;
using System.Collections.Generic;

namespace DemoApp.Nodes;

/// <summary>
/// Custom demo node showcasing <see cref="GraphInputAttribute.ChoicesKey"/> fed dynamically through <c>NodesComponent.PinChoices</c>.
/// </summary>
[GraphNode(Key = NodeKey, Category = "Common", Title = "Region Endpoint", Description = "Builds an internal service endpoint URL from a runtime-supplied region choice list.")]
internal sealed class RegionEndpointNode
{
    public const string NodeKey = "demo.region-endpoint";

    [GraphInput(ChoicesKey = "regions", Title = "Region")]
    public string Region { get; set; } = "eu-west";

    [GraphInput(Title = "Service")]
    public string Service { get; set; } = "billing";

    [GraphOutput(Title = "Endpoint")]
    public string Endpoint { get; set; } = string.Empty;

    public void Execute()
    {
        var clean = string.IsNullOrWhiteSpace(Service) ? "service" : Service.Trim().ToLowerInvariant();
        Endpoint = $"https://{clean}.{Region}.orvane.cloud";
    }
}

/// <summary>
/// The common kinds' page, which every catalogue carries: a text and a number joined and shown, a counter walked by Run all,
/// a runtime <c>PinChoices</c> node, and a note.
/// </summary>
internal sealed partial class CommonNodesController() : NodesSheetController(CanvasId, Kinds, _ => StartingSheet(), new UIPhrase("nodes.status.common"))
{
    public const string CanvasId = "common-sheet";

    private static readonly IReadOnlyDictionary<string, IReadOnlyList<UIChoice>> DefaultPinChoices = new Dictionary<string, IReadOnlyList<UIChoice>>(StringComparer.Ordinal)
    {
        ["regions"] =
        [
            new UIChoice("eu-west", "Europe West (Amsterdam)"),
            new UIChoice("eu-central", "Europe Central (Frankfurt)"),
            new UIChoice("us-east", "US East (Ashburn)"),
            new UIChoice("ap-south", "Asia South (Singapore)")
        ]
    };

    /// <summary>The common kinds plus the demo's runtime-choices endpoint node.</summary>
    public static UINodeCatalog Kinds { get; } = UINodeCatalog.FromTypes([.. UINodeKinds.Common, typeof(RegionEndpointNode)]);

    public override IReadOnlyDictionary<string, IReadOnlyList<UIChoice>>? PinChoices => DefaultPinChoices;

    /// <summary>
    /// A text and a number set into a template and shown, a counter shown as it goes, and a Region Endpoint node backed by runtime PinChoices.
    /// </summary>
    private static UINodeDocument StartingSheet()
    {
        UINode label = new("t-label", TextNode.NodeKey, 0, 0, values: Values(("Value", "Answer")));
        UINode number = new("t-number", NumberNode.NodeKey, 0, 256, values: Values(("Value", 42)));
        UINode join = new("t-join", JoinNode.NodeKey, 352, 0, values: Values(("Template", "{0} = {1}")));
        UINode joined = new("t-joined", DisplayNode.NodeKey, 672, 0);

        UINode counter = new("c-counter", CounterNode.NodeKey, 0, 416, values: Values(("From", 1), ("To", 5)));
        UINode counted = new("c-counted", DisplayNode.NodeKey, 352, 416);

        UINode endpoint = new("r-endpoint", RegionEndpointNode.NodeKey, 672, 352, values: Values(("Region", "eu-west"), ("Service", "billing")));
        UINode endpointDisplay = new("r-shown", DisplayNode.NodeKey, 1024, 352);

        UINode note = new("n-note", NoteNode.NodeKey, 0, 704, values: Values(("Text", "Run works the sheet out once. Run all goes round until the counter runs out: five runs, one number each.")));

        return new UINodeDocument(
            [label, number, join, joined, counter, counted, endpoint, endpointDisplay, note],
            [
                // Two values into the one pin that takes several, in the order they were wired: {0} is the text, {1} the number.
                new UINodeEdge("e-1", label.Id, nameof(TextNode.Result), join.Id, nameof(JoinNode.Values)),
                new UINodeEdge("e-2", number.Id, nameof(NumberNode.Result), join.Id, nameof(JoinNode.Values)),
                new UINodeEdge("e-3", join.Id, nameof(JoinNode.Text), joined.Id, nameof(DisplayNode.Value)),
                new UINodeEdge("e-4", counter.Id, nameof(CounterNode.Value), counted.Id, nameof(DisplayNode.Value)),
                new UINodeEdge("e-5", endpoint.Id, nameof(RegionEndpointNode.Endpoint), endpointDisplay.Id, nameof(DisplayNode.Value))
            ])
            // Three inputs set out in the parameters column from the start, including the runtime PinChoices select.
            .WithParameters(
                new UINodeParameter(number.Id, nameof(NumberNode.Value)),
                new UINodeParameter(counter.Id, nameof(CounterNode.To)),
                new UINodeParameter(endpoint.Id, nameof(RegionEndpointNode.Region))
            );
    }
}
