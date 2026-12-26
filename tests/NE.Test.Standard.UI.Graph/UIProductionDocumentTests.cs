using System;
using System.Collections.Generic;
using System.Text.Json;
using NE.Standard.UI.Abstractions.Recursive;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Json;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The production graph as it travels: a resource and a craft reach the browser each whole and named by their kind, the draft the
/// browser writes comes back, and applied to a catalogue it changes only what the viewer changed.
/// </summary>
public sealed class UIProductionDocumentTests
{
    [Fact]
    public void ACraftReachesTheBrowserWholeThroughItsEntry()
    {
        UIProductionEntry craft = new UICraft("smelt")
        {
            Title = "Smelting",
            Image = "/img/smelter.png",
            Ingredients = [new UICraftAmount("ore", 2)],
            Products = [new UICraftAmount("plate", 1)],
            Time = TimeSpan.FromSeconds(3.5),
            Workers = 2
        };

        // As the collection carries an item: an object, written by what it is rather than by what it was declared as.
        using JsonDocument json = JsonDocument.Parse(JsonSerializer.Serialize<object>(craft, UIWireJson.CreateOptions()));
        JsonElement root = json.RootElement;

        Assert.Equal("Craft", root.GetProperty("kind").GetString());
        Assert.Equal("smelt", root.GetProperty("id").GetString());
        Assert.Equal("/img/smelter.png", root.GetProperty("image").GetString());
        Assert.Equal("ore", Assert.Single(root.GetProperty("ingredients").EnumerateArray()).GetProperty("resource").GetString());
        Assert.Equal(1, Assert.Single(root.GetProperty("products").EnumerateArray()).GetProperty("amount").GetDouble());
        Assert.Equal("00:00:03.5000000", root.GetProperty("time").GetString());
        Assert.Equal(2, root.GetProperty("workers").GetInt32());
    }

    [Fact]
    public void ADraftComesOffTheWireAsTheBrowserWritesIt()
    {
        const string json = """
            {
              "nodes": [{ "id": "ore", "x": 1, "y": 2, "pinned": false }],
              "draft": {
                "resources": [{ "id": "coal", "title": "Coal", "unit": "kg", "cost": 2, "created": true, "baseline": null }],
                "crafts": [{ "id": "smelt", "ingredients": [{ "resource": "ore", "amount": 2 }], "products": [], "time": "00:00:04", "created": false, "baseline": "{}" }],
                "removed": ["old"]
              }
            }
            """;

        UIProductionDocument? read = JsonSerializer.Deserialize<UIProductionDocument>(json, UIWireJson.CreateOptions());

        Assert.NotNull(read);

        UIResourceDraft coal = Assert.Single(read.Draft.Resources);
        UICraftDraft smelt = Assert.Single(read.Draft.Crafts);

        Assert.True(coal.Created);
        Assert.Equal(2, coal.Cost);
        Assert.Equal(TimeSpan.FromSeconds(4), smelt.Time);
        Assert.Equal(new UICraftAmount("ore", 2), Assert.Single(smelt.Ingredients));
        Assert.Equal(["old"], read.Draft.Removed);
        Assert.True(read.WithoutDraft().Draft.IsEmpty);
    }

    [Fact]
    public void AKeyTravelsBothWaysAndOutlivesEveryCopy()
    {
        UIProductionDocument keyed = UIProductionDocument.Empty.WithKey("build-2");
        var json = JsonSerializer.Serialize(keyed, UIWireJson.CreateOptions());

        UIProductionDocument? read = JsonSerializer.Deserialize<UIProductionDocument>(json, UIWireJson.CreateOptions());

        Assert.Contains("\"key\":\"build-2\"", json, StringComparison.Ordinal);
        Assert.NotNull(read);
        Assert.Equal("build-2", read.Key);
        Assert.Equal("build-2", read.WithPlan(UIProductionPlanRequest.Empty).Key);
        Assert.Equal("build-2", read.WithoutDraft().Key);
        Assert.Null(UIProductionDocument.Empty.Key);
    }

    [Fact]
    public void APlanTravelsInTheDocumentAndOutlivesTheDraft()
    {
        const string json = """
            {
              "draft": { "removed": ["old"] },
              "plan": { "targets": [{ "resource": "plate", "amount": 6 }], "period": "Hour", "objective": "LeastTime" }
            }
            """;

        UIProductionDocument? read = JsonSerializer.Deserialize<UIProductionDocument>(json, UIWireJson.CreateOptions());

        Assert.NotNull(read);
        Assert.Equal(new UIProductionTarget("plate", 6), Assert.Single(read.Plan.Targets));
        Assert.Equal(UIProductionPeriod.Hour, read.Plan.Period);
        Assert.Equal(UIProductionObjective.LeastTime, read.Plan.Objective);
        Assert.Equal(TimeSpan.FromHours(1), read.Plan.PeriodLength);

        // The draft is the application's to take off once applied; what was asked of the plan is the viewer's and stays.
        Assert.Same(read.Plan, read.WithoutDraft().Plan);
        Assert.Empty(UIProductionDocument.Empty.Plan.Targets);
        Assert.Equal(["old"], read.WithPlan(UIProductionPlanRequest.Empty).Draft.Removed);

        using JsonDocument written = JsonDocument.Parse(JsonSerializer.Serialize(read, UIWireJson.CreateOptions()));

        Assert.Equal("Hour", written.RootElement.GetProperty("plan").GetProperty("period").GetString());
    }

