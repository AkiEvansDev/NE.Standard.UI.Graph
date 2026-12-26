using System;
using System.Text.Json;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Primitives.Json;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The server's plan over a request the browser wrote: what it cannot read as a target or an amount asks for nothing, rather than
/// failing the plan.
/// </summary>
public sealed class UIProductionPlannerTests
{
    [Fact]
    public void ANullTargetOrAmountFromTheBrowserAsksForNothing()
    {
        const string json = """
            { "targets": [null, { "resource": null, "amount": 3 }, { "resource": "plate", "amount": 2 }], "period": "Once", "objective": "LeastRaw", "bought": [null] }
            """;

        UIProductionPlanRequest? request = JsonSerializer.Deserialize<UIProductionPlanRequest>(json, UIWireJson.CreateOptions());
        UIProductionEntry[] catalogue =
        [
            new UIResource("ore"),
            new UIResource("plate"),
            new UICraft("smelt") { Ingredients = [null!, new UICraftAmount(null!, 1), new UICraftAmount("ore", 1)], Products = [new UICraftAmount("plate", 1)], Time = TimeSpan.FromSeconds(1) }
        ];

        Assert.NotNull(request);

        UIProductionPlan plan = UIProductionPlanner.Solve(catalogue, request);

        Assert.Equal(UIProductionPlanStatus.Solved, plan.Status);
        Assert.Equal(2, Assert.Single(plan.Crafts).Runs, 6);
        Assert.Equal(2, plan.Raw, 6);
    }

    [Fact]
    public void APlanLongerThanATimeCanHoldIsSolvedAtTheLongestTime()
    {
        UIProductionEntry[] catalogue =
        [
            new UIResource("ore"),
            new UIResource("plate"),
            new UICraft("smelt") { Ingredients = [new UICraftAmount("ore", 1)], Products = [new UICraftAmount("plate", 1)], Time = TimeSpan.FromDays(1_000_000) }
        ];

        UIProductionPlan once = UIProductionPlanner.Solve(catalogue, new UIProductionPlanRequest([new UIProductionTarget("plate", 1000)]));
        UIProductionPlan rate = UIProductionPlanner.Solve(catalogue, new UIProductionPlanRequest([new UIProductionTarget("plate", 1e12)], UIProductionPeriod.Minute));

        Assert.Equal(UIProductionPlanStatus.Solved, once.Status);
        Assert.Equal(TimeSpan.MaxValue, once.Time);
        Assert.Equal(TimeSpan.MaxValue, Assert.Single(once.Crafts).Time);
        Assert.Equal(int.MaxValue, Assert.Single(rate.Crafts).Workers);
    }

    [Fact]
    public void OverflowedTargetsOrCostsSettleAsUnsettledInsteadOfNaNOrNegativeWorkers()
    {
        UIProductionEntry[] catalogue =
        [
            new UIResource("ore") { Cost = 1e308 },
            new UIResource("plate"),
            new UICraft("smelt") { Ingredients = [new UICraftAmount("ore", 10)], Products = [new UICraftAmount("plate", 1)], Time = TimeSpan.FromSeconds(10) }
        ];

        UIProductionPlan ignoredNonFinite = UIProductionPlanner.Solve(
            catalogue,
            new UIProductionPlanRequest([new UIProductionTarget("plate", double.NaN), new UIProductionTarget("plate", double.PositiveInfinity)])
        );
        Assert.Equal(UIProductionPlanStatus.Empty, ignoredNonFinite.Status);

        UIProductionPlan overflowedTargetSum = UIProductionPlanner.Solve(
            catalogue,
            new UIProductionPlanRequest([new UIProductionTarget("plate", 1e308), new UIProductionTarget("plate", 1e308)], UIProductionPeriod.Minute)
        );
        Assert.Equal(UIProductionPlanStatus.Unsettled, overflowedTargetSum.Status);
        Assert.Empty(overflowedTargetSum.Crafts);

        UIProductionPlan overflowedPricedCost = UIProductionPlanner.Solve(
            catalogue,
            new UIProductionPlanRequest([new UIProductionTarget("plate", 2)], UIProductionPeriod.Minute, UIProductionObjective.LeastCost)
        );
        Assert.Equal(UIProductionPlanStatus.Unsettled, overflowedPricedCost.Status);
        Assert.Empty(overflowedPricedCost.Crafts);
    }

    [Fact]
    public void PairedWorkersOverflowClampsToMaxIntAndCatalystOverflowSettlesAsUnsettled()
    {
        UIProductionEntry[] paired =
        [
            new UIResource("ore"),
            new UIResource("plate"),
            new UICraft("smelt")
            {
                Ingredients = [new UICraftAmount("ore", 1)],
                Products = [new UICraftAmount("plate", 1)],
                Time = TimeSpan.FromSeconds(60),
                Workers = 4
            }
        ];

        UIProductionPlan clamped = UIProductionPlanner.Solve(
            paired,
            new UIProductionPlanRequest([new UIProductionTarget("plate", 1_000_000_000)], UIProductionPeriod.Minute)
        );

        Assert.Equal(UIProductionPlanStatus.Solved, clamped.Status);
        Assert.Equal(int.MaxValue, Assert.Single(clamped.Crafts).Workers);

        UIProductionEntry[] overflowedCatalyst =
        [
            new UIResource("ore"),
            new UIResource("mould"),
            new UIResource("plate"),
            new UICraft("make-mould") { Ingredients = [new UICraftAmount("ore", 1)], Products = [new UICraftAmount("mould", 1)], Time = TimeSpan.FromSeconds(1) },
            new UICraft("cast")
            {
                Ingredients = [new UICraftAmount("ore", 1), new UICraftAmount("mould", 1e308), new UICraftAmount("mould", 1e308)],
                Products = [new UICraftAmount("plate", 1), new UICraftAmount("mould", 1e308)],
                Time = TimeSpan.FromSeconds(1)
            }
        ];

        UIProductionPlan unsettled = UIProductionPlanner.Solve(
            overflowedCatalyst,
            new UIProductionPlanRequest([new UIProductionTarget("plate", 1)])
        );

        Assert.Equal(UIProductionPlanStatus.Unsettled, unsettled.Status);
    }

    [Fact]
    public void DuplicateCraftReferencesAndIdsAreDeduplicatedByFirstSeenCraftId()
    {
        UICraft primary = new("smelt")
        {
            Ingredients = [new UICraftAmount("ore", 2)],
            Products = [new UICraftAmount("plate", 1)],
            Time = TimeSpan.FromSeconds(30)
        };
        UICraft duplicateIdCheaper = new("smelt")
        {
            Ingredients = [new UICraftAmount("ore", 1)],
            Products = [new UICraftAmount("plate", 10)],
            Time = TimeSpan.FromSeconds(5)
        };
        UIProductionEntry[] entries =
        [
            new UIResource("ore"),
            new UIResource("plate"),
            primary,
            duplicateIdCheaper,
            primary
        ];

        UIProductionPlan plan = UIProductionPlanner.Solve(
            entries,
            new UIProductionPlanRequest([new UIProductionTarget("plate", 4)], UIProductionPeriod.Minute)
        );

        Assert.Equal(UIProductionPlanStatus.Solved, plan.Status);
        UIPlannedCraft single = Assert.Single(plan.Crafts);
        Assert.Equal("smelt", single.Craft);
        Assert.Equal(4, single.Runs, 6);
        Assert.Equal(8, plan.Raw, 6);
    }
}
