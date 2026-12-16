using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using NE.Standard.UI.Abstractions.Items;
using NE.Standard.UI.Graph;
using Xunit;

namespace NE.Test.Standard.UI.Graph;

/// <summary>
/// The catalogue reader: what an application's own class turns into. Every rule the attributes promise is answered here,
/// because the canvas is built from nothing else.
/// </summary>
public sealed class UINodeCatalogTests
{
    internal enum Mode
    {
        [Description("Quick run")]
        Fast,
        Careful
    }

    internal abstract class HiddenBaseNode
    {
        [GraphInput]
        public double Value { get; set; } = 1;
    }

    [GraphNode(Category = "Values")]
    internal sealed class HidingNode : HiddenBaseNode
    {
        [GraphInput(Title = "Its own")]
        public new double Value { get; set; } = 2;
    }

    [GraphNode(Category = "Maths", Title = "Adds two", Icon = "plus", Color = "#123456", MinWidth = 14)]
    internal sealed class SampleNode
    {
        [GraphInput]
        public double Left { get; set; } = 2;

        [GraphInput(Title = "Right side", Min = 0, Max = 10, Step = 0.5)]
        public double Right { get; set; }

        [GraphInput(NoPin = true, MaxLength = 12, MaxLines = 3, Height = 4)]
        public string Note { get; set; } = "hello";

        [GraphInput(PinOnly = true)]
        public object? Anything { get; set; }

        [GraphInput(Choices = ["a", "b"])]
        public string Letter { get; set; } = "a";

        [GraphInput(ChoicesFrom = nameof(Units))]
        public string Unit { get; set; } = "kg";

        [GraphInput(Image = true, NoPin = true, Height = 8)]
        public string? Picture { get; set; }

        [GraphInput]
        public Mode Mode { get; set; } = Mode.Careful;

        [GraphInput]
        public int Count { get; set; } = 3;

        [GraphInput]
        public double[] Values { get; set; } = [];

        [GraphInput(Display = true, Height = 6)]
        public object? Shown { get; set; }

        [GraphOutput]
        public double Result { get; set; }

        [GraphOutput(TypeOf = nameof(Anything))]
        public object? Passed { get; set; }

        public static string[] Units => ["kg", "g"];
    }

    [GraphNode]
    internal sealed class PlainNode
    {
        [GraphInput]
        public string MaxLines { get; set; } = string.Empty;
    }

    // The options the second pass added, on one kind: several connections into one pin, a pin shown beside another, a unit and a
    // format, a corner that does not resize, and a kind the picker leaves out.
    [GraphNode(Hidden = true, Resizable = false, ShowProgress = true)]
    internal sealed class OptionNode
    {
        [GraphInput(Multiple = true, Description = "Every number wired in.")]
        public double[] Values { get; set; } = [];

        [GraphInput(NoPin = true, Choices = ["Sum", "Mean"])]
        public string Kind { get; set; } = "Sum";

        [GraphInput(NoPin = true, VisibleWhen = nameof(Kind), VisibleValues = ["Mean"], Unit = "%", Format = "N2")]
        public double Weight { get; set; }

        [GraphOutput(Description = "What they came to.")]
        public double Result { get; set; }
    }

    // The pins are declared in the opposite order to the one they are asked to stand in, and an output sits between two inputs.
    [GraphNode]
    internal sealed class OrderedNode
    {
        [GraphInput(Order = 3)]
        public double Third { get; set; }

        [GraphInput]
        public double Fell { get; set; }

        [GraphOutput(Order = 2)]
        public double Second { get; set; }

        [GraphInput(Order = 1)]
        public double First { get; set; }

        [GraphOutput]
        public double Answer { get; set; }
    }

    // Several values out of a set: a list of an enum, and a list of texts from the attribute's own choices.
    [GraphNode]
    internal sealed class ChoiceListNode
    {
        [GraphInput]
        public Mode[] Modes { get; set; } = [];

        [GraphInput(Choices = ["a", "b"])]
        public List<string> Letters { get; set; } = [];
    }

