using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using NE.Standard.UI.Graph;
using NE.Standard.UI.Web.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// Holds the canvas's client and its server to one spelling of every name they meet on, both ways, and the framework's names
/// to the plugin surface's <c>names</c>.
/// </summary>
public sealed partial class GraphClientNamesSyncTests
{
    [Fact]
    public void EveryAttributeTheRenderersWriteIsReadByTheClient()
    {
        var client = string.Join('\n', ClientSources("*.ts", "*.less").Select(path => WithoutComments(File.ReadAllText(path))));
        HashSet<string> written = RendererAttributes();
        List<string> unread = [.. written.Where(name => !Regex.IsMatch(client, $"(?<![a-z0-9-]){Regex.Escape(name)}(?![a-z0-9-])"))];

        Assert.NotEmpty(written);
        Assert.True(unread.Count == 0, $"These attributes a Graph renderer writes are read nowhere in the client: [{string.Join(", ", unread)}].");
    }

    [Fact]
    public void EveryAttributeTheClientReadsIsWrittenByARendererOrByTheClient()
    {
        var code = string.Join('\n', ClientSources("*.ts").Select(path => WithoutComments(File.ReadAllText(path))));
        HashSet<string> written = RendererAttributes();
        List<string> unwritten = [.. AttributeRegex().Matches(code).Select(static match => match.Value).Distinct(StringComparer.Ordinal)
            .Where(name => !written.Contains(name) && !ClientWrites(code, name))];

        Assert.True(unwritten.Count == 0, $"These attributes the client reads are written by no renderer and never set by the client: [{string.Join(", ", unwritten)}].");
    }

    [Fact]
    public void EveryWordTheClientWritesIsAGraphString()
    {
        IReadOnlyDictionary<string, string> english = new GraphStrings().English;
        List<string> written = ClientLiterals(WordLiteralRegex());
        List<string> unknown = [.. written.Where(key => !english.ContainsKey(key))];

        Assert.NotEmpty(written);
        Assert.True(unknown.Count == 0, $"These words the client writes are no key of GraphStrings: [{string.Join(", ", unknown)}].");
    }

    [Fact]
    public void NoWordIsComposedFromParts()
    {
        List<string> composed = ClientLiterals(ComposedWordRegex());

        Assert.True(composed.Count == 0, $"A word spelled from parts is held by no test; name each key whole: [{string.Join(", ", composed)}].");
    }

    [Fact]
    public void EveryPinTypeTheClientNamesIsTheServers()
    {
        Match table = TypeWordsRegex().Match(WithoutComments(File.ReadAllText(Path.Combine(ClientSourceRoot(), "nodes", "node-view.ts"))));

        Assert.True(table.Success, "node-view.ts has no TypeWords table.");

        HashSet<string> server = [.. Constants(typeof(UINodePinTypes))];
        List<string> named = [.. TypeEntryRegex().Matches(table.Groups["body"].Value).Select(static entry => entry.Groups["id"].Value)];
        List<string> unknown = [.. named.Where(id => !server.Contains(id))];

        Assert.NotEmpty(named);
        Assert.True(unknown.Count == 0, $"These pin types node-view.ts words are no UINodePinTypes constant: [{string.Join(", ", unknown)}].");
    }

    [Fact]
    public void EveryCommandMenuRegionEffectAndReasonTheClientNamesIsTheServers()
    {
        HashSet<string> server = ServerConstants();
        List<string> named = ClientLiterals(GraphLiteralRegex());
        List<string> unknown = [.. named.Where(name => !server.Contains(name) && !IsServerPrefix(name, server))];

        Assert.NotEmpty(named);
        Assert.True(unknown.Count == 0, $"These names the client spells are no constant of the Graph server's: [{string.Join(", ", unknown)}].");
    }

