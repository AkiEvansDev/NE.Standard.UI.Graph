using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using NE.Standard.UI.Abstractions.Effects;
using NE.Standard.UI.Abstractions.Navigation;
using NE.Standard.UI.Abstractions.Recursive;
using NE.Standard.UI.Application;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Authoring.Views;
using NE.Standard.UI.Compiled.Models;
using NE.Standard.UI.Components.BuiltIns.Layouts;
using NE.Standard.UI.Controllers;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Primitives.Binding;
using NE.Standard.UI.Primitives.Json;
using NE.Standard.UI.Shell.Commands;
using NE.Standard.UI.Shell.Hosting;
using NE.Standard.UI.Shell.Navigation;
using NE.Standard.UI.Shell.Runtime;
using NE.Standard.UI.Shell.Sessions;
using NE.Standard.UI.Shell.Updates.Client;
using NE.Standard.UI.Shell.Updates.Server;
using NE.Standard.UI.Startup;
using NE.Standard.UI.Web.Graph;
using NE.Standard.UI.Web.Renderers.DI;
using NE.Standard.UI.Web.Startup;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// Structural value equality on Graph documents and suppression of unchanged <c>OnSubmit</c> auto-save echoes back to the submitting client (#309).
/// </summary>
public sealed partial class GraphHeldDocumentTests
{
    private const string Route = "/held-nodes";
    private const string FormId = "nodes-form";
    private static readonly JsonSerializerOptions Wire = UIWireJson.CreateOptions();
    private static readonly string[] SampleTags = ["alpha", "beta"];

    [Fact]
    public void NodeDocumentValueEqualityMatchesWireRoundTripAndDetectsMutations()
    {
        UINode node = new(
            "n1",
            "calc.add",
            x: 64,
            y: 128,
            values: new Dictionary<string, object?>
            {
                ["Count"] = 6,
                ["Scale"] = 2.5d,
                ["Title"] = "Sum",
                ["Tags"] = SampleTags,
                ["Numbers"] = new List<int> { 2, 4, 8 },
                ["Meta"] = new Dictionary<string, object?> { ["Step"] = 4, ["Active"] = true }
            },
            title: "Adder",
            color: "#006E64",
            pinned: true,
            collapsed: false,
            width: 240,
            height: 160,
            enabled: true
        );
        UINodeEdge edge = new("e1", "n1", "Result", "n2", "Input", [new UIGraphPoint(96, 160)]);
        UIGraphGroup group = new("g1", 32, 64, 320, 240, "Math", "#006E64", pinned: false);
        UINodeDocument original = new(
            [node, new UINode("n2", "calc.out", x: 384, y: 128)],
            [edge],
            [group],
            key: "sheet-main",
            parameters: [new UINodeParameter("n1", "Count")]
        );

        UINodeDocument? roundTripped = JsonSerializer.Deserialize<UINodeDocument>(JsonSerializer.Serialize(original, Wire), Wire);

        Assert.NotNull(roundTripped);
        Assert.Equal(original, roundTripped);
        Assert.Equal(original.GetHashCode(), roundTripped.GetHashCode());

        UINodeDocument moved = new(
            [new UINode("n1", "calc.add", x: 96, y: 128, values: node.Values, title: node.Title, color: node.Color, pinned: node.Pinned, collapsed: node.Collapsed, width: node.Width, height: node.Height, enabled: node.Enabled), original.Nodes[1]],
            original.Edges,
            original.Groups,
            key: "sheet-main",
            parameters: original.Parameters
        );

        Assert.NotEqual(original, moved);
        Assert.NotEqual(original, original.WithValue("n1", "Count", 8));
    }

