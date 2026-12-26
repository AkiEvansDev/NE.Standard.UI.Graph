using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using NE.Standard.UI.Graph;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// A production catalogue as the browser's corpora write one: resources, with a cost where one is given, and crafts, with their run's
/// time and their amounts where given — what a member leaves out keeps the catalogue's own default.
/// </summary>
internal static class ProductionCorpus
{
    public static List<UIProductionEntry> Entries(JsonElement entries)
    {
        List<UIProductionEntry> read = [];

        foreach (JsonElement entry in entries.EnumerateArray())
        {
            var id = entry.GetProperty("id").GetString()!;

            if (entry.GetProperty("kind").GetString() == "Resource")
            {
                read.Add(new UIResource(id) { Cost = entry.TryGetProperty("cost", out JsonElement cost) ? cost.GetDouble() : null });
                continue;
            }

            read.Add(new UICraft(id)
            {
                Time = entry.TryGetProperty("time", out JsonElement time) ? TimeSpan.FromSeconds(time.GetDouble()) : TimeSpan.Zero,
                Workers = entry.TryGetProperty("workers", out JsonElement workers) ? workers.GetInt32() : 1,
                Ingredients = entry.TryGetProperty("ingredients", out JsonElement ingredients) ? Amounts(ingredients) : [],
                Products = entry.TryGetProperty("products", out JsonElement products) ? Amounts(products) : []
            });
        }

        return read;
    }

    public static UICraftAmount[] Amounts(JsonElement amounts)
        => [.. amounts.EnumerateArray().Select(static amount => new UICraftAmount(amount.GetProperty("resource").GetString()!, amount.GetProperty("amount").GetDouble()))];
}
