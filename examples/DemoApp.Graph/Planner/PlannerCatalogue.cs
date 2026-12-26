using System;
using System.Collections.Generic;
using NE.Colors;

namespace DemoApp.Graph.Planner;

/// <summary>
/// What the planner's resources are to the production graph: a resource each, and a craft for each recipe — and the glyphs and colours
/// a resource is dressed in.
/// </summary>
public static class PlannerCatalogue
{
    /// <summary>The glyph a new resource wears until another is picked.</summary>
    public const string DefaultIcon = MaterialIcons.Category;

    /// <summary>The glyphs a resource can wear, each with the key of the word the picker shows beside it; the host registers every one.</summary>
    public static readonly (string Glyph, string Title)[] Icons =
    [
        (MaterialIcons.Category, "planner.icon.shapes"),
        (MaterialIcons.Landscape, "planner.icon.ore"),
        (MaterialIcons.WaterDrop, "planner.icon.liquid"),
        (MaterialIcons.OilBarrel, "planner.icon.barrel"),
        (MaterialIcons.Propane, "planner.icon.gas"),
        (MaterialIcons.Grain, "planner.icon.powder"),
        (MaterialIcons.BlurOn, "planner.icon.dust"),
        (MaterialIcons.Hexagon, "planner.icon.ingot"),
        (MaterialIcons.Diamond, "planner.icon.crystal"),
        (MaterialIcons.Layers, "planner.icon.plates"),
        (MaterialIcons.Settings, "planner.icon.gear"),
        (MaterialIcons.Hardware, "planner.icon.tool"),
        (MaterialIcons.Cable, "planner.icon.cable"),
        (MaterialIcons.Memory, "planner.icon.chip"),
        (MaterialIcons.BatteryChargingFull, "planner.icon.battery"),
        (MaterialIcons.Science, "planner.icon.solution"),
        (MaterialIcons.Liquor, "planner.icon.bottle"),
        (MaterialIcons.Whatshot, "planner.icon.fuel"),
        (MaterialIcons.Egg, "planner.icon.seed"),
        (MaterialIcons.Grass, "planner.icon.plant"),
        (MaterialIcons.LocalFlorist, "planner.icon.flower"),
        (MaterialIcons.Medication, "planner.icon.capsule"),
        (MaterialIcons.Inventory2, "planner.icon.crate"),
        (MaterialIcons.RocketLaunch, "planner.icon.product")
    ];

    /// <summary>The theme's series under the canvas's own colour menu's words for them; none is the canvas's default.</summary>
    public static readonly (string Color, string Title)[] Colors =
    [
        ("var(--ui-color-series-1)", UIGraphWords.Blue),
        ("var(--ui-color-series-2)", UIGraphWords.Bronze),
        ("var(--ui-color-series-3)", UIGraphWords.Mint),
        ("var(--ui-color-series-4)", UIGraphWords.Rose),
        ("var(--ui-color-series-5)", UIGraphWords.Purple),
        ("var(--ui-color-series-6)", UIGraphWords.Teal),
        ("var(--ui-color-series-7)", UIGraphWords.Lavender),
        ("var(--ui-color-series-8)", UIGraphWords.Violet)
    ];

    public static OptionItem[] IconOptions()
        => Array.ConvertAll(Icons, static icon => new OptionItem { Id = icon.Glyph, Title = icon.Title, Icon = icon.Glyph });

    /// <summary>The colours as the select offers them, each with a dot of itself.</summary>
    public static OptionItem[] ColorOptions()
    {
        // An option's icon cannot name a CSS variable, so the dot takes the series the demo's theme leaves at the palette's default.
        IReadOnlyList<ColorVariant> series = new UIColorPalette().Series;
        OptionItem[] options = new OptionItem[Colors.Length];

        for (var i = 0; i < Colors.Length; i++)
            options[i] = new OptionItem { Id = Colors[i].Color, Title = Colors[i].Title, Icon = PlannerIcons.Swatch, IconColor = UIThemeColor.FromColorVariant(series[i]) };

        return options;
    }

    /// <summary>What a craft's key starts with, before the key of the resource it makes; no resource's own key may start so.</summary>
    public const string CraftPrefix = "make-";

    /// <summary>The craft that makes a resource, keyed by it: one recipe per resource.</summary>
    public static string CraftId(string resourceId)
        => CraftPrefix + resourceId;

    private readonly record struct EntrySpec(
        string Id,
        UIProductionEntryKind Kind,
        string Title,
        string? Icon,
        string? Image,
        string? Color,
        TimeSpan Time,
        IReadOnlyList<UICraftAmount> Ingredients,
        IReadOnlyList<UICraftAmount> Products);

    /// <summary>Every resource — its picture over its glyph when it has one — and a craft for each that has an ingredient picked; one with none is brought in.</summary>
    public static IReadOnlyList<UIProductionEntry> Entries(IReadOnlyList<ResourceRecord> resources, PlannerPictures pictures)
    {
        ArgumentNullException.ThrowIfNull(resources);
        ArgumentNullException.ThrowIfNull(pictures);

        List<EntrySpec> specs = BuildSpecs(resources, pictures);
        UIProductionEntry[] entries = new UIProductionEntry[specs.Count];

        for (var i = 0; i < specs.Count; i++)
            entries[i] = CreateEntry(specs[i]);

        return entries;
    }