    [Fact]
    public void LayeredAndProductionDocumentsCompareStructurally()
    {
        UIGraphDocument layered = new UIGraphDocument(
            [new UIGraphPlacement("a", 64, 96, pinned: true)],
            [new UIGraphRoute("a>b", [new UIGraphPoint(128, 96)])],
            [new UIGraphGroup("g1", 0, 0, 256, 192, "Stage")],
            new UIGraphDraft([new UIGraphNodeDraft("a", "Start", color: "#006E64")], ["legacy"])
        ).WithKey("layered-1");

        UIGraphDocument? layeredWire = JsonSerializer.Deserialize<UIGraphDocument>(JsonSerializer.Serialize(layered, Wire), Wire);

        Assert.NotNull(layeredWire);
        Assert.Equal(layered, layeredWire);
        Assert.Equal(layered.GetHashCode(), layeredWire.GetHashCode());
        Assert.NotEqual(layered, layered.WithoutDraft());

        UIProductionDocument production = new UIProductionDocument(
            [new UIGraphPlacement("iron-plate", 160, 64)],
            [new UIGraphRoute("smelt", [new UIGraphPoint(80, 64)])],
            [new UIGraphGroup("smelting", 0, 0, 320, 160)],
            new UIProductionDraft(
                [new UIResourceDraft("iron-plate", "Iron Plate", unit: "kg", cost: 4, created: true)],
                [new UICraftDraft("smelt", "Smelt", ingredients: [new UICraftAmount("iron-ore", 2)], products: [new UICraftAmount("iron-plate", 2)], time: TimeSpan.FromSeconds(4))],
                ["old-craft"]
            ),
            new UIProductionPlanRequest([new UIProductionTarget("iron-plate", 12)], UIProductionPeriod.Minute, UIProductionObjective.LeastCost, ["coal"])
        ).WithKey("prod-1");

        UIProductionDocument? productionWire = JsonSerializer.Deserialize<UIProductionDocument>(JsonSerializer.Serialize(production, Wire), Wire);

        Assert.NotNull(productionWire);
        Assert.Equal(production, productionWire);
        Assert.Equal(production.GetHashCode(), productionWire.GetHashCode());
        Assert.NotEqual(production, production.WithoutDraft());
    }

    [Fact]
    public async Task OnSubmitAutoSaveSuppressesUnchangedDocumentEchoToWriterWhileDeliveringToOtherTabsAndEchoingServerMutations()
    {
        ServiceCollection services = new();

        _ = services.AddLogging();
        _ = services.AddStandardRenderers();
        _ = services.AddGraph();

        WebStartupBuilder.Configure<HeldNodesWebStartup, HeldNodesUIStartup>(services);

        await using ServiceProvider provider = services.BuildServiceProvider(validateScopes: true);
        IUIHost host = provider.GetRequiredService<IUIHost>();

        UIViewResolution firstTab = await ResolveAsync(host, sessionId: null, windowId: "tab-writer");
        RuntimeResolution writer = await host.AttachRuntimeAsync(firstTab, "tab-writer", TestContext.Current.CancellationToken);

        UIViewResolution secondTab = await ResolveAsync(host, firstTab.Session.SessionId, windowId: "tab-reader");
        RuntimeResolution reader = await host.AttachRuntimeAsync(secondTab, "tab-reader", TestContext.Current.CancellationToken);

        Assert.Same(writer.Runtime, reader.Runtime);

        CompiledUIBinding valueBinding = Assert.Single(writer.CompiledView.Bindings.All, static binding => binding.Mode == UIBindingMode.OnSubmit);
        CompiledUIEvent saveEvent = Assert.Single(writer.CompiledView.Events.All, static registered => registered.Command == nameof(HeldNodesController.Save));
        HeldNodesController controller = Assert.IsType<HeldNodesController>(writer.Runtime!.Controller);

        // Drain initial attach state before exercising client drags.
        _ = await host.FlushAsync(writer.Handle, TestContext.Current.CancellationToken);

        UINodeDocument dragged = new([new UINode("n1", "calc", x: 160, y: 96, values: new Dictionary<string, object?> { ["Count"] = 4 })]);
        var wireValue = ObjectToInferredTypesConverter.ToInferredValue(JsonSerializer.SerializeToElement(dragged, Wire));

        _ = await host.ProcessChangeSetAsync(writer.Handle, new ClientChangeSet { Updates = [new ClientValueUIUpdate { Address = valueBinding.Address, Value = wireValue }] }, TestContext.Current.CancellationToken);
        _ = await host.ProcessEventAsync(writer.Handle, new UICommandRequest { EventId = saveEvent.Id, DynamicParameters = ["auto"] }, TestContext.Current.CancellationToken);

        ServerChangeSet unchangedFlush = await host.FlushAsync(writer.Handle, TestContext.Current.CancellationToken);
        ServerValueUIUpdate heldUpdate = Assert.Single(unchangedFlush.Updates.OfType<ServerValueUIUpdate>(), update => update.Address.Equals(valueBinding.Address));

        Assert.Equal(1, controller.Saves);
        Assert.Equal(writer.Handle.Instance.Id, heldUpdate.ExceptInstanceId);
        Assert.DoesNotContain(unchangedFlush.For(writer.Handle.Instance.Id).Updates.OfType<ServerValueUIUpdate>(), update => update.Address.Equals(valueBinding.Address));
        Assert.Contains(unchangedFlush.For(reader.Handle.Instance.Id).Updates.OfType<ServerValueUIUpdate>(), update => update.Address.Equals(valueBinding.Address) && Equals(update.Value, dragged));

        // When the server mutates the saved document inside OnSave, the writer must receive the rewritten value.
        await writer.Runtime.InvokeAsync(() => controller.RewriteOnSave = true, TestContext.Current.CancellationToken);
        _ = await host.FlushAsync(writer.Handle, TestContext.Current.CancellationToken);

        UINodeDocument draggedAgain = new([new UINode("n1", "calc", x: 224, y: 96, values: new Dictionary<string, object?> { ["Count"] = 4 })]);
        var secondWireValue = ObjectToInferredTypesConverter.ToInferredValue(JsonSerializer.SerializeToElement(draggedAgain, Wire));

        _ = await host.ProcessChangeSetAsync(writer.Handle, new ClientChangeSet { Updates = [new ClientValueUIUpdate { Address = valueBinding.Address, Value = secondWireValue }] }, TestContext.Current.CancellationToken);
        _ = await host.ProcessEventAsync(writer.Handle, new UICommandRequest { EventId = saveEvent.Id, DynamicParameters = ["auto"] }, TestContext.Current.CancellationToken);

        ServerChangeSet mutatedFlush = await host.FlushAsync(writer.Handle, TestContext.Current.CancellationToken);
        ServerValueUIUpdate mutatedUpdate = Assert.Single(mutatedFlush.Updates.OfType<ServerValueUIUpdate>(), update => update.Address.Equals(valueBinding.Address));

        Assert.Null(mutatedUpdate.ExceptInstanceId);
        Assert.Contains(mutatedFlush.For(writer.Handle.Instance.Id).Updates.OfType<ServerValueUIUpdate>(), update => update.Address.Equals(valueBinding.Address) && Equals(update.Value, controller.Sheet));
    }