    [Fact]
    public void ADraftAppliedChangesAddsAndRemovesByKey()
    {
        UIResource ore = new("ore") { Title = "Ore" };
        UIResource plate = new("plate") { Title = "Plate" };
        UICraft smelt = new("smelt") { Ingredients = [new UICraftAmount("ore", 1)], Products = [new UICraftAmount("plate", 1)], Time = TimeSpan.FromSeconds(1) };
        List<UIProductionEntry> catalogue = [ore, plate, smelt];

        UIProductionDraft draft = new(
            [new UIResourceDraft("coal", "Coal", created: true)],
            [new UICraftDraft("smelt", ingredients: [new UICraftAmount("ore", 2), new UICraftAmount("coal", 1)], products: [new UICraftAmount("plate", 1)], time: TimeSpan.FromSeconds(2))],
            []);

        Assert.True(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor));

        Assert.Equal(["ore", "plate", "smelt", "coal"], catalogue.ConvertAll(entry => entry.Id));
        Assert.Same(smelt, catalogue[2]);
        Assert.Equal(2, smelt.Ingredients.Count);
        Assert.Equal(TimeSpan.FromSeconds(2), smelt.Time);
        Assert.Equal("Ore", ore.Title);
    }

    [Fact]
    public void ADraftTheBrowserSentWithHolesAppliesWhatItCan()
    {
        const string json = """
            {
              "resources": [null, { "id": null, "title": "No key" }],
              "crafts": [{ "id": "smelt", "ingredients": [null, { "resource": null, "amount": 1 }, { "resource": "ore", "amount": 2 }], "products": [{ "resource": "plate", "amount": 1 }], "time": "00:00:01" }]
            }
            """;

        UIProductionDraft? draft = JsonSerializer.Deserialize<UIProductionDraft>(json, UIWireJson.CreateOptions());
        UICraft smelt = new("smelt");
        List<UIProductionEntry> catalogue = [new UIResource("ore"), new UIResource("plate"), smelt];

        Assert.NotNull(draft);
        _ = Assert.Single(draft.Resources);
        Assert.Equal(2, Assert.Single(draft.Crafts).Ingredients.Length);

        Assert.True(draft.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor));

        Assert.Equal(3, catalogue.Count);
        Assert.Equal(new UICraftAmount("ore", 2), Assert.Single(smelt.Ingredients));
    }

    [Fact]
    public void ACraftClampsWorkersToAtLeastOneAndCarriesImageAndWorkersInMatchingLooks()
    {
        UICraft smelt = new("smelt")
        {
            Icon = "ms-bolt",
            Image = "/img/smelter.png",
            Workers = 0,
            Ingredients = [new UICraftAmount("ore", 1)],
            Products = [new UICraftAmount("plate", 1)],
            Time = TimeSpan.FromSeconds(2)
        };

        Assert.Equal(1, smelt.Workers);

        ObservedCatalogue observed = [smelt];
        observed.Notified.Clear();
        smelt.Workers = 4;
        smelt.SetRecursiveValue("Workers", -2);

        Assert.Equal(1, smelt.Workers);
        Assert.True(smelt.TryGetRecursiveValue("Workers", out var readWorkers));
        Assert.Equal(1, readWorkers);
        Assert.Equal(["[\"smelt\"].Workers", "[\"smelt\"].Workers"], observed.Notified);

        List<UIProductionEntry> catalogue = [new UIResource("ore"), new UIResource("plate"), new UICraft("smelt")
        {
            Icon = "ms-bolt",
            Image = "/img/smelter.png",
            Workers = 2,
            Ingredients = [new UICraftAmount("ore", 1)],
            Products = [new UICraftAmount("plate", 1)],
            Time = TimeSpan.FromSeconds(2)
        }];
        UIProductionDraft copied = new(
            [],
            [new UICraftDraft("smelt-copy", "Copied smelter", icon: "ms-bolt", image: "/img/smelter.png", ingredients: [new UICraftAmount("ore", 1)], products: [new UICraftAmount("plate", 1)], time: TimeSpan.FromSeconds(2), workers: 2, created: true)]
        );

        Assert.True(copied.ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor));

        UICraft added = Assert.IsType<UICraft>(catalogue[3]);
        Assert.Equal("/img/smelter.png", added.Image);
        Assert.Equal(2, added.Workers);

        UICraftDraft clampedDraft = new("bad", workers: -4);
        Assert.Equal(1, clampedDraft.Workers);
    }

    private sealed class ObservedCatalogue : RecursiveCollection<UIProductionEntry>
    {
        public List<string> Notified { get; } = [];

        protected override void OnNotify(RecursiveChange change)
            => Notified.Add(change.Path.ToString());
    }
}
