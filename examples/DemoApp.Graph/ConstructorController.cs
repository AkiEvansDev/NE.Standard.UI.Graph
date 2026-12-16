using System;
using System.Globalization;

namespace DemoApp.Graph;

/// <summary>
/// Backing state for <see cref="ProductionGraphComponent"/> in <see cref="UIProductionMode.Constructor"/> mode.
/// </summary>
internal sealed partial class ConstructorController : UIControllerBase
{
    public const string CanvasId = "production-constructor";
    public const string CanvasForm = "constructor-form";

    [RecursiveMember(false)]
    public RecursiveCollection<UIProductionEntry> Catalogue { get; } = [.. SeedCatalogue()];

    [RecursiveMember]
    public partial UIProductionDocument Document { get; set; } = UIProductionDocument.Empty;

    [RecursiveMember]
    public partial bool ReadOnly { get; set; }

    [RecursiveMember]
    public partial UIGraphDirection Direction { get; set; } = UIGraphDirection.LeftToRight;

    [RecursiveMember]
    public partial UIPhrase Status { get; set; } = new("planner.constructor.status.start");

    [UICommand]
    public void Save()
    {
        UIProductionDraft draft = Document.Draft;
        if (!draft.IsEmpty)
            _ = draft.ApplyTo(Catalogue, editStructure: !ReadOnly, UIProductionMode.Constructor);

        Document = Document.WithoutDraft();
        Status = UIPhrase.Of(
            "planner.constructor.status.saved",
            ("time", DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture)),
            ("entries", Catalogue.Count)
        );
    }

    [UICommand]
    public UICommandResult ResetCatalogue()
    {
        Catalogue.Clear();
        foreach (UIProductionEntry entry in SeedCatalogue())
            Catalogue.Add(entry);

        Document = UIProductionDocument.Empty;
        Status = new UIPhrase("planner.constructor.status.start");
        return UICommandResult.Ok([new DiscardFormEffect(CanvasForm)]);
    }

    private static UIProductionEntry[] SeedCatalogue()
        =>
        [
            new UIResource("quartz") { Title = "Quartz Ore", Icon = MaterialIcons.Diamond, Color = "var(--ui-color-series-3)" },
            new UIResource("copper") { Title = "Copper Ingot", Icon = MaterialIcons.Hexagon, Color = "var(--ui-color-series-4)" },
            new UIResource("scrap") { Title = "Silicon Scrap", Icon = MaterialIcons.BlurOn, Color = "var(--ui-color-series-2)" },
            new UIResource("wafer") { Title = "Silicon Wafer", Icon = MaterialIcons.Layers, Color = "var(--ui-color-series-1)" },
            new UIResource("wire") { Title = "Copper Wire", Icon = MaterialIcons.Cable, Color = "var(--ui-color-series-4)" },
            new UIResource("chip") { Title = "Microchip", Icon = MaterialIcons.Memory, Color = "var(--ui-color-series-5)" },
            new UICraft("refine-wafer")
            {
                Title = "Crystal slicing",
                Ingredients = [new UICraftAmount("quartz", 2)],
                Products = [new UICraftAmount("wafer", 1)],
                Time = TimeSpan.FromSeconds(4)
            },
            new UICraft("recycle-wafer")
            {
                Title = "Scrap remelting",
                Ingredients = [new UICraftAmount("scrap", 4)],
                Products = [new UICraftAmount("wafer", 1)],
                Time = TimeSpan.FromSeconds(6)
            },
            new UICraft("draw-wire")
            {
                Title = "Wire drawing",
                Ingredients = [new UICraftAmount("copper", 1)],
                Products = [new UICraftAmount("wire", 3)],
                Time = TimeSpan.FromSeconds(2)
            },
            new UICraft("assemble-chip")
            {
                Title = "Lithography & bonding",
                Ingredients = [new UICraftAmount("wafer", 1), new UICraftAmount("wire", 3)],
                Products = [new UICraftAmount("chip", 1)],
                Time = TimeSpan.FromSeconds(8)
            }
        ];
}