    [Fact]
    public async Task ReadOnlyNodesCanvasAllowsNodeClickRunAndStopWhileRefusingOrdinarySaveAndDocumentWrites()
    {
        const string readOnlyRoute = "/readonly-nodes";
        ServiceCollection services = new();
        _ = services.AddLogging();
        _ = services.AddStandardRenderers();
        _ = services.AddGraph();
        WebStartupBuilder.Configure<ReadOnlyNodesWebStartup, ReadOnlyNodesUIStartup>(services);

        await using ServiceProvider provider = services.BuildServiceProvider(validateScopes: true);
        IUIHost host = provider.GetRequiredService<IUIHost>();

        UIViewResolution view = await host.ResolveViewAsync(
            new UINavigationRequest { Route = readOnlyRoute },
            new UserSessionInitData { ConnectionId = Guid.NewGuid().ToString("N"), ClientWindowId = "tab-ro" },
            UIViewRequestPhase.Open,
            TestContext.Current.CancellationToken);
        RuntimeResolution runtime = await host.AttachRuntimeAsync(view, "tab-ro", TestContext.Current.CancellationToken);
        _ = await host.FlushAsync(runtime.Handle, TestContext.Current.CancellationToken);

        ReadOnlyNodesController controller = Assert.IsType<ReadOnlyNodesController>(runtime.Runtime!.Controller);
        CompiledUIBinding valueBinding = Assert.Single(runtime.CompiledView.Bindings.All, static binding => binding.Mode == UIBindingMode.TwoWay && binding.Address.Property.Name == "Value");
        CompiledUIEvent clickEvent = Assert.Single(runtime.CompiledView.Events.All, static ev => ev.Address.EventName == GraphEvents.NodeClick);
        CompiledUIEvent runEvent = Assert.Single(runtime.CompiledView.Events.All, static ev => ev.Address.EventName == GraphEvents.Run);
        CompiledUIEvent saveEvent = Assert.Single(runtime.CompiledView.Events.All, static ev => ev.Address.EventName == GraphEvents.Save);
        CompiledUIEvent stopEvent = Assert.Single(runtime.CompiledView.Events.All, static ev => ev.Address.EventName == GraphEvents.RunStop);

        // Node click, Run, Run all, and Stop succeed on a read-only NodesComponent while ShowRunPanel is true.
        _ = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = clickEvent.Id, DynamicParameters = ["n1"] }, TestContext.Current.CancellationToken);
        Assert.Equal(["n1"], controller.ClickedNodes);

        _ = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = runEvent.Id, DynamicParameters = [UIGraphArguments.RunReason] }, TestContext.Current.CancellationToken);
        _ = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = runEvent.Id, DynamicParameters = [UIGraphArguments.RunAllReason] }, TestContext.Current.CancellationToken);
        Assert.Equal([UIGraphArguments.RunReason, UIGraphArguments.RunAllReason], controller.RunReasons);

        _ = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = stopEvent.Id, DynamicParameters = [] }, TestContext.Current.CancellationToken);
        Assert.Equal(1, controller.Stops);

        // Every graph-save invocation (even carrying RunReason) and client document writes remain strictly refused on a read-only canvas.
        UICommandExecutionResult refusedRunSave = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = saveEvent.Id, DynamicParameters = [UIGraphArguments.RunReason] }, TestContext.Current.CancellationToken);
        UICommandExecutionResult refusedAuto = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = saveEvent.Id, DynamicParameters = ["auto"] }, TestContext.Current.CancellationToken);
        UICommandExecutionResult refusedManual = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = saveEvent.Id, DynamicParameters = [string.Empty] }, TestContext.Current.CancellationToken);
        Assert.True(refusedRunSave.Refused);
        Assert.False(refusedRunSave.Command.Success);
        Assert.True(refusedAuto.Refused);
        Assert.False(refusedAuto.Command.Success);
        Assert.True(refusedManual.Refused);
        Assert.False(refusedManual.Command.Success);
        Assert.Empty(controller.SaveReasons);

        // Turning off bound ShowRunPanel closes both graph-run and run-stop on the server.
        await runtime.Runtime.InvokeAsync(() => controller.RunPanelOpen = false, TestContext.Current.CancellationToken);
        UICommandExecutionResult refusedRunPanelOff = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = runEvent.Id, DynamicParameters = [UIGraphArguments.RunReason] }, TestContext.Current.CancellationToken);
        UICommandExecutionResult refusedStopPanelOff = await host.ProcessEventAsync(runtime.Handle, new UICommandRequest { EventId = stopEvent.Id, DynamicParameters = [] }, TestContext.Current.CancellationToken);
        Assert.True(refusedRunPanelOff.Refused);
        Assert.True(refusedStopPanelOff.Refused);
        Assert.Equal([UIGraphArguments.RunReason, UIGraphArguments.RunAllReason], controller.RunReasons);
        Assert.Equal(1, controller.Stops);

        UINodeDocument forged = new([new UINode("forged", "calc", x: 99, y: 99)]);
        var forgedWire = ObjectToInferredTypesConverter.ToInferredValue(JsonSerializer.SerializeToElement(forged, Wire));
        _ = await host.ProcessChangeSetAsync(runtime.Handle, new ClientChangeSet { Updates = [new ClientValueUIUpdate { Address = valueBinding.Address, Value = forgedWire }] }, TestContext.Current.CancellationToken);
        Assert.NotEqual(forged, controller.Sheet);
    }

    [Fact]
    public async Task TemplatedNodeRunsTargetsScopedDynamicParametersOnAllRunEffects()
    {
        UINodeDocument sheet = new([new UINode("n1", TextNode.NodeKey, values: new Dictionary<string, object?> { [nameof(TextNode.Value)] = "hi" })]);
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(TextNode));
        UINodeRuns runs = new("sheet", catalog, () => sheet, next => sheet = next) { ShowRunPanel = true };
        List<ClientEffect> effects = [];

        UINodeRunOutcome? outcome = await runs.RunAsync(
            (batch, _) =>
            {
                effects.AddRange(batch);
                return Task.CompletedTask;
            },
            (work, _) =>
            {
                work();
                return Task.CompletedTask;
            },
            services: null,
            UIGraphArguments.RunReason,
            ["tab-b"],
            TestContext.Current.CancellationToken);

        Assert.NotNull(outcome);
        Assert.NotEmpty(effects);
        Assert.All(effects.OfType<TargetedClientEffect>(), static effect =>
        {
            Assert.Equal("sheet", effect.Target.Id);
            Assert.Equal(["tab-b"], effect.Target.DynamicParameters);
        });
    }

    private sealed class ReadOnlyNodesUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
            => _ = application.Route<ReadOnlyNodesView, ReadOnlyNodesController>("/readonly-nodes");
    }

    private sealed class ReadOnlyNodesWebStartup : WebStartupBase<ReadOnlyNodesUIStartup>;

    private sealed class ReadOnlyNodesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.readonly-nodes";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("sheet")
                    .SetIsReadOnly(true)
                    .BindShowRunPanel<ReadOnlyNodesController>(static x => x.RunPanelOpen)
                    .BindValue<ReadOnlyNodesController>(static x => x.Sheet, mode: UIBindingMode.TwoWay)
                    .OnNodeClick(nameof(ReadOnlyNodesController.NodeClicked), "nodeId")
                    .OnRun(nameof(ReadOnlyNodesController.Run), UIGraphArguments.Reason("reason"))
                    .OnSave(nameof(ReadOnlyNodesController.Save), UIGraphArguments.Reason("reason"))
                    .OnStop(nameof(ReadOnlyNodesController.Stop))
                );
    }

    private sealed partial class ReadOnlyNodesController : UIControllerBase
    {
        [RecursiveMember]
        public partial UINodeDocument Sheet { get; set; } = new([new UINode("n1", "calc", x: 32, y: 32)]);

        [RecursiveMember]
        public partial bool RunPanelOpen { get; set; } = true;

        public List<string> ClickedNodes { get; } = [];

        public List<string> RunReasons { get; } = [];

        public List<string> SaveReasons { get; } = [];

        public int Stops { get; private set; }

        [UICommand]
        public void NodeClicked(string nodeId)
            => ClickedNodes.Add(nodeId);

        [UICommand]
        public void Run(string reason)
            => RunReasons.Add(reason);

        [UICommand]
        public void Save(string reason)
            => SaveReasons.Add(reason);

        [UICommand]
        public void Stop()
            => Stops++;
    }

    private static Task<UIViewResolution> ResolveAsync(IUIHost host, string? sessionId, string windowId)
        => host.ResolveViewAsync(
            new UINavigationRequest { Route = Route },
            new UserSessionInitData { SessionId = sessionId, ConnectionId = Guid.NewGuid().ToString("N"), ClientWindowId = windowId },
            UIViewRequestPhase.Open,
            TestContext.Current.CancellationToken
        );

    private sealed class HeldNodesUIStartup : UIStartupBase
    {
        protected override void ConfigureApplication(UIApplicationBuilder application)
        {
            _ = application.ConfigurePersistence(static options =>
            {
                options.Lifetime = UIRuntimeLifetime.PerClient;
                // Parked so the background flush timer cannot drain updates before the test's explicit FlushAsync calls.
                options.FlushSchedulerInterval = Timeout.InfiniteTimeSpan;
                options.CleanupInterval = TimeSpan.FromHours(1);
            });
            _ = application.Route<HeldNodesView, HeldNodesController>(Route);
        }
    }

    private sealed class HeldNodesWebStartup : WebStartupBase<HeldNodesUIStartup>;

    private sealed class HeldNodesView : UIViewBase, IUIViewDefinition
    {
        public static string ViewKey => "test.graph.held-nodes";

        protected override IVisualComponent CreateContent()
            => new StackPanelComponent()
                .AddChild(new NodesComponent("sheet")
                    .SetFormId(FormId)
                    .SetAutoSave(true)
                    .BindValue<HeldNodesController>(static x => x.Sheet, mode: UIBindingMode.OnSubmit)
                    .OnSave(nameof(HeldNodesController.Save))
                );
    }

    private sealed partial class HeldNodesController : UIControllerBase
    {
        [RecursiveMember]
        public partial UINodeDocument Sheet { get; set; } = new([new UINode("n1", "calc", x: 32, y: 32, values: new Dictionary<string, object?> { ["Count"] = 4 })]);

        [RecursiveMember]
        public partial bool RewriteOnSave { get; set; }

        public int Saves { get; private set; }

        [UICommand]
        public void Save()
        {
            Saves++;

            if (RewriteOnSave)
                Sheet = Sheet.WithValue("n1", "Count", 42);
        }
    }
}
