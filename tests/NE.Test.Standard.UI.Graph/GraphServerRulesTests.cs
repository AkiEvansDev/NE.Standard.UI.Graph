using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using NE.Standard.UI.Abstractions.Effects;
using NE.Standard.UI.Abstractions.Items;
using NE.Standard.UI.Abstractions.Recursive;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Components.BuiltIns.Inputs;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Localization;
using NE.Standard.UI.Primitives.Styling;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// What the server holds a canvas's browser-written document to, whatever the client lets through: a draft's structure, its fields
/// and colours, the bounds of a node's values and texts, a run's size, time and panel, a plan's size, and what an exception says.
/// </summary>
public sealed class GraphServerRulesTests
{
    private const string Route = "/graph-rules";

    private static readonly string[] RowPastItsLength = ["ab", "abcd"];

    [Fact]
    public void AGraphDraftIsRefusedWholeWhileTheGraphTakesNoEdits()
    {
        UIGraphNode a = new("a") { Title = "A" };
        List<UIGraphNode> nodes = [a];
        UIGraphDraft draft = new([new UIGraphNodeDraft("a", "Renamed"), new UIGraphNodeDraft("b", "Added", created: true)], ["a"]);

        Assert.False(draft.ApplyTo(nodes, editStructure: false));
        Assert.Same(a, Assert.Single(nodes));
        Assert.Equal("A", a.Title);
    }

    [Fact]
    public void AGraphDraftPastTheCapIsRefusedWhole()
    {
        List<UIGraphNode> nodes = [new("a")];
        UIGraphDraft draft = new([new UIGraphNodeDraft("b", created: true), new UIGraphNodeDraft("c", created: true)]);

        Assert.False(draft.ApplyTo(nodes, editStructure: true, maxNodes: 2));
        _ = Assert.Single(nodes);
        Assert.True(draft.ApplyTo(nodes, editStructure: true, maxNodes: 3));
        Assert.Equal(3, nodes.Count);
    }

    [Fact]
    public void AGraphDraftWritesOnlyWhatTheCanvasEditsAndAColourItOffers()
    {
        UIGraphNode a = new("a") { Title = "A", Description = "Kept", Image = "/a.png", Tooltip = "Kept tip", Color = "var(--ui-color-series-3)" };
        UIGraphNode b = new("b") { Title = "B" };
        List<UIGraphNode> nodes = [a, b];
        UIGraphDraft draft = new(
        [
            new UIGraphNodeDraft("a", "A2", description: "Forged", image: "https://elsewhere/x.png", color: "url(https://x)", tooltip: "<b>forged</b>"),
            new UIGraphNodeDraft("b", "B2", color: "var(--ui-color-series-1)")
        ]);

        Assert.True(draft.ApplyTo(nodes, editStructure: true));

        Assert.Equal("A2", a.Title);
        Assert.Equal("Kept", a.Description);
        Assert.Equal("/a.png", a.Image);
        Assert.Equal("Kept tip", a.Tooltip);
        Assert.Equal("var(--ui-color-series-3)", a.Color);
        Assert.Equal("var(--ui-color-series-1)", b.Color);
    }

    [Fact]
    public void AnAddedNodeKeepsWhatElseItCarriesOnlyAsACopyOfANodeThere()
    {
        UIGraphNode a = new("a") { Title = "A", Description = "Line", Icon = "box", BadgeTitle = "3", Color = "#123456" };
        List<UIGraphNode> nodes = [a];
        UIGraphDraft draft = new(
        [
            new UIGraphNodeDraft("copy", "A", description: "Line", icon: "box", color: "#123456", badgeTitle: "3", created: true),
            new UIGraphNodeDraft("forged", "F", description: "Line", icon: "box", image: "https://elsewhere/x.png", created: true)
        ]);

        Assert.True(draft.ApplyTo(nodes, editStructure: true, colorChoices: []));

        UIGraphNode copy = nodes[1];
        UIGraphNode forged = nodes[2];

        Assert.Equal(("Line", "box", "3", "#123456"), (copy.Description, copy.Icon, copy.BadgeTitle, copy.Color));
        Assert.Equal("F", forged.Title);
        Assert.Null(forged.Description);
        Assert.Null(forged.Icon);
        Assert.Null(forged.Image);
    }