    /// <summary>
    /// Brings a bound catalogue to <paramref name="resources"/> by key without constructing throwaway entries for surviving keys: what
    /// went is removed, what came is added, and what stayed is changed in place.
    /// </summary>
    /// <remarks>Never cleared and filled again: an entry that leaves and comes back under its key returns to the place the canvas kept
    /// for it, which by then another entry may stand on.</remarks>
    public static void Sync(RecursiveCollection<UIProductionEntry> target, IReadOnlyList<ResourceRecord> resources, PlannerPictures pictures)
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(resources);
        ArgumentNullException.ThrowIfNull(pictures);

        List<EntrySpec> specs = BuildSpecs(resources, pictures);
        Dictionary<string, UIProductionEntryKind> wanted = new(specs.Count, StringComparer.Ordinal);

        for (var i = 0; i < specs.Count; i++)
            wanted[specs[i].Id] = specs[i].Kind;

        for (var i = target.Count - 1; i >= 0; i--)
        {
            if (wanted.TryGetValue(target[i].Id, out UIProductionEntryKind kind) && kind != target[i].Kind)
                target.RemoveAt(i);
        }

        target.Sync(specs, static spec => spec.Id, CreateEntry, UpdateEntry);
    }

    private static List<EntrySpec> BuildSpecs(IReadOnlyList<ResourceRecord> resources, PlannerPictures pictures)
    {
        List<EntrySpec> specs = [with(resources.Count * 2)];

        foreach (ResourceRecord resource in resources)
        {
            specs.Add(new EntrySpec(
                resource.Id,
                UIProductionEntryKind.Resource,
                resource.Name,
                resource.Icon,
                pictures.AddressOf(resource),
                resource.Color,
                TimeSpan.Zero,
                [],
                []));
        }

        foreach (ResourceRecord resource in resources)
        {
            if (TryBuildCraftSpec(resource, out EntrySpec craft))
                specs.Add(craft);
        }

        return specs;
    }

    private static UIProductionEntry CreateEntry(EntrySpec spec)
        => spec.Kind == UIProductionEntryKind.Resource
            ? new UIResource(spec.Id)
            {
                Title = spec.Title,
                Icon = spec.Icon,
                Image = spec.Image,
                Color = spec.Color
            }
            : new UICraft(spec.Id)
            {
                Title = spec.Title,
                Icon = spec.Icon,
                Image = spec.Image,
                Color = spec.Color,
                Time = spec.Time,
                Ingredients = spec.Ingredients,
                Products = spec.Products
            };

    private static void UpdateEntry(UIProductionEntry kept, EntrySpec next)
    {
        switch (kept)
        {
            case UIResource resource when next.Kind == UIProductionEntryKind.Resource:
                resource.Title = next.Title;
                resource.Icon = next.Icon;
                resource.Image = next.Image;
                resource.Color = next.Color;
                break;
            case UICraft craft when next.Kind == UIProductionEntryKind.Craft:
                craft.Title = next.Title;
                craft.Icon = next.Icon;
                craft.Image = next.Image;
                craft.Color = next.Color;
                craft.Time = next.Time;
                craft.Ingredients = next.Ingredients;
                craft.Products = next.Products;
                break;
            default:
                break;
        }
    }

    /// <summary>The resource and everything its recipe takes, all the way down: what the preview draws.</summary>
    public static IReadOnlyList<ResourceRecord> MadeFrom(IReadOnlyList<ResourceRecord> resources, string resourceId)
    {
        ArgumentNullException.ThrowIfNull(resources);

        Dictionary<string, ResourceRecord> byId = new(resources.Count, StringComparer.Ordinal);

        foreach (ResourceRecord resource in resources)
            byId[resource.Id] = resource;

        HashSet<string> reached = [with(StringComparer.Ordinal)];
        Stack<string> pending = new();
        pending.Push(resourceId);

        while (pending.Count > 0)
        {
            var id = pending.Pop();

            if (!byId.TryGetValue(id, out ResourceRecord? resource) || !reached.Add(id))
                continue;

            foreach (AmountRecord ingredient in resource.Ingredients)
            {
                if (ingredient.ResourceId is { } next)
                    pending.Push(next);
            }
        }

        // In the catalogue's own order, so the layout is the same whichever resource is opened first.
        List<ResourceRecord> result = [with(reached.Count)];

        foreach (ResourceRecord resource in resources)
        {
            if (reached.Contains(resource.Id))
                result.Add(resource);
        }

        return result;
    }

    private static bool TryBuildCraftSpec(ResourceRecord resource, out EntrySpec craft)
    {
        List<UICraftAmount> ingredients = [with(resource.Ingredients.Count)];

        foreach (AmountRecord ingredient in resource.Ingredients)
        {
            if (ingredient.ResourceId is not { } id || ingredient.Amount <= 0)
                continue;

            // A resource picked in two rows is one ingredient: the rows' amounts add up.
            var index = ingredients.FindIndex(amount => amount.Resource == id);

            if (index < 0)
                ingredients.Add(new UICraftAmount(id, ingredient.Amount));
            else
                ingredients[index] = ingredients[index] with { Amount = ingredients[index].Amount + ingredient.Amount };
        }

        if (ingredients.Count == 0)
        {
            craft = default;
            return false;
        }

        craft = new EntrySpec(
            CraftId(resource.Id),
            UIProductionEntryKind.Craft,
            resource.Name,
            null,
            null,
            null,
            TimeSpan.FromSeconds(resource.Seconds),
            ingredients,
            [new UICraftAmount(resource.Id, resource.Output)]);
        return true;
    }
}
