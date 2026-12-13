using System.Collections.Generic;

namespace DemoApp.Graph.Planner;

/// <summary>
/// The starter factory catalogue and sample builds loaded when a fresh planner database is created or when the viewer asks to restore them.
/// </summary>
public static class PlannerSeed
{
    private const string Ores = "var(--ui-color-series-7)";
    private const string Plates = "var(--ui-color-series-1)";
    private const string Copper = "var(--ui-color-series-2)";
    private const string Parts = "var(--ui-color-series-3)";
    private const string Polymers = "var(--ui-color-series-4)";
    private const string Cells = "var(--ui-color-series-5)";
    private const string Fluids = "var(--ui-color-series-6)";
    private const string Systems = "var(--ui-color-series-8)";

    private static readonly Dictionary<string, PictureRecord> NoPictures = [];

    /// <summary>Loads the starter resources and builds into <paramref name="store"/> when the database holds neither yet.</summary>
    public static void SeedIfEmpty(PlannerStore store)
    {
        System.ArgumentNullException.ThrowIfNull(store);

        if (store.IsEmpty())
            _ = Load(store);
    }

    /// <summary>Merges the starter resources and builds by id into <paramref name="store"/>, returning how many resources were loaded.</summary>
    public static int Load(PlannerStore store)
    {
        System.ArgumentNullException.ThrowIfNull(store);

        ResourceRecord[] resources = Resources();
        store.ImportResources(resources, NoPictures, replace: false);
        store.ImportBuilds(Builds(), replace: false);

        return resources.Length;
    }

    private static ResourceRecord[] Resources()
        =>
        [
            Raw("iron-ore", "Iron ore", MaterialIcons.Landscape, Ores),
            Raw("copper-ore", "Copper ore", MaterialIcons.Diamond, Ores),
            Raw("coal", "Coal", MaterialIcons.Grain, Ores),
            Raw("crude-oil", "Crude oil", MaterialIcons.OilBarrel, Fluids),
            Raw("water", "Water", MaterialIcons.WaterDrop, Fluids),
            Made("iron-plate", "Iron plate", MaterialIcons.Layers, Plates, 2, 6.4, ("iron-ore", 2)),
            Made("copper-plate", "Copper plate", MaterialIcons.Hexagon, Copper, 2, 6.4, ("copper-ore", 2)),
            Made("steel", "Steel beam", MaterialIcons.Hardware, Plates, 2, 16, ("iron-plate", 8)),
            Made("petroleum", "Petroleum gas", MaterialIcons.Propane, Fluids, 40, 4, ("crude-oil", 80), ("water", 40)),
            Made("cable", "Copper cable", MaterialIcons.Cable, Copper, 2, 0.8, ("copper-plate", 1)),
            Made("gear", "Iron gear", MaterialIcons.Settings, Parts, 2, 1.2, ("iron-plate", 4)),
            Made("plastic", "Plastic bar", MaterialIcons.Category, Polymers, 2, 1.6, ("petroleum", 20), ("coal", 2)),
            Made("circuit", "Electronic circuit", MaterialIcons.Memory, Parts, 2, 1.2, ("iron-plate", 2), ("cable", 6)),
            Made("advanced-circuit", "Advanced circuit", MaterialIcons.Memory, Polymers, 2, 8, ("circuit", 4), ("plastic", 4), ("cable", 8)),
            Made("battery", "Battery cell", MaterialIcons.BatteryChargingFull, Cells, 2, 8, ("iron-plate", 2), ("copper-plate", 2), ("petroleum", 20)),
            Made("control-unit", "Rocket control unit", MaterialIcons.RocketLaunch, Systems, 1, 24, ("advanced-circuit", 2), ("battery", 2), ("steel", 2), ("gear", 4))
        ];

    private static ResourceRecord Raw(string id, string name, string icon, string color)
        => new(id, name, icon, color, PlannerStore.DefaultOutput, PlannerStore.DefaultSeconds, []);

    private static ResourceRecord Made(string id, string name, string icon, string color, int output, double seconds, params (string IngredientId, double Amount)[] ingredients)
    {
        AmountRecord[] rows = new AmountRecord[ingredients.Length];

        for (var i = 0; i < ingredients.Length; i++)
            rows[i] = new AmountRecord($"{id}-in-{i + 1}", ingredients[i].IngredientId, ingredients[i].Amount);

        return new ResourceRecord(id, name, icon, color, output, seconds, rows);
    }

    private static BuildRecord[] Builds()
        =>
        [
            Build("sample-electronics", "Electronics line", UIProductionPeriod.Minute, UIProductionObjective.LeastRaw, true, null, ("circuit", 120), ("advanced-circuit", 24)),
            Build("sample-control", "Control module", UIProductionPeriod.Minute, UIProductionObjective.LeastRaw, false, null, ("control-unit", 6)),
            Build("sample-outpost", "Outpost kit", UIProductionPeriod.Minute, UIProductionObjective.LeastTime, false, ["plastic"], ("advanced-circuit", 20), ("battery", 20), ("steel", 16))
        ];

    private static BuildRecord Build(string id, string name, UIProductionPeriod period, UIProductionObjective objective, bool pinned, IReadOnlyList<string>? bought, params (string ResourceId, double Amount)[] goals)
    {
        AmountRecord[] rows = new AmountRecord[goals.Length];

        for (var i = 0; i < goals.Length; i++)
            rows[i] = new AmountRecord($"{id}-goal-{i + 1}", goals[i].ResourceId, goals[i].Amount);

        return new BuildRecord(id, name, rows, period, objective, bought, pinned);
    }
}
