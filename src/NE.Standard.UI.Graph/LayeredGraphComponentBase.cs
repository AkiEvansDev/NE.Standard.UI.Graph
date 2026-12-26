using System;
using System.Collections.Generic;
using NE.Standard.UI.Abstractions.Recursive;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Primitives.Constants;

namespace NE.Standard.UI.Graph;

/// <summary>A canvas of the application's own items laid out in layers: the base for the graph and the production graph.</summary>
/// <remarks>
/// Cycle-back edges are drawn as backward edges. The value is the document of item placement and the pending draft of changes.
/// Draws no item template: every change to an item arrives as the item replaced whole.
/// </remarks>
[UIComponentPropertyDefault(nameof(IGraphCanvasComponent.HighlightOnHover), nameof(DefaultHighlightOnHover))]
public abstract partial class LayeredGraphComponentBase<T, TDocument> : GraphCanvasComponentBase<T, TDocument>, ILayeredGraphComponent, IItemValuesComponent
    where T : LayeredGraphComponentBase<T, TDocument>, IUIComponentDefinition
{
    // A layered graph is read by its lines: the one under the pointer stands out, whole, unless the author takes that off.
    private const bool DefaultHighlightOnHover = true;

    protected LayeredGraphComponentBase(string? id = null) : base(id)
    {
        // A conflict is answered on the item, or on the edge where a recipe's edges carry it — the only menus these entries show in.
        PrependEntries(NodeMenu, Entry(UIGraphCommands.TakeServer, UIGraphWords.TakeServer, UIGlyphs.Refresh), Entry(UIGraphCommands.KeepMine, UIGraphWords.KeepMine, UIGlyphs.Check));
        PrependEntries(EdgeMenu, Entry(UIGraphCommands.TakeServer, UIGraphWords.TakeServer, UIGlyphs.Refresh), Entry(UIGraphCommands.KeepMine, UIGraphWords.KeepMine, UIGlyphs.Check));
    }

    /// <summary>
    /// Gets or sets whether the viewer may edit items and links — add, rename, recolour, remove, draw and delete — beside moving
    /// them.
    /// </summary>
    /// <remarks>Changes go into the document's draft until saved.</remarks>
    [UIComponentProperty(Contract = typeof(ILayeredGraphComponent), DefaultValue = false)]
    public bool? EditStructure { get; set; }

    /// <summary>
    /// Gets or sets which way the layered layout runs.
    /// </summary>
    [UIComponentProperty(Contract = typeof(ILayeredGraphComponent), DefaultValue = UIGraphDirection.LeftToRight)]
    public UIGraphDirection? Direction { get; set; }

    /// <summary>
    /// Gets or sets how a node that names no shape of its own is drawn.
    /// </summary>
    [UIComponentProperty(Contract = typeof(ILayeredGraphComponent), DefaultValue = UIGraphNodeShape.Card)]
    public UIGraphNodeShape? NodeShape { get; set; }

    /// <inheritdoc/>
    /// <remarks>A layered canvas has no components inside an item template, so a change to an item has to reach it as a replace of the item.</remarks>
    [UIComponentProperty(Contract = typeof(IItemValuesComponent), IsBindable = false, GenerateSetter = false, DefaultValue = false)]
    public bool TakesItemValues => true;

    /// <summary>The unbound items replaced whole, each checked for null first so a bad list leaves the old one standing.</summary>
    protected static void ReplaceItems<TItem>(IList<TItem> target, IEnumerable<TItem> items)
        where TItem : RecursiveObservable
    {
        ArgumentNullException.ThrowIfNull(target);
        ArgumentNullException.ThrowIfNull(items);

        TItem[] buffer = [.. items];

        foreach (TItem item in buffer)
            ArgumentNullException.ThrowIfNull(item);

        if (target is RecursiveCollection<TItem> recursive)
        {
            recursive.ReplaceAll(buffer);
            return;
        }

        if (target is List<TItem> list)
        {
            list.Clear();
            list.AddRange(buffer);
            return;
        }

        target.Clear();

        foreach (TItem item in buffer)
            target.Add(item);
    }
}
