using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The corpus both sides of the draft's removal rule are held to. The catalogues, the keys removed and what is left live in one file
/// beside the browser's own tests (<c>Client/tests/draft-corpus.json</c>), which read it against what the canvas takes off on a
/// removal; these read the same file against <see cref="UIProductionDraft.ApplyTo"/>, so a change one side got and the other did
/// not fails here.
/// </summary>
public sealed class UIProductionDraftCorpusTests
{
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
            List<UIProductionEntry> catalogue = ProductionCorpus.Entries(entry.GetProperty("entries"));
            string[] removed = [.. entry.GetProperty("removed").EnumerateArray().Select(static id => id.GetString()!)];

            Assert.True(new UIProductionDraft(removed: removed).ApplyTo(catalogue, editStructure: true, UIProductionMode.Constructor), name);

            Assert.Equal(expected.GetProperty("entries").EnumerateArray().Select(static id => id.GetString()!), catalogue.Select(static item => item.Id));

            foreach (UICraft craft in catalogue.OfType<UICraft>())
            {
                JsonElement amounts = expected.GetProperty("crafts").GetProperty(craft.Id);

                Assert.True(ProductionCorpus.Amounts(amounts.GetProperty("ingredients")).SequenceEqual(craft.Ingredients), $"{name}: {craft.Id} takes otherwise.");
                Assert.True(ProductionCorpus.Amounts(amounts.GetProperty("products")).SequenceEqual(craft.Products), $"{name}: {craft.Id} gives otherwise.");
            }
        }
    }

    private static string CorpusPath()
        => Path.Combine(RepositoryPaths.Root(), "src", "NE.Standard.UI.Web.Graph", "Client", "tests", "draft-corpus.json");
}
