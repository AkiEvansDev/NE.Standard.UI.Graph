using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The corpus both ports of the production plan are held to. The catalogues, what was asked of them and the answers live in one file
/// beside the browser's own tests (<c>Client/tests/plan-corpus.json</c>), which read it against <c>production/plan.ts</c>; these read
/// the same file against <see cref="UIProductionPlanner"/>, so a change one port got and the other did not fails here.
/// </summary>
public sealed class UIProductionPlannerCorpusTests
{
    private const double Tolerance = 1e-6;

    private static readonly JsonDocument Corpus = JsonDocument.Parse(File.ReadAllText(CorpusPath()));

    [Fact]
    public void EveryCaseComesOutAsTheCorpusSays()
    {
        JsonElement cases = Corpus.RootElement.GetProperty("cases");

        Assert.True(cases.GetArrayLength() > 0, "the corpus holds no cases.");

        foreach (JsonElement entry in cases.EnumerateArray())
        {
            var name = entry.GetProperty("case").GetString()!;
            JsonElement expected = entry.GetProperty("expected");
            UIProductionPlan plan = UIProductionPlanner.Solve(ProductionCorpus.Entries(entry.GetProperty("entries")), Request(entry.GetProperty("request")));

            Assert.Equal(expected.GetProperty("status").GetString(), plan.Status.ToString());

            Dictionary<string, double> runs = Numbers(expected.GetProperty("runs"));
            Dictionary<string, double>? workers = expected.TryGetProperty("workers", out JsonElement said) ? Numbers(said) : null;
            Dictionary<string, double> surplus = Numbers(expected.GetProperty("surplus"));

            Assert.Equal(runs.Keys.Order(StringComparer.Ordinal), plan.Crafts.Select(static craft => craft.Craft).Order(StringComparer.Ordinal));

            foreach (UIPlannedCraft craft in plan.Crafts)
            {
                Close(craft.Runs, runs[craft.Craft], name, craft.Craft + " (runs)");
                Assert.Equal(workers is null ? null : (int)workers[craft.Craft], craft.Workers);
            }

            Assert.Equal(surplus.Keys.Order(StringComparer.Ordinal), plan.Resources.Where(static resource => resource.Surplus != 0).Select(static resource => resource.Resource).Order(StringComparer.Ordinal));

            foreach (UIPlannedResource resource in plan.Resources)
            {
                Close(resource.Surplus, surplus.GetValueOrDefault(resource.Resource), name, resource.Resource + " (surplus)");

                // What is made covers what is taken and what was asked: the one thing every plan has to be.
                Assert.True(resource.IsSource || resource.Produced - resource.Consumed - resource.Target >= -Tolerance, $"{name}: {resource.Resource} comes out short.");
            }

            Close(plan.Time.TotalSeconds, expected.GetProperty("time").GetDouble(), name, "time");
            Close(plan.Raw, expected.GetProperty("raw").GetDouble(), name, "raw");
            Close(plan.Cost, expected.GetProperty("cost").GetDouble(), name, "cost");
        }
    }

    private static UIProductionPlanRequest Request(JsonElement request)
        => new(
            [.. request.GetProperty("targets").EnumerateArray().Select(static target => new UIProductionTarget(target.GetProperty("resource").GetString()!, target.GetProperty("amount").GetDouble()))],
            Enum.Parse<UIProductionPeriod>(request.GetProperty("period").GetString()!, ignoreCase: false),
            Enum.Parse<UIProductionObjective>(request.GetProperty("objective").GetString()!, ignoreCase: false),
            request.TryGetProperty("bought", out JsonElement bought) ? [.. bought.EnumerateArray().Select(static id => id.GetString()!)] : null
        );

    private static Dictionary<string, double> Numbers(JsonElement entry)
        => entry.EnumerateObject().ToDictionary(static property => property.Name, static property => property.Value.GetDouble(), StringComparer.Ordinal);

    private static void Close(double actual, double expected, string name, string what)
        => Assert.True(Math.Abs(actual - expected) <= Tolerance, string.Create(CultureInfo.InvariantCulture, $"{name} ({what}): {actual} is not {expected}."));

    private static string CorpusPath()
        => Path.Combine(RepositoryPaths.Root(), "src", "NE.Standard.UI.Web.Graph", "Client", "tests", "plan-corpus.json");
}