    [Fact]
    public void EveryEventTheClientRaisesIsAGraphEvent()
    {
        HashSet<string> events = Constants(typeof(GraphEvents)).ToHashSet(StringComparer.Ordinal);
        List<string> raised = ClientLiterals(EventLiteralRegex());

        Assert.NotEmpty(raised);
        Assert.True(raised.All(events.Contains), $"These events the client raises are no GraphEvents constant: [{string.Join(", ", raised.Where(name => !events.Contains(name)))}].");
    }

    [Fact]
    public void NoClientFileSpellsAFrameworkName()
    {
        List<string> spelled = [];

        foreach (var path in ClientSources("*.ts"))
        {
            foreach (Match match in FrameworkNameRegex().Matches(WithoutComments(File.ReadAllText(path))))
                spelled.Add($"{Path.GetFileName(path)}: {match.Groups["name"].Value}");
        }

        Assert.True(spelled.Count == 0, $"These framework names are spelled beside their use rather than read from the plugin surface's `names`: [{string.Join(", ", spelled)}].");
    }

    [Fact]
    public void NoControlOfTheCanvasTurnsOffNatively()
    {
        List<string> native = [];

        foreach (var path in ClientSources("*.ts"))
        {
            foreach (Match match in NativeDisabledRegex().Matches(WithoutComments(File.ReadAllText(path))))
                native.Add($"{Path.GetFileName(path)}: {match.Value}");
        }

        foreach (var path in Directory.EnumerateFiles(WebSourceRoot(), "*.cs"))
        {
            foreach (Match match in NativeAttributeRegex().Matches(File.ReadAllText(path)))
                native.Add($"{Path.GetFileName(path)}: {match.Value}");
        }

        Assert.True(native.Count == 0, $"A native `disabled` drops the focus a control holds and a native `title` is a second tooltip; use `states.setDisabled` and `data-ui-tooltip`: [{string.Join(", ", native)}].");
    }

    /// <summary>Every <c>data-ui-graph-*</c> attribute the web package's renderers spell, whole.</summary>
    private static HashSet<string> RendererAttributes()
        => Directory.EnumerateFiles(WebSourceRoot(), "*.cs")
            .SelectMany(path => AttributeRegex().Matches(File.ReadAllText(path)).Select(static match => match.Value))
            .Where(static name => !name.EndsWith('-', StringComparison.Ordinal))
            .ToHashSet(StringComparer.Ordinal);

    /// <summary>Whether the client sets the attribute itself: spelled in the call, or through a name it is bound to.</summary>
    private static bool ClientWrites(string code, string name)
    {
        var quoted = Regex.Escape($"\"{name}\"");
        List<string> spellings = [quoted, .. Regex.Matches(code, $@"(?<id>[A-Za-z_]\w*)(?::\s*[^=\n]+)?\s*[=:]\s*{quoted}").Select(static match => $@"(?:\w+\.)?{match.Groups["id"].Value}\b")];

        return spellings.Any(spelling => Regex.IsMatch(code, $@"\.(?:setAttribute|toggleAttribute)\(\s*{spelling}"));
    }

    /// <summary>The string constants and component type keys of both Graph assemblies, public or not, nested types included.</summary>
    private static HashSet<string> ServerConstants()
        => typeof(UIGraphCommands).Assembly.GetTypes()
            .Concat(typeof(GraphStrings).Assembly.GetTypes())
            .SelectMany(static type => Constants(type))
            .Concat(
            [
                NodesComponent.ComponentTypeKey,
                NodesParametersComponent.ComponentTypeKey,
                LayeredGraphComponent.ComponentTypeKey,
                ProductionGraphComponent.ComponentTypeKey
            ])
            .ToHashSet(StringComparer.Ordinal);

    /// <summary>A prefix the client composes a name on (<c>graph:</c>, <c>graph:color:</c>): one some server name starts with.</summary>
    private static bool IsServerPrefix(string name, HashSet<string> server)
        => name.EndsWith(':', StringComparison.Ordinal) && (server.Any(constant => constant.StartsWith(name, StringComparison.Ordinal)) || UIGraphCommands.ColorChoice(0).StartsWith(name, StringComparison.Ordinal));