    private static UINodeType Sample()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(SampleNode));

        Assert.True(catalog.TryGetType(nameof(SampleNode), out UINodeType type));

        return type;
    }

    private static UINodePin Pin(UINodeType type, string name)
    {
        foreach (UINodePin pin in type.Inputs)
        {
            if (string.Equals(pin.Name, name, StringComparison.Ordinal))
                return pin;
        }

        throw new InvalidOperationException($"No input pin named {name}.");
    }

    [Fact]
    public void ReadsTheKindsOwnFacts()
    {
        UINodeType type = Sample();

        Assert.Equal(nameof(SampleNode), type.Key);
        Assert.Equal("Adds two", type.Title);
        Assert.Equal("Maths", type.Category);
        Assert.Equal("plus", type.Icon);
        Assert.Equal("#123456", type.Color);
        Assert.Equal(14d, type.MinWidth);
    }

    [Fact]
    public void AnUnnamedKindIsItsClassNameReadAsWords()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(PlainNode));

        Assert.True(catalog.TryGetType(nameof(PlainNode), out UINodeType type));
        Assert.Equal("Plain node", type.Title);
        Assert.Equal("Max lines", type.Inputs[0].Title);
    }

    [Fact]
    public void APinTakesItsTypeFromTheProperty()
    {
        UINodeType type = Sample();

        Assert.Equal(UINodePinTypes.Number, Pin(type, nameof(SampleNode.Left)).Type);
        Assert.Equal(UINodePinTypes.Number, Pin(type, nameof(SampleNode.Count)).Type);
        Assert.Equal(UINodePinTypes.Any, Pin(type, nameof(SampleNode.Anything)).Type);
        Assert.Equal(UINodePinTypes.ArrayPrefix + UINodePinTypes.Number, Pin(type, nameof(SampleNode.Values)).Type);
        Assert.Equal(UINodePinTypes.EnumPrefix + typeof(Mode).FullName, Pin(type, nameof(SampleNode.Mode)).Type);
    }

    [Fact]
    public void TheEditorFollowsTheTypeAndTheAttribute()
    {
        UINodeType type = Sample();

        Assert.Equal(UINodeEditor.Number, Pin(type, nameof(SampleNode.Left)).Editor);
        Assert.Equal(UINodeEditor.Text, Pin(type, nameof(SampleNode.Note)).Editor);
        Assert.Equal(UINodeEditor.None, Pin(type, nameof(SampleNode.Anything)).Editor);
        Assert.Equal(UINodeEditor.Choice, Pin(type, nameof(SampleNode.Letter)).Editor);
        Assert.Equal(UINodeEditor.Choice, Pin(type, nameof(SampleNode.Mode)).Editor);
        Assert.Equal(UINodeEditor.Image, Pin(type, nameof(SampleNode.Picture)).Editor);
        Assert.Equal(UINodeEditor.List, Pin(type, nameof(SampleNode.Values)).Editor);
    }

    [Fact]
    public void APinCarriesWhatTheAttributeAsksFor()
    {
        UINodePin right = Pin(Sample(), nameof(SampleNode.Right));

        Assert.Equal("Right side", right.Title);
        Assert.Equal(0d, right.Min);
        Assert.Equal(10d, right.Max);
        Assert.Equal(0.5d, right.Step);
        Assert.True(right.HasPin);
    }

    [Fact]
    public void AWholeNumberStepsByOneUnlessTheAuthorSaysOtherwise()
        => Assert.Equal(1d, Pin(Sample(), nameof(SampleNode.Count)).Step);

    [Fact]
    public void NoPinLeavesTheEditorAndTakesThePinAway()
    {
        UINodePin note = Pin(Sample(), nameof(SampleNode.Note));

        Assert.False(note.HasPin);
        Assert.Equal(UINodeEditor.Text, note.Editor);
        Assert.Equal(12, note.MaxLength);
        Assert.Equal(3, note.MaxLines);
        Assert.Equal(4d, note.Height);
    }

    [Fact]
    public void PinOnlyLeavesThePinAndTakesTheEditorAway()
    {
        UINodePin anything = Pin(Sample(), nameof(SampleNode.Anything));

        Assert.True(anything.HasPin);
        Assert.Equal(UINodeEditor.None, anything.Editor);
    }

    [Fact]
    public void ADisplayPinKeepsItsPinAndTakesNoValue()
    {
        UINodePin shown = Pin(Sample(), nameof(SampleNode.Shown));

        Assert.Equal(UINodeEditor.Display, shown.Editor);
        Assert.True(shown.HasPin);
        Assert.Null(shown.DefaultValue);
        Assert.Equal(6d, shown.Height);
    }

    [Fact]
    public void APictureIsATextPinByAnotherName()
        => Assert.Equal(UINodePinTypes.Image, Pin(Sample(), nameof(SampleNode.Picture)).Type);

    [GraphNode(Key = "runtime-choices")]
    internal sealed class RuntimeChoicesNode
    {
        [GraphInput(ChoicesKey = "models")]
        public string Model { get; set; } = string.Empty;

        [GraphInput(ChoicesKey = "voices", Choices = ["alloy", "nova"])]
        public string Voice { get; set; } = "alloy";

        [GraphInput(ChoicesKey = "tags")]
        public string[] Tags { get; set; } = [];
    }

    [Fact]
    public void AChoicesKeySelectsAChoiceOrListEditorAndPreservesStaticFallbackChoices()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(RuntimeChoicesNode));

        Assert.True(catalog.TryGetType("runtime-choices", out UINodeType type));

        UINodePin model = Pin(type, nameof(RuntimeChoicesNode.Model));
        UINodePin voice = Pin(type, nameof(RuntimeChoicesNode.Voice));
        UINodePin tags = Pin(type, nameof(RuntimeChoicesNode.Tags));

        Assert.Equal("models", model.ChoicesKey);
        Assert.Equal(UINodeEditor.Choice, model.Editor);
        Assert.Empty(model.Choices);

        Assert.Equal("voices", voice.ChoicesKey);
        Assert.Equal(UINodeEditor.Choice, voice.Editor);
        Assert.Equal(["alloy", "nova"], Array.ConvertAll(voice.Choices, static choice => choice.Value));

        Assert.Equal("tags", tags.ChoicesKey);
        Assert.Equal(UINodeEditor.List, tags.Editor);
        Assert.Empty(tags.Choices);
    }

    [Fact]
    public void ChoicesComeFromTheAttributeOrFromTheMemberItNames()
    {
        UINodeType type = Sample();

        Assert.Equal(["a", "b"], Array.ConvertAll(Pin(type, nameof(SampleNode.Letter)).Choices, choice => choice.Value));
        Assert.Equal(["kg", "g"], Array.ConvertAll(Pin(type, nameof(SampleNode.Unit)).Choices, choice => choice.Value));
    }

    [Fact]
    public void AListOfValuesOutOfASetIsAListWhoseRowsChooseFromIt()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(ChoiceListNode));

        Assert.True(catalog.TryGetType(nameof(ChoiceListNode), out UINodeType type));

        UINodePin modes = Pin(type, nameof(ChoiceListNode.Modes));
        UINodePin letters = Pin(type, nameof(ChoiceListNode.Letters));

        Assert.Equal(UINodeEditor.List, modes.Editor);
        Assert.Equal(["Fast", "Careful"], Array.ConvertAll(modes.Choices, choice => choice.Value));
        Assert.Equal(UINodeEditor.List, letters.Editor);
        Assert.Equal(["a", "b"], Array.ConvertAll(letters.Choices, choice => choice.Value));
    }

    [Fact]
    public void AnEnumsCaptionsAreItsDescriptionsElseItsNamesReadAsWords()
    {
        UIChoice[] choices = Pin(Sample(), nameof(SampleNode.Mode)).Choices;

        Assert.Equal("Quick run", choices[0].Caption);
        Assert.Equal("Careful", choices[1].Caption);
    }

    [Fact]
    public void AnApplicationsOwnPinTypeIsNamedByTheCatalogueAndABuiltInOneIsNot()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(ChoiceListNode));

        Assert.True(catalog.TryGetType(nameof(ChoiceListNode), out UINodeType type));

        UINodePin modes = Pin(type, nameof(ChoiceListNode.Modes));

        Assert.Equal($"array:enum:{typeof(Mode).FullName}", modes.Type);
        Assert.Equal("Mode", modes.TypeTitle);
        Assert.Null(Pin(type, nameof(ChoiceListNode.Letters)).TypeTitle);
        Assert.Null(Pin(Sample(), nameof(SampleNode.Left)).TypeTitle);
    }

    [Fact]
    public void ADefaultIsWhatTheClassItselfSays()
        => Assert.Equal(2d, Pin(Sample(), nameof(SampleNode.Left)).DefaultValue);

    [Fact]
    public void AnOutputMayFollowAnInputsConnectedType()
    {
        UINodeType type = Sample();

        Assert.Equal(nameof(SampleNode.Anything), type.Outputs[1].TypeOf);
        Assert.Null(type.Outputs[0].TypeOf);
    }

    [Fact]
    public void AClassWithNoAttributeIsRefused()
        => Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(UINodeCatalogTests)));

    [Fact]
    public void TwoKindsClaimingOneKeyAreRefused()
        => Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(SampleNode), typeof(SampleNode)));

    [Fact]
    public void ASavedDocumentComesBackAsInstancesOfTheClass()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(SampleNode));
        UINodeDocument document = new([
            new UINode("a", nameof(SampleNode), values: new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["Left"] = 7d,
                ["Note"] = "typed",
                ["Mode"] = nameof(Mode.Fast)
            })
        ]);

        UINodeNetwork network = catalog.Materialize(document);

        Assert.True(network.TryGetNode("a", out UINodeInstance instance));

        SampleNode node = Assert.IsType<SampleNode>(instance.Node);

        Assert.Equal(7d, node.Left);
        Assert.Equal("typed", node.Note);
        Assert.Equal(Mode.Fast, node.Mode);
    }

    [Fact]
    public void APropertyAClassHidesIsItsOwnPinAndTakesItsValue()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(HidingNode));
        Assert.True(catalog.TryGetType(nameof(HidingNode), out UINodeType type));
        UINodePin pin = Assert.Single(type.Inputs);

        Assert.Equal("Its own", pin.Title);

        UINodeDocument document = new([new UINode("a", nameof(HidingNode), values: new Dictionary<string, object?>(StringComparer.Ordinal) { ["Value"] = 5 })]);
        HidingNode node = Assert.IsType<HidingNode>(Assert.Single(catalog.Materialize(document).Nodes).Node);

        Assert.Equal(5.0, node.Value);
    }

    [Fact]
    public void ANodeOfAKindTheCatalogueDoesNotKnowIsLeftOut()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(SampleNode));
        UINodeDocument document = new([new UINode("a", "Missing")]);

        Assert.Empty(catalog.Materialize(document).Nodes);
    }

    [Fact]
    public void AnAskedForPlaceIsCountedFromOneAndNotAgainstTheOtherProperties()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(OrderedNode));

        Assert.True(catalog.TryGetType(nameof(OrderedNode), out UINodeType type));

        // `Fell` asked for nothing, so it stands where it was declared — second among the inputs — and `Order = 1` is first
        // even though the property carrying it is declared last. An output's place is counted among the outputs alone.
        Assert.Equal(
            [nameof(OrderedNode.First), nameof(OrderedNode.Fell), nameof(OrderedNode.Third)],
            type.Inputs.Select(pin => pin.Name));

        // Both outputs come to the second place — one asked for it, one was declared into it — and the one that asked takes it.
        Assert.Equal([nameof(OrderedNode.Second), nameof(OrderedNode.Answer)], type.Outputs.Select(pin => pin.Name));
    }

    [Fact]
    public void APinThatTakesSeveralIsTypedByItsElement()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(OptionNode));

        Assert.True(catalog.TryGetType(nameof(OptionNode), out UINodeType type));

        UINodePin values = Pin(type, nameof(OptionNode.Values));

        // One edge carries one element, so the pin matches a number rather than an array of them — and the editor stays the list's.
        Assert.True(values.Multiple);
        Assert.Equal(UINodePinTypes.Number, values.Type);
        Assert.Equal(UINodeEditor.List, values.Editor);
        Assert.Equal("Every number wired in.", values.Description);
        Assert.Equal("What they came to.", type.Outputs[0].Description);
    }

    [Fact]
    public void TheKindAndItsPinsCarryTheOptionsTheAttributesDeclare()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(OptionNode));

        Assert.True(catalog.TryGetType(nameof(OptionNode), out UINodeType type));

        Assert.True(type.Hidden);
        Assert.False(type.Resizable);
        Assert.True(type.ShowProgress);

        UINodePin weight = Pin(type, nameof(OptionNode.Weight));

        Assert.Equal(nameof(OptionNode.Kind), weight.VisibleWhen);
        Assert.Equal(["Mean"], weight.VisibleValues);
        Assert.Equal("%", weight.Unit);
        Assert.Equal("N2", weight.Format);
    }

    [Fact]
    public void AHiddenKindIsStillReadAndRun()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(OptionNode));
        UINodeNetwork network = catalog.Materialize(new UINodeDocument([new UINode("a", nameof(OptionNode))]));

        // Hidden is the picker's business alone: a sheet that already holds the kind goes on working.
        _ = Assert.Single(network.Nodes);
    }

    [Fact]
    public void APinTakingSeveralMustBeACollection()
    {
        ArgumentException error = Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(SingleMultipleNode)));

        Assert.Contains("Multiple", error.Message, StringComparison.Ordinal);
    }

    [GraphNode]
    internal sealed class SingleMultipleNode
    {
        [GraphInput(Multiple = true)]
        public double Value { get; set; }
    }

    [Fact]
    public void AHiddenStateIsDrawnNowhereAndOnlyAStateMayBeHidden()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(HiddenStateNode));

        Assert.True(catalog.TryGetType(HiddenStateNode.NodeKey, out UINodeType type));

        UINodePin place = Assert.Single(type.Inputs);

        Assert.True(place.Hidden);
        Assert.True(place.State);

        ArgumentException error = Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(HiddenValueNode)));

        Assert.Contains("Hidden", error.Message, StringComparison.Ordinal);
    }

    [GraphNode(Key = NodeKey)]
    internal sealed class HiddenStateNode
    {
        public const string NodeKey = "test.hidden-state";

        [GraphInput(State = true, Hidden = true)]
        public int Place { get; set; }
    }

    [GraphNode]
    internal sealed class HiddenValueNode
    {
        [GraphInput(Hidden = true)]
        public double Value { get; set; }
    }

    [Fact]
    public void APinShownBesideOneThatIsNotThereIsRefused()
    {
        ArgumentException error = Assert.Throws<ArgumentException>(() => UINodeCatalog.FromTypes(typeof(LostRuleNode)));

        Assert.Contains("Missing", error.Message, StringComparison.Ordinal);
    }

    [GraphNode]
    internal sealed class LostRuleNode
    {
        [GraphInput(VisibleWhen = "Missing")]
        public double Value { get; set; }
    }

    [Fact]
    public void ConnectionsAreAllowedByType()
    {
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.Number, UINodePinTypes.Number));
        Assert.False(UINodePinTypes.CanConnect(UINodePinTypes.Number, UINodePinTypes.Text));
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.Number, UINodePinTypes.Any));
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.Any, "MyModel"));
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.Image, UINodePinTypes.Text));
        Assert.True(UINodePinTypes.CanConnect(UINodePinTypes.ArrayPrefix + UINodePinTypes.Number, UINodePinTypes.Array));
        Assert.False(UINodePinTypes.CanConnect(UINodePinTypes.ArrayPrefix + UINodePinTypes.Number, UINodePinTypes.ArrayPrefix + UINodePinTypes.Text));
    }

    [Fact]
    public void SameNamedTypesInDifferentEnclosingScopesStayDistinctWhileSharingShortTitle()
    {
        UINodeCatalog catalog = UINodeCatalog.FromTypes(typeof(FirstScopeNode), typeof(SecondScopeNode));

        Assert.True(catalog.TryGetType(nameof(FirstScopeNode), out UINodeType first));
        Assert.True(catalog.TryGetType(nameof(SecondScopeNode), out UINodeType second));

        UINodePin firstPin = Pin(first, nameof(FirstScopeNode.Item));
        UINodePin secondPin = Pin(second, nameof(SecondScopeNode.Item));

        Assert.NotEqual(firstPin.Type, secondPin.Type);
        Assert.False(UINodePinTypes.CanConnect(firstPin.Type, secondPin.Type));
        Assert.Equal("Scoped item", firstPin.TypeTitle);
        Assert.Equal("Scoped item", secondPin.TypeTitle);
    }

    internal static class FirstScope
    {
        internal sealed record ScopedItem(int Id);
    }

    internal static class SecondScope
    {
        internal sealed record ScopedItem(string Key);
    }

    [GraphNode]
    internal sealed class FirstScopeNode
    {
        [GraphInput]
        public FirstScope.ScopedItem? Item { get; set; }
    }

    [GraphNode]
    internal sealed class SecondScopeNode
    {
        [GraphInput]
        public SecondScope.ScopedItem? Item { get; set; }
    }

    [GraphNode]
    internal sealed class WideRangeNode
    {
        [GraphInput(Min = -1e50, Max = 1e50, Step = 1e50)]
        public double Value { get; set; }
    }

    [Fact]
    public void NonFiniteNodeAndPinBoundsAreRefusedAndWideDoubleRangesCompileWithoutOverflow()
    {
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodeType("bad", "Bad", [], [], minWidth: double.PositiveInfinity));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("x", "X", UINodePinTypes.Number, UINodeEditor.Number, min: double.NaN));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("x", "X", UINodePinTypes.Number, UINodeEditor.Number, max: double.PositiveInfinity));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("x", "X", UINodePinTypes.Number, UINodeEditor.Number, step: double.NaN));
        _ = Assert.Throws<ArgumentOutOfRangeException>(static () => new UINodePin("x", "X", UINodePinTypes.Text, UINodeEditor.Text, height: double.PositiveInfinity));

        NodesComponent canvas = new NodesComponent("wide").SetCatalog(typeof(WideRangeNode));

        Assert.NotNull(canvas.Catalog);
    }
}