    [Fact]
    public void AProductionDraftIsRefusedWholeUnderAPlanAndWhileTheGraphTakesNoEdits()
    {
        UIResource ore = new("ore") { Title = "Ore" };
        List<UIProductionEntry> catalogue = [ore];
        UIProductionDraft draft = new([new UIResourceDraft("ore", "Renamed"), new UIResourceDraft("coal", "Coal", created: true)], [], []);

        Assert.False(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Plan));
        Assert.False(draft.ApplyTo(catalogue, editStructure: false, UIProductionMode.Constructor));
        Assert.False(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor, maxEntries: 1));
        Assert.Equal("Ore", Assert.Single(catalogue).Title);
        Assert.True(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor));
        Assert.Equal("Renamed", ore.Title);
    }

    [Fact]
    public void AProductionDraftWritesOnlyWhatTheCanvasEdits()
    {
        UIResource ore = new("ore") { Title = "Ore", Category = "Raw", Cost = 2, Unit = "kg" };
        UICraft smelt = new("smelt") { Title = "Smelt", Ingredients = [new UICraftAmount("ore", 1)], Products = [new UICraftAmount("ore", 1)], Time = TimeSpan.FromSeconds(3) };
        List<UIProductionEntry> catalogue = [ore, smelt];
        UIProductionDraft draft = new(
            [new UIResourceDraft("ore", "Ore2", color: "url(https://x)", category: "Forged", cost: 0, unit: "t"), new UIResourceDraft("gem", "Gem", tooltip: "<img src=x>", created: true)],
            [
                new UICraftDraft("smelt", "Smelt2", ingredients: [new UICraftAmount("ore", 2)], products: [new UICraftAmount("ore", 1)], time: TimeSpan.FromHours(9)),
                new UICraftDraft("cut", ingredients: [new UICraftAmount("ore", 1)], products: [new UICraftAmount("gem", 1)], time: TimeSpan.FromSeconds(1), created: true)
            ],
            []);

        Assert.True(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor));

        Assert.Equal(("Ore2", "Raw", 2d, "kg"), (ore.Title, ore.Category, ore.Cost, ore.Unit));
        Assert.Null(ore.Color);
        Assert.Null(Assert.IsType<UIResource>(catalogue[2]).Tooltip);
        Assert.Equal("Smelt2", smelt.Title);
        Assert.Equal(2, Assert.Single(smelt.Ingredients).Amount);
        Assert.Equal(TimeSpan.FromHours(9), smelt.Time);
        Assert.Equal(TimeSpan.FromSeconds(1), Assert.IsType<UICraft>(catalogue[3]).Time);
    }

    [Fact]
    public void APlanPastItsCapIsNotWorkedOut()
    {
        List<UIProductionEntry> catalogue =
        [
            new UIResource("ore"),
            new UIResource("plate"),
            new UICraft("smelt") { Ingredients = [new UICraftAmount("ore", 1)], Products = [new UICraftAmount("plate", 1)] }
        ];
        UIProductionPlanRequest request = new([new UIProductionTarget("plate", 1)]);

        Assert.Equal(UIProductionPlanStatus.TooLarge, UIProductionPlanner.Solve(catalogue, request, maxCells: 0).Status);
        Assert.Equal(UIProductionPlanStatus.Solved, UIProductionPlanner.Solve(catalogue, request).Status);
    }

    [Fact]
    public async Task AnUnforeseenExceptionIsNamedByItsTypeAndADeliberateOneByItsWords()
    {
        UINodeDocument document = new([new UINode("leaky", nameof(LeakyNode)), new UINode("said", nameof(SayingNode))]);

        UINodeRunResult hidden = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);
        UINodeRunResult detailed = await new UINodeRunner(Catalog()) { IncludeExceptionDetail = true }.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(UIPhrase.Text(nameof(InvalidOperationException)), Failure(hidden, "leaky"));
        Assert.Equal(UIPhrase.Text("No such table: dbo.Secrets at Server=10.0.0.5"), Failure(detailed, "leaky"));
        Assert.Equal(UIPhrase.Text("The value is not one this node takes."), Failure(hidden, "said"));
    }

    [Fact]
    public async Task AValueOutsideItsInputsBoundsIsRefusedInWords()
    {
        UINodeDocument document = new(
        [
            new UINode("long", nameof(BoundedNode), values: Values((nameof(BoundedNode.Name), "abcd"))),
            new UINode("high", nameof(BoundedNode), values: Values((nameof(BoundedNode.Amount), 11d))),
            new UINode("row", nameof(BoundedNode), values: Values((nameof(BoundedNode.Names), RowPastItsLength))),
            new UINode("fine", nameof(BoundedNode), values: Values((nameof(BoundedNode.Name), "abc"), (nameof(BoundedNode.Amount), 10d)))
        ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Name")), Failure(result, "long"));
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Amount")), Failure(result, "high"));
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Names")), Failure(result, "row"));
        Assert.True(result.TryGetOutput("fine", nameof(BoundedNode.Result), out var echoed));
        Assert.Equal("abc", echoed);
    }

    [Fact]
    public async Task ATextLongerThanARunAllowsFailsItsNodeBeforeItIsMade()
    {
        UINodeDocument document = new(
        [
            new UINode("long", nameof(LongTextNode)),
            new UINode("join", JoinNode.NodeKey, values: Values((nameof(JoinNode.Template), "{0}{0}{0}{0}"))),
            new UINode("grow", ReplaceNode.NodeKey, values: Values((nameof(ReplaceNode.Find), "a"), (nameof(ReplaceNode.With), "aaaa")))
        ],
        [
            new UINodeEdge("e1", "long", nameof(LongTextNode.Text), "join", nameof(JoinNode.Values)),
            new UINodeEdge("e2", "long", nameof(LongTextNode.Text), "grow", nameof(ReplaceNode.Text))
        ]);

        UINodeRunResult capped = await new UINodeRunner(Catalog()) { MaxTextLength = 10 }.RunAsync(document, TestContext.Current.CancellationToken);
        UINodeRunResult roomy = await new UINodeRunner(Catalog()) { MaxTextLength = 40 }.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.Equal(UIPhrase.Of(UIGraphWords.RunTooLong, ("pin", "Text")), Failure(capped, "long"));
        Assert.Contains("characters", Failure(roomy, "join").Key, StringComparison.Ordinal);
        Assert.Contains("characters", Failure(roomy, "grow").Key, StringComparison.Ordinal);
        Assert.True(roomy.TryGetOutput("long", nameof(LongTextNode.Text), out _));
    }

    [Fact]
    public async Task ASheetPastTheRunsNodesIsRefusedBeforeAnyNodeRuns()
    {
        UINodeDocument document = new([new UINode("a", nameof(BoundedNode)), new UINode("b", nameof(BoundedNode))]);

        UINodeRunResult result = await new UINodeRunner(Catalog()) { MaxNodes = 1 }.RunAsync(document, TestContext.Current.CancellationToken);

        Assert.False(result.Success);
        Assert.Null(result.FailedNodeId);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunTooManyNodes, ("max", 1)), result.Error);
        Assert.Empty(result.Outputs);
    }

    /// <summary>A sheet refused whole reaches the canvas too: its run line says why, where no node's progress would.</summary>
    [Fact]
    public async Task ARefusedRunTellsTheCanvasWhy()
    {
        UINodeDocument sheet = new([new UINode("a", nameof(BoundedNode)), new UINode("b", nameof(BoundedNode))]);
        List<ClientEffect> sent = [];
        UINodeRuns runs = new("canvas", Catalog(), () => sheet, next => sheet = next) { ShowRunPanel = true, MaxNodes = 1 };

        UINodeRunOutcome? outcome = await runs.RunAsync(Collect(sent), Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);
        SetRunProgressEffect refused = Assert.IsType<SetRunProgressEffect>(Assert.Single(sent, static effect => effect is SetRunProgressEffect));

        Assert.NotNull(outcome?.Last?.Refusal);
        Assert.Equal(outcome.Last.Refusal, refused.Refusal);
        Assert.Equal(0, refused.Completed);
        Assert.Equal(0, refused.Total);
    }

    /// <summary>A value refused for its bounds stops its node only while the node reads it: an edge into that input replaces it.</summary>
    [Fact]
    public async Task ARefusedValueAnEdgeReplacesStopsNothing()
    {
        UINodeDocument document = new(
        [
            new UINode("source", nameof(BoundedNode), values: Values((nameof(BoundedNode.Name), "ab"))),
            new UINode("wired", nameof(BoundedNode), values: Values((nameof(BoundedNode.Name), "abcd"))),
            new UINode("elsewhere", nameof(BoundedNode), values: Values((nameof(BoundedNode.Name), "abcd")))
        ],
        [
            new UINodeEdge("e1", "source", nameof(BoundedNode.Result), "wired", nameof(BoundedNode.Name)),
            new UINodeEdge("e2", "source", nameof(BoundedNode.Result), "elsewhere", nameof(BoundedNode.Names))
        ]);

        UINodeRunResult result = await new UINodeRunner(Catalog()).RunAsync(document, TestContext.Current.CancellationToken);

        Assert.True(result.TryGetOutput("wired", nameof(BoundedNode.Result), out var read));
        Assert.Equal("ab", read);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Name")), Failure(result, "elsewhere"));
    }

    [Fact]
    public async Task ARunAskedForWithNoRunPanelRunsNothing()
    {
        UINodeDocument sheet = new([new UINode("a", nameof(BoundedNode))]);
        List<ClientEffect> sent = [];
        UINodeRuns runs = new("canvas", Catalog(), () => sheet, next => sheet = next);

        Assert.Null(await runs.RunAsync(Collect(sent), Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken));
        Assert.Empty(sent);

        runs.ShowRunPanel = true;

        Assert.True((await runs.RunAsync(Collect(sent), Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken))?.Last?.Success);
    }

    [Fact]
    public async Task AStateARunLeavesIsWrittenInTheRuntimesTurnAndItsEffectPushedOutsideIt()
    {
        UINodeDocument sheet = new([new UINode("count", nameof(CountingNode))]);
        List<string> order = [];
        var inTurn = false;
        UINodeRuns runs = new("canvas", Catalog(), () => sheet, next =>
        {
            order.Add(inTurn ? "kept in turn" : "kept outside");
            sheet = next;
        })
        {
            ShowRunPanel = true
        };

        Task Send(IReadOnlyList<ClientEffect> effects, CancellationToken cancellationToken)
        {
            // The runtime refuses a push from inside an action: the value's effect goes once the turn is over, behind the write.
            if (effects.Any(static effect => effect is SetNodeValueEffect))
                order.Add(inTurn ? "pushed in turn" : "pushed outside");

            return Task.CompletedTask;
        }

        Task Turn(Action write, CancellationToken cancellationToken)
        {
            inTurn = true;
            write();
            inTurn = false;
            return Task.CompletedTask;
        }

        _ = await runs.RunAsync(Send, Turn, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);

        Assert.Equal(["kept in turn", "pushed outside"], order);
        Assert.Equal(1, sheet.Nodes[0].Values[nameof(CountingNode.Count)]);
    }

    [Fact]
    public async Task ARunPastItsTimeEndsAsAStopDoesAndSaysSo()
    {
        UINodeDocument sheet = new([new UINode("slow", nameof(SlowNode))]);
        UINodeRuns runs = new("canvas", Catalog(), () => sheet, next => sheet = next) { ShowRunPanel = true, MaxRunTime = TimeSpan.FromMilliseconds(100) };

        UINodeRunOutcome? outcome = await runs.RunAsync(static (_, _) => Task.CompletedTask, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);

        Assert.NotNull(outcome);
        Assert.True(outcome.Stopped);
        Assert.True(outcome.TimedOut);
        Assert.False(runs.IsRunning);
    }

    [Fact]
    public async Task APatternThatRanOutOfTimeOnATextFailsAtOnceTheNextTime()
    {
        var text = new string('a', 40) + "b";
        UINodeDocument document = new([new UINode("match", MatchNode.NodeKey, values: Values((nameof(MatchNode.Text), text), (nameof(MatchNode.Pattern), "^(a|aa)+$")))]);
        UINodeRunner runner = new(Catalog());

        Stopwatch first = Stopwatch.StartNew();
        UINodeRunResult once = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        first.Stop();

        if (once.Success)
            Assert.Skip("This runtime matched the pattern within its time.");

        Stopwatch second = Stopwatch.StartNew();
        UINodeRunResult again = await runner.RunAsync(document, TestContext.Current.CancellationToken);

        second.Stop();

        Assert.Equal(Failure(once, "match"), Failure(again, "match"));
        Assert.True(second.Elapsed < first.Elapsed / 2, $"The second run took {second.Elapsed}, the first {first.Elapsed}.");
    }

    [Fact]
    public void AWholeNumberPinsEditorTakesNoFractionAndAnUnsignedOnesNoSign()
    {
        UINodeCatalog catalog = Catalog();
        Assert.True(catalog.TryGetType(nameof(EditorsNode), out UINodeType editorsType));

        UINodePin whole = EditorsPin(editorsType, nameof(EditorsNode.Count));
        UINodePin unsigned = EditorsPin(editorsType, nameof(EditorsNode.Size));
        UINodePin fraction = EditorsPin(editorsType, nameof(EditorsNode.Share));
        UINodePin row = EditorsPin(editorsType, nameof(EditorsNode.Sizes));

        Assert.True(whole.WholeNumber);
        Assert.False(whole.Unsigned);
        Assert.True(unsigned.WholeNumber);
        Assert.True(unsigned.Unsigned);
        Assert.False(fraction.WholeNumber);
        Assert.False(fraction.Unsigned);
        Assert.True(row.WholeNumber);
        Assert.True(row.Unsigned);

        var wire = JsonSerializer.Serialize(editorsType, JsonSerializerOptions.Web);
        Assert.Contains("\"wholeNumber\":true", wire, StringComparison.Ordinal);
        Assert.Contains("\"unsigned\":true", wire, StringComparison.Ordinal);

        // Canonical number templates stand in Regions even before any catalog is bound.
        NodesComponent bareCanvas = new();
        _ = Editor<NumberInputComponent>(bareCanvas, UIGraphRegions.EditorNumber);
        _ = Editor<NumberInputComponent>(bareCanvas, UIGraphRegions.EditorListNumber);
    }

    [Fact]
    public void AFieldThatWearsNoCaptionOfItsOwnIsNamedByItsPin()
    {
        UINodeCatalog catalog = Catalog();
        Assert.True(catalog.TryGetType(nameof(EditorsNode), out UINodeType editorsType));

        Assert.Equal("On", EditorsPin(editorsType, nameof(EditorsNode.On)).Title);
        Assert.Equal("Notes", EditorsPin(editorsType, nameof(EditorsNode.Notes)).Title);
        Assert.Equal("Write a note", EditorsPin(editorsType, nameof(EditorsNode.Notes)).Placeholder);
        Assert.Equal("Sizes", EditorsPin(editorsType, nameof(EditorsNode.Sizes)).Title);

        NodesComponent canvas = new();

        Assert.Equal(UIInputAppearance.Underline, Editor<NumberInputComponent>(canvas, UIGraphRegions.EditorNumber).Appearance);
        Assert.Equal(UIInputAppearance.Filled, Editor<TextAreaComponent>(canvas, UIGraphRegions.EditorTextArea).Appearance);
        Assert.Equal("—", Editor<NumberInputComponent>(canvas, UIGraphRegions.EditorNumber).Placeholder?.Key);
        Assert.Equal("—", Editor<TextAreaComponent>(canvas, UIGraphRegions.EditorTextArea).Placeholder?.Key);
        _ = Editor<CheckboxComponent>(canvas, UIGraphRegions.EditorBoolean);
    }

    [Fact]
    public async Task UINodeRunsReadsLiveCatalogFromGetterOrPropertyAcrossRuns()
    {
        UINodeCatalog activeCatalog = UINodeCatalog.FromTypes(typeof(BoundedNode));
        UINodeDocument sheet = new([new UINode("count", nameof(CountingNode))]);
        UINodeRuns runs = new("canvas", () => activeCatalog, () => sheet, next => sheet = next) { ShowRunPanel = true };

        UINodeRunOutcome? missingOutcome = await runs.RunAsync(static (_, _) => Task.CompletedTask, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);
        Assert.NotNull(missingOutcome?.Last);
        Assert.False(missingOutcome.Last.Success);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunMissingKind, ("type", nameof(CountingNode))), Failure(missingOutcome.Last, "count"));

        activeCatalog = Catalog();
        UINodeRunOutcome? loadedOutcome = await runs.RunAsync(static (_, _) => Task.CompletedTask, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);
        Assert.NotNull(loadedOutcome?.Last);
        Assert.True(loadedOutcome.Last.Success);
        Assert.Equal(1, sheet.Nodes[0].Values[nameof(CountingNode.Count)]);

        runs.Catalog = UINodeCatalog.FromTypes(typeof(BoundedNode));
        UINodeRunOutcome? unloadedOutcome = await runs.RunAsync(static (_, _) => Task.CompletedTask, Invoke, null, UIGraphArguments.RunReason, TestContext.Current.CancellationToken);
        Assert.NotNull(unloadedOutcome?.Last);
        Assert.False(unloadedOutcome.Last.Success);
        Assert.Equal(1, sheet.Nodes[0].Values[nameof(CountingNode.Count)]);
    }

    [Fact]
    public async Task TheCanvasIsAGroupItsOwnWordDescribes()
    {
        var html = await RenderedView.RenderRouteAsync<RulesWebStartup, RulesUIStartup>(Route, services: static services => _ = services.AddGraph());
        var viewport = RenderedView.TagWith(html, "class=\"ui-graph__viewport");

        Assert.Contains("role=\"group\"", viewport, StringComparison.Ordinal);
        Assert.Contains("aria-roledescription=\"canvas\"", viewport, StringComparison.Ordinal);
        Assert.DoesNotContain("role=\"application\"", html, StringComparison.Ordinal);

        var pickerList = RenderedView.TagWith(html, "class=\"ui-graph__picker-list");
        Assert.Contains("aria-label=", pickerList, StringComparison.Ordinal);
    }

    [Fact]
    public async Task PinOnlyAndDisplayInputsIgnoreClientValuesWhileChoicesAndWriteLimitsHold()
    {
        UINodeCatalog catalog = Catalog();
        UINodeDocument forged = JsonSerializer.Deserialize<UINodeDocument>("{\"nodes\":[{\"id\":\"gate\",\"type\":\"GatedInputsNode\",\"values\":{\"WiredOnly\":\"forged\",\"Preview\":\"forged\",\"Mode\":\"fast\"}}]}", JsonSerializerOptions.Web)!;
        UINodeNetwork network = catalog.Materialize(forged);
        GatedInputsNode materialized = Assert.IsType<GatedInputsNode>(Assert.Single(network.Nodes).Node);

        Assert.Equal("default", materialized.WiredOnly);
        Assert.Equal("idle", materialized.Preview);
        Assert.Equal("fast", materialized.Mode);

        UINodeDocument invalidStaticChoice = new([new UINode("gate", nameof(GatedInputsNode), values: Values((nameof(GatedInputsNode.Mode), "bogus")))]);
        UINodeRunResult refusedStatic = await new UINodeRunner(catalog).RunAsync(invalidStaticChoice, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Mode")), Failure(refusedStatic, "gate"));

        Dictionary<string, IReadOnlyList<UIChoice>> runtimeChoices = new(StringComparer.Ordinal)
        {
            ["models"] = [new UIChoice("claude", "Claude")]
        };
        UINodeDocument invalidDynamicChoice = new([new UINode("gate", nameof(GatedInputsNode), values: Values((nameof(GatedInputsNode.Model), "forged-model")))]);
        UINodeRunResult refusedDynamic = await new UINodeRunner(catalog) { PinChoices = runtimeChoices }.RunAsync(invalidDynamicChoice, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Model")), Failure(refusedDynamic, "gate"));

        UINodeDocument oversizedJson = JsonSerializer.Deserialize<UINodeDocument>("{\"nodes\":[{\"id\":\"b\",\"type\":\"BoundedNode\",\"values\":{\"Names\":[" + string.Join(',', Enumerable.Repeat("\"a\"", 1100)) + "]}}]}", JsonSerializerOptions.Web)!;
        UINodeRunResult refusedBudget = await new UINodeRunner(catalog).RunAsync(oversizedJson, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Names")), Failure(refusedBudget, "b"));

        UINodeDocument writeTooLong = new(
            [
                new UINode("source", nameof(LongPhraseNode)),
                new UINode("write", WriteTextNode.NodeKey, values: Values((nameof(WriteTextNode.Folder), "out"), (nameof(WriteTextNode.Name), "a.txt")))
            ],
            [new UINodeEdge("e1", "source", nameof(LongPhraseNode.Phrase), "write", nameof(WriteTextNode.Text))]
        );
        UINodeRunResult refusedWrite = await new UINodeRunner(UINodeCatalog.FromTypes(typeof(LongPhraseNode), typeof(WriteTextNode))) { MaxTextLength = 10 }.RunAsync(writeTooLong, TestContext.Current.CancellationToken);
        Assert.Contains("characters", Failure(refusedWrite, "write").Key, StringComparison.Ordinal);

        UINodeRunResult refusedWriteBody = await new UINodeRunner(UINodeCatalog.FromTypes(typeof(LongTextNode), typeof(WriteTextNode))) { MaxTextLength = 10 }.RunAsync(
            new UINodeDocument(
                [new UINode("source", nameof(LongTextNode)), new UINode("write", WriteTextNode.NodeKey, values: Values((nameof(WriteTextNode.Folder), "out"), (nameof(WriteTextNode.Name), "a.txt")))],
                [new UINodeEdge("e1", "source", nameof(LongTextNode.Text), "write", nameof(WriteTextNode.Text))]
            ),
            TestContext.Current.CancellationToken
        );
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunTooLong, ("pin", "Text")), Failure(refusedWriteBody, "source"));
    }

    [Fact]
    public async Task PinOnlyAndElementBudgetsHoldAcrossRuntimeCoercionNullsAndInferredCollections()
    {
        UINodeCatalog catalog = Catalog();
        using JsonDocument rawPayload = JsonDocument.Parse("{\"nodes\":[{\"id\":\"gate\",\"type\":\"GatedInputsNode\",\"values\":{\"WiredOnly\":\"forged\",\"NullableWiredOnly\":null,\"Preview\":\"forged\"}}]}");
        Assert.True(RecursiveValueCoercion.TryCoerce(rawPayload.RootElement, typeof(UINodeDocument), out var coercedObj));
        UINodeDocument coercedDoc = Assert.IsType<UINodeDocument>(coercedObj);
        GatedInputsNode coercedNode = Assert.IsType<GatedInputsNode>(Assert.Single(catalog.Materialize(coercedDoc).Nodes).Node);

        Assert.Equal("default", coercedNode.WiredOnly);
        Assert.Equal("kept", coercedNode.NullableWiredOnly);
        Assert.Equal("idle", coercedNode.Preview);

        UINode directNode = new("gate", nameof(GatedInputsNode), values: Values((nameof(GatedInputsNode.WiredOnly), "forged"), (nameof(GatedInputsNode.NullableWiredOnly), null)));
        GatedInputsNode directMaterialized = Assert.IsType<GatedInputsNode>(Assert.Single(catalog.Materialize(new UINodeDocument([directNode])).Nodes).Node);

        Assert.Equal("default", directMaterialized.WiredOnly);
        Assert.Equal("kept", directMaterialized.NullableWiredOnly);

        object?[] sixHundred = [.. Enumerable.Repeat<object?>("a", 600)];
        UINodeDocument splitBudget = new([new UINode("b", nameof(BoundedNode), values: Values(("Extra", sixHundred), (nameof(BoundedNode.Names), sixHundred)))]);
        UINodeRunResult refusedSplit = await new UINodeRunner(catalog).RunAsync(splitBudget, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Names")), Failure(refusedSplit, "b"));
    }

    [Fact]
    public async Task ChoiceInputsDefaultToNoPinAndEnforceAllowedChoicesOnOptedInEdges()
    {
        UINodeCatalog catalog = Catalog();
        Assert.True(catalog.TryGetType(nameof(GatedInputsNode), out UINodeType gatedType));

        Assert.False(Assert.Single(gatedType.Inputs, pin => pin.Name == nameof(GatedInputsNode.Mode)).HasPin);
        Assert.False(Assert.Single(gatedType.Inputs, pin => pin.Name == nameof(GatedInputsNode.Model)).HasPin);
        Assert.True(Assert.Single(gatedType.Inputs, pin => pin.Name == nameof(GatedInputsNode.WiredMode)).HasPin);
        Assert.True(Assert.Single(gatedType.Inputs, pin => pin.Name == nameof(GatedInputsNode.WiredModel)).HasPin);
        Assert.True(Assert.Single(gatedType.Inputs, pin => pin.Name == nameof(GatedInputsNode.WiredTags)).HasPin);

        _ = Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(ConflictingPinNode)));

        Dictionary<string, IReadOnlyList<UIChoice>> runtimeChoices = new(StringComparer.Ordinal)
        {
            ["models"] = [new UIChoice("claude", "Claude")],
            ["tags"] = [new UIChoice("safe", "Safe")]
        };

        UINodeDocument invalidWiredStatic = new(
            [new UINode("src", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "../../etc"))), new UINode("gate", nameof(GatedInputsNode))],
            [new UINodeEdge("e1", "src", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredMode))]
        );
        UINodeRunResult refusedStatic = await new UINodeRunner(catalog) { PinChoices = runtimeChoices }.RunAsync(invalidWiredStatic, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Wired mode")), Failure(refusedStatic, "gate"));

        UINodeDocument invalidWiredDynamic = new(
            [new UINode("src", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "forged-model"))), new UINode("gate", nameof(GatedInputsNode))],
            [new UINodeEdge("e1", "src", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredModel))]
        );
        UINodeRunResult refusedDynamic = await new UINodeRunner(catalog) { PinChoices = runtimeChoices }.RunAsync(invalidWiredDynamic, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Wired model")), Failure(refusedDynamic, "gate"));

        UINodeDocument invalidWiredMultiple = new(
            [new UINode("src", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "forged-tag"))), new UINode("gate", nameof(GatedInputsNode))],
            [new UINodeEdge("e1", "src", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredTags))]
        );
        UINodeRunResult refusedMultiple = await new UINodeRunner(catalog) { PinChoices = runtimeChoices }.RunAsync(invalidWiredMultiple, TestContext.Current.CancellationToken);
        Assert.Equal(UIPhrase.Of(UIGraphWords.RunOutOfBounds, ("pin", "Wired tags")), Failure(refusedMultiple, "gate"));

        UINodeDocument validWired = new(
            [
                new UINode("modeSrc", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "fast"))),
                new UINode("modelSrc", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "claude"))),
                new UINode("tagSrc", TextNode.NodeKey, values: Values((nameof(TextNode.Value), "safe"))),
                new UINode("gate", nameof(GatedInputsNode))
            ],
            [
                new UINodeEdge("e1", "modeSrc", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredMode)),
                new UINodeEdge("e2", "modelSrc", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredModel)),
                new UINodeEdge("e3", "tagSrc", nameof(TextNode.Result), "gate", nameof(GatedInputsNode.WiredTags))
            ]
        );
        UINodeRunResult acceptedWired = await new UINodeRunner(catalog) { PinChoices = runtimeChoices }.RunAsync(validWired, TestContext.Current.CancellationToken);
        Assert.True(acceptedWired.Success);
        Assert.True(acceptedWired.TryGetOutput("gate", nameof(GatedInputsNode.Result), out var output));
        Assert.Equal("default:idle:careful:fallback:fast:claude:safe", output);
    }

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(double.NegativeInfinity)]
    public void NonFiniteGraphCanvasDimensionsAndZoomsThrow(double nonFinite)
    {
        NodesComponent canvas = new();

        _ = Assert.Throws<ArgumentOutOfRangeException>(() => canvas.SetGridSize(nonFinite));
        _ = Assert.Throws<ArgumentOutOfRangeException>(() => canvas.SetCanvasHeight(nonFinite));
        _ = Assert.Throws<ArgumentOutOfRangeException>(() => canvas.SetZoomRange(nonFinite, 2));
        _ = Assert.Throws<ArgumentOutOfRangeException>(() => canvas.SetZoomRange(0.5, nonFinite));
    }

    [Fact]
    public async Task RandomNodeHandlesFullDoubleSpanWithoutOverflowAndRejectsNonFiniteBounds()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(RandomNode));

        foreach (var whole in new[] { false, true })
        {
            UINodeDocument wide = new([new UINode("rng", RandomNode.NodeKey, values: Values((nameof(RandomNode.From), -1e308), (nameof(RandomNode.To), 1e308), (nameof(RandomNode.Whole), whole), (nameof(RandomNode.Seed), 0)))]);
            UINodeRunResult wideResult = await new UINodeRunner(catalog).RunAsync(wide, TestContext.Current.CancellationToken);

            Assert.True(wideResult.Success);
            Assert.True(wideResult.TryGetOutput("rng", nameof(RandomNode.Value), out var drawnObj));
            var drawn = Assert.IsType<double>(drawnObj);
            Assert.True(double.IsFinite(drawn));
            Assert.InRange(drawn, -1e308, 1e308);
        }

        RandomNode nonFinite = new() { From = double.NaN, To = 10 };
        _ = Assert.Throws<UINodeFailureException>(() => nonFinite.Execute(null!));
    }

    [Fact]
    public void TheSaveEventIsThePackagesOwnName()
    {
        Assert.Equal("graph-save", GraphEvents.Save);
        Assert.Equal("graph-run", GraphEvents.Run);
    }

    private static UIPhrase Failure(UINodeRunResult result, string nodeId)
        => Assert.Single(result.Failures, failure => failure.NodeId == nodeId).Error;

    private static UINodePin EditorsPin(UINodeType editorsType, string name)
        => Assert.Single(editorsType.Inputs, pin => pin.Name == name);

    private static TComponent Editor<TComponent>(NodesComponent canvas, string region)
        => Assert.IsType<TComponent>(canvas.Regions[region]);

    private static UINodeCatalog Catalog()
        => UINodeCatalog.FromTypes(typeof(TextNode), typeof(LeakyNode), typeof(SayingNode), typeof(BoundedNode), typeof(LongTextNode), typeof(CountingNode), typeof(SlowNode), typeof(EditorsNode), typeof(JoinNode), typeof(ReplaceNode), typeof(MatchNode), typeof(GatedInputsNode));

    private static Func<IReadOnlyList<ClientEffect>, CancellationToken, Task> Collect(List<ClientEffect> sent)
        => (effects, _) =>
        {
            sent.AddRange(effects);
            return Task.CompletedTask;
        };

    private static Task Invoke(Action write, CancellationToken cancellationToken)
    {
        write();
        return Task.CompletedTask;
    }

    private static Dictionary<string, object?> Values(params (string Name, object? Value)[] values)
    {
        Dictionary<string, object?> map = [with(StringComparer.Ordinal)];

        foreach ((var name, var value) in values)
            map[name] = value;

        return map;
    }

    [GraphNode]
    internal sealed class LeakyNode : IGraphNode
    {
        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => throw new InvalidOperationException("No such table: dbo.Secrets at Server=10.0.0.5");
    }

    [GraphNode]
    internal sealed class SayingNode : IGraphNode
    {
        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => throw new UINodeFailureException("The value is not one this node takes.");
    }

    [GraphNode]
    internal sealed class BoundedNode : IGraphNode
    {
        [GraphInput(MaxLength = 3)]
        public string Name { get; set; } = string.Empty;

        [GraphInput(Min = 0, Max = 10)]
        public double Amount { get; set; }

        [GraphInput(MaxLength = 3)]
        public string[] Names { get; set; } = [];

        [GraphOutput]
        public string Result { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Result = Name;
    }

    [GraphNode]
    internal sealed class LongTextNode : IGraphNode
    {
        [GraphOutput]
        public string Text { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Text = new string('a', 12);
    }

    [GraphNode]
    internal sealed class LongPhraseNode : IGraphNode
    {
        [GraphOutput]
        public object? Phrase { get; set; }

        public void Execute(UINodeRunContext context)
            => Phrase = UIPhrase.Text(new string('x', 20));
    }

    [GraphNode]
    internal sealed class CountingNode : IGraphNode
    {
        [GraphInput(State = true)]
        public int Count { get; set; }

        [GraphOutput]
        public int Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = ++Count;
    }

    [GraphNode]
    internal sealed class SlowNode : IGraphNodeAsync
    {
        [GraphOutput]
        public double Result { get; set; }

        public async ValueTask ExecuteAsync(UINodeRunContext context, CancellationToken cancellationToken)
            => await Task.Delay(Timeout.Infinite, cancellationToken).ConfigureAwait(false);
    }

    [GraphNode]
    internal sealed class EditorsNode : IGraphNode
    {
        [GraphInput]
        public int Count { get; set; }

        [GraphInput]
        public uint Size { get; set; }

        [GraphInput]
        public double Share { get; set; }

        [GraphInput]
        public List<uint> Sizes { get; set; } = [];

        [GraphInput]
        public bool On { get; set; }

        [GraphInput(MaxLines = 3, Placeholder = "Write a note")]
        public string Notes { get; set; } = string.Empty;

        [GraphOutput]
        public double Result { get; set; }

        public void Execute(UINodeRunContext context)
            => Result = Count;
    }

    [GraphNode]
    internal sealed class GatedInputsNode : IGraphNode
    {
        [GraphInput(PinOnly = true)]
        public string WiredOnly { get; set; } = "default";

        [GraphInput(PinOnly = true)]
        public string? NullableWiredOnly { get; set; } = "kept";

        [GraphInput(Display = true)]
        public string Preview { get; set; } = "idle";

        [GraphInput(Choices = ["fast", "careful"])]
        public string Mode { get; set; } = "careful";

        [GraphInput(ChoicesKey = "models", Choices = ["fallback"])]
        public string Model { get; set; } = "fallback";

        [GraphInput(Choices = ["fast", "careful"], HasPin = true)]
        public string WiredMode { get; set; } = "careful";

        [GraphInput(ChoicesKey = "models", Choices = ["fallback"], HasPin = true)]
        public string WiredModel { get; set; } = "fallback";

        [GraphInput(ChoicesKey = "tags", Multiple = true)]
        public string[] WiredTags { get; set; } = [];

        [GraphOutput]
        public string Result { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
            => Result = $"{WiredOnly}:{Preview}:{Mode}:{Model}:{WiredMode}:{WiredModel}:{string.Join(',', WiredTags)}";
    }

    [GraphNode]
    internal sealed class ConflictingPinNode : IGraphNode
    {
        [GraphInput(HasPin = true, NoPin = true)]
        public string Broken { get; set; } = string.Empty;

        public void Execute(UINodeRunContext context)
        {
        }
    }

    private sealed class RulesUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => application.Route<RulesView, CatalogController>(Route);
    }

    private sealed class RulesWebStartup : WebStartupBase<RulesUIStartup>;

    private sealed class RulesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.rules";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent().AddChild(new NodesComponent("canvas"));
    }
}