    private static IEnumerable<string> Constants(Type type)
        => type.GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly)
            .Where(static field => field.IsLiteral && field.FieldType == typeof(string))
            .Select(static field => (string)field.GetRawConstantValue()!);

    /// <summary>What one pattern's <c>name</c> group finds in the client's code, its comments left out.</summary>
    private static List<string> ClientLiterals(Regex pattern)
        => [.. ClientSources("*.ts").SelectMany(path => pattern.Matches(WithoutComments(File.ReadAllText(path))).Select(static match => match.Groups["name"].Value)).Distinct(StringComparer.Ordinal)];

    private static IEnumerable<string> ClientSources(params string[] patterns)
        => Sources(ClientSourceRoot(), patterns);

    private static string WebSourceRoot()
        => Path.Combine(RepositoryPaths.Root(), "src", "NE.Standard.UI.Web.Graph");

    private static string ClientSourceRoot()
        => Path.Combine(WebSourceRoot(), "Client", "src");

    private static IEnumerable<string> Sources(string root, params string[] patterns)
        => patterns
            .SelectMany(pattern => Directory.EnumerateFiles(root, pattern, SearchOption.AllDirectories))
            .Where(static path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
                && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
                && !path.Contains("node_modules", StringComparison.Ordinal)
                && !path.Contains($"{Path.DirectorySeparatorChar}dist{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
                && !path.Contains($"{Path.DirectorySeparatorChar}plugin{Path.DirectorySeparatorChar}", StringComparison.Ordinal));

    /// <summary>The source without its comments — whole comment lines and a line's trailing one: a comment spells nothing the page reads.</summary>
    private static string WithoutComments(string source)
        => string.Join('\n', source.Split('\n')
            .Where(static line => !line.TrimStart().StartsWith("//", StringComparison.Ordinal) && !line.TrimStart().StartsWith('*', StringComparison.Ordinal) && !line.TrimStart().StartsWith("/*", StringComparison.Ordinal))
            .Select(static line => TrailingCommentRegex().Replace(line, string.Empty)));

    [GeneratedRegex("data-ui-graph-[a-z0-9-]+")]
    private static partial Regex AttributeRegex();

    [GeneratedRegex("[\"'`](?<name>ui\\.graph\\.[a-z0-9-]+)[\"'`]")]
    private static partial Regex WordLiteralRegex();

    [GeneratedRegex("`(?<name>ui\\.graph\\.[a-z0-9.-]*\\$\\{)")]
    private static partial Regex ComposedWordRegex();

    [GeneratedRegex("[\"'`](?<name>graph[:.\\-][a-z0-9:.\\-]*)[\"'`]")]
    private static partial Regex GraphLiteralRegex();

    [GeneratedRegex("(?:new CustomEvent\\(|EventName = )\"(?<name>[a-z-]+)\"")]
    private static partial Regex EventLiteralRegex();

    [GeneratedRegex(@"const TypeWords[^=]*= \{(?<body>[^}]*)\}")]
    private static partial Regex TypeWordsRegex();

    [GeneratedRegex("(?<id>[a-z]+): \"ui\\.graph\\.")]
    private static partial Regex TypeEntryRegex();

    // The property set, or the attribute by name — `setAttribute("disabled", …)`, `toggleAttribute('disabled', …)`.
    [GeneratedRegex("\\.disabled\\s*=(?!=)|[\"'`]disabled[\"'`]")]
    private static partial Regex NativeDisabledRegex();

    [GeneratedRegex("\"(?:disabled|title)\"")]
    private static partial Regex NativeAttributeRegex();

    // A `//` after code, outside a string: a line's own remark.
    [GeneratedRegex(@"\s//\s.*$")]
    private static partial Regex TrailingCommentRegex();

    // Inside quotes, a template, a selector's brackets or after a class selector's dot: a framework attribute or class of the page.
    [GeneratedRegex("[\"'`\\[.](?<name>data-ui-(?!graph-)[a-z0-9-]+|ui-(?!graph)[a-z0-9_-]+)")]
    private static partial Regex FrameworkNameRegex();
}
