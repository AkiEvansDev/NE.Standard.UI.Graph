using System;
using System.Collections.Generic;
using NE.Standard.UI.Abstractions.Styling;
using NE.Standard.UI.Authoring.BuiltIns.Models;
using NE.Standard.UI.Authoring.Components;
using NE.Standard.UI.Components.BuiltIns.Models;
using NE.Standard.UI.Components.BuiltIns.Navigation;
using NE.Standard.UI.Components.Foundation.Inputs;
using NE.Standard.UI.Primitives.Annotations;
using NE.Standard.UI.Primitives.Constants;
using NE.Standard.UI.Primitives.Localization;
using NE.Standard.UI.Primitives.Styling;

namespace NE.Standard.UI.Graph;

/// <summary>The base for a canvas component whose value is the whole document, committed by a save.</summary>
/// <remarks>Provides the view settings, menus and colour choices every kind of canvas shares; item drawing is the kind's own.</remarks>
[UIComponentPropertyBlock(typeof(IBorderedComponent))]
public abstract partial class GraphCanvasComponentBase<T, TDocument> : InputComponentBase<T, TDocument>, IGraphCanvasComponent, IBorderedComponent, IFormSubmittingComponent, IReadOnlyInteractiveComponent, IShortcutOwnerComponent
    where T : GraphCanvasComponentBase<T, TDocument>, IUIComponentDefinition
{
    private static readonly UIGraphColorChoice[] DefaultColorChoices = [.. UIGraphColorChoice.Defaults];

    // Every entry the package put in any of its menus, so SetCommandIcon replaces a command's glyph wherever it stands.
    private readonly List<MenuItem> _builtIn = [];

    protected GraphCanvasComponentBase(string? id = null) : base(id)
    {
        // Every built-in entry wears one of the framework's own glyphs, so no icon pack is needed; SetCommandIcon replaces one.
        Menu = new MenuComponent().AddItems(
        [
            Entry(UIGraphCommands.Arrange, UIGraphWords.Arrange, UIGlyphs.Sort),
            Entry(UIGraphCommands.Fit, UIGraphWords.Fit, UIGlyphs.Fit),
            Separator(),
            EdgeShapeEntry(),
            Entry(UIGraphCommands.SnapToGrid, UIGraphWords.SnapToGrid, UIGlyphs.AspectRatio, kind: UIMenuItemKind.Check),
            Separator(),
            Entry(UIGraphCommands.Save, UIGraphWords.Save, UIGlyphs.Save, "Ctrl+S")
        ]);

        // What a right press on the empty surface offers is editing the sheet: a run or a save is the corner menu's. A frame is every
        // canvas's own, so Add group leads the adding block, which each kind opens with its own Add node.
        CanvasMenu = new MenuComponent().AddItems(
        [
            Entry(UIGraphCommands.AddGroup, UIGraphWords.AddGroup, UIGlyphs.AspectRatio),
            Separator(),
            Entry(UIGraphCommands.GroupSelection, UIGraphWords.GroupSelection, UIGlyphs.AspectRatio),
            Entry(UIGraphCommands.CopySelection, UIGraphWords.CopySelection, UIGlyphs.Copy, "Ctrl+C"),
            Entry(UIGraphCommands.Paste, UIGraphWords.Paste, UIGlyphs.Paste, "Ctrl+V"),
            Entry(UIGraphCommands.DuplicateSelection, UIGraphWords.DuplicateSelection, UIGlyphs.Copy, "Ctrl+D"),
            Entry(UIGraphCommands.DeleteSelection, UIGraphWords.DeleteSelection, UIGlyphs.Delete),
            Separator(),
            Entry(UIGraphCommands.Arrange, UIGraphWords.Arrange, UIGlyphs.Sort),
            Entry(UIGraphCommands.Fit, UIGraphWords.Fit, UIGlyphs.Fit)
        ]);

        // Pin, rename and delete are what a node is most often asked for: they stand in its action bar (SetNodeActionBar); what is
        // done to the node leads its "…", colour under it. A group's band has no bar, and nothing to copy or cut loose.
        NodeMenu = new MenuComponent().AddItems(
        [
            .. ItemEntries(
                inActionBar: true,
                Entry(UIGraphCommands.Copy, UIGraphWords.Copy, UIGlyphs.Copy, "Ctrl+C"),
                Entry(UIGraphCommands.Paste, UIGraphWords.Paste, UIGlyphs.Paste, "Ctrl+V"),
                Entry(UIGraphCommands.Duplicate, UIGraphWords.Duplicate, UIGlyphs.Copy, "Ctrl+D"),
                Entry(UIGraphCommands.DisconnectAll, UIGraphWords.DisconnectAll, UIGlyphs.Cut)
            ),
            Separator(),
            DeleteEntry()
        ]);
        GroupMenu = new MenuComponent().AddItems(ItemEntries(inActionBar: false));

        // Delete is every edge's; what else an edge's menu offers is the kind's, put ahead of it.
        EdgeMenu = new MenuComponent().AddItems([Entry(UIGraphCommands.DeleteEdge, UIGraphWords.DeleteEdge, UIGlyphs.Delete)]);

        SetDefaultRegion(UIGraphMenus.Main, Menu);
        SetDefaultRegion(UIGraphMenus.Node, NodeMenu);
        SetDefaultRegion(UIGraphMenus.Group, GroupMenu);
        SetDefaultRegion(UIGraphMenus.Edge, EdgeMenu);

        // The canvas's own menu, so an application appends to it rather than replacing it; SetContextMenu still overrides it whole.
        _ = SetContextMenu(CanvasMenu);
    }

    /// <summary>The corner menu's line-shape selector and its three checkable choices.</summary>
    private MenuItem EdgeShapeEntry()
    {
        MenuItem edgeShape = Entry(UIGraphCommands.EdgeShape, UIGraphWords.EdgeShape, UIGlyphs.Route, kind: UIMenuItemKind.Select);

        edgeShape.Items.Add(new MenuItem { Id = UIGraphCommands.EdgeShapeOrthogonal, Title = UIGraphWords.EdgeShapeOrthogonal, Kind = UIMenuItemKind.Check });
        edgeShape.Items.Add(new MenuItem { Id = UIGraphCommands.EdgeShapeBezier, Title = UIGraphWords.EdgeShapeBezier, Kind = UIMenuItemKind.Check });
        edgeShape.Items.Add(new MenuItem { Id = UIGraphCommands.EdgeShapeStraight, Title = UIGraphWords.EdgeShapeStraight, Kind = UIMenuItemKind.Check });

        return edgeShape;
    }

    /// <summary>
    /// What an item's menu and a group's menu both hold — built once for each, since an entry stands in one menu only — with the
    /// menu's own commands between the name and the colour, a rule over the colour.
    /// </summary>
    private MenuItem[] ItemEntries(bool inActionBar, params MenuItem[] commands)
    {
        MenuItem color = Entry(UIGraphCommands.Color, UIGraphWords.Color, UIGlyphs.Colorize, kind: UIMenuItemKind.Select);
        MenuItem pin = Entry(UIGraphCommands.Pin, UIGraphWords.Pinned, UIGlyphs.Pin, kind: UIMenuItemKind.Check);
        MenuItem rename = Entry(UIGraphCommands.Rename, UIGraphWords.Rename, UIGlyphs.Edit);

        FillColorChoices(color);

        pin.InActionBar = inActionBar;
        rename.InActionBar = inActionBar;

        return commands.Length == 0 ? [pin, rename, color] : [pin, rename, .. commands, Separator(), color];
    }

    /// <summary>A node's own delete, last and in the danger colour, as a destructive entry stands; the selection goes with the node.</summary>
    private MenuItem DeleteEntry()
    {
        MenuItem delete = Entry(UIGraphCommands.Delete, UIGraphWords.Delete, UIGlyphs.Delete);

        delete.IconColor = UIThemeColor.Danger;
        delete.TitleColor = UIThemeColor.Danger;
        delete.InActionBar = true;

        return delete;
    }

    /// <summary>The colour entry's choices: the colour taken away first, then each choice — checks the engine marks as the menu opens.</summary>
    private void FillColorChoices(MenuItem color)
    {
        color.Items.Clear();
        color.Items.Add(new MenuItem { Id = UIGraphCommands.DefaultColor, Title = UIGraphWords.DefaultColor, Kind = UIMenuItemKind.Check });

        IReadOnlyList<UIGraphColorChoice> choices = ColorChoices ?? UIGraphColorChoice.Defaults;

        for (var index = 0; index < choices.Count; index++)
            color.Items.Add(new MenuItem { Id = UIGraphCommands.ColorChoice(index), Title = choices[index].Title, Kind = UIMenuItemKind.Check });
    }

    /// <summary>
    /// Gets the menu in the panel over the canvas's leading corner: whole-sheet commands like arrange, fit and save, plus whatever the
    /// application appends. The panel folds to its header, which carries <see cref="SheetName"/>.
    /// </summary>
    /// <remarks>
    /// Application entries append after the fixed ones via <see cref="AddMenuEntries(MenuItem[])"/> (and the sibling Add*MenuEntries methods); a
    /// click on one raises <see cref="GraphEvents.MenuEntry"/> on the entry, naming it and what the menu was opened on.
    /// </remarks>
    public MenuComponent Menu { get; }

    /// <summary>
    /// Gets or sets the sheet's name in the corner menu panel's header, beside the menu's glyph; unset, the header says the package's
    /// word for the menu.
    /// </summary>
    [Translatable]
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = null)]
    public UIPhrase? SheetName { get; set; }

    /// <summary>
    /// Gets the menu the right button opens on the canvas's empty surface — the commands that edit the sheet.
    /// </summary>
    public MenuComponent CanvasMenu { get; }

    /// <summary>
    /// Gets the menu the right button opens on an item: pin, rename, copy, paste, duplicate, disconnect all, colour and delete.
    /// </summary>
    public MenuComponent NodeMenu { get; }

    /// <summary>
    /// Gets the menu the right button opens on a group's band: pin, rename and colour; on the node canvas, Disable for the nodes inside.
    /// </summary>
    public MenuComponent GroupMenu { get; }

    /// <summary>
    /// Gets the menu the right button opens on an edge: delete, and whatever the kind puts ahead of it.
    /// </summary>
    public MenuComponent EdgeMenu { get; }

    /// <summary>
    /// Gets the colours an item's or a group's menu offers, in their order.
    /// </summary>
    /// <remarks>Render-time only: the choices are how the menus are built.</remarks>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), IsBindable = false, GenerateSetter = false, DefaultValueMember = nameof(DefaultColorChoices))]
    public UIGraphColorChoice[]? ColorChoices
    {
        get;
        private set
        {
            field = value;

            foreach (MenuItem entry in _builtIn)
            {
                if (string.Equals(entry.Id, UIGraphCommands.Color, StringComparison.Ordinal))
                    FillColorChoices(entry);
            }
        }
    }

    /// <summary>
    /// Gets or sets the shape every edge is drawn in: stepped unless told otherwise, on every kind of canvas.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = UIGraphEdgeShape.Orthogonal)]
    public UIGraphEdgeShape? EdgeShape { get; set; }

    /// <summary>
    /// Gets or sets the step of the grid behind the canvas, in canvas units.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = 32d, GenerateSetter = false)]
    public double? GridSize { get; set; }

    /// <summary>
    /// Gets or sets whether the grid is drawn.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = true)]
    public bool? ShowGrid { get; set; }

    /// <summary>
    /// Gets or sets whether the canvas shows a ring when it takes the keyboard.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = false)]
    public bool? ShowFocusRing { get; set; }

    /// <summary>
    /// Gets or sets whether the canvas draws <see cref="Menu"/> in a folding panel over its leading corner, for input without a right
    /// button.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = true)]
    public bool? ShowMenuPanel { get; set; }

    /// <summary>
    /// Gets or sets whether the canvas draws a pressable overview map of the whole sheet in its corner, with the visible part marked.
    /// Off by default.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = false)]
    public bool? ShowMinimap { get; set; }

    /// <summary>
    /// Gets or sets whether hovering an item highlights what it connects to, dimming everything else. Off by default here; a layered
    /// graph turns it on.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = false)]
    public bool? HighlightOnHover { get; set; }

    /// <summary>
    /// Gets or sets whether every edit is saved as it is made, the save event raised with
    /// <see cref="UIGraphArguments.AutoSaveReason"/>.
    /// </summary>
    /// <remarks>For a page whose document is the application's at once rather than the viewer's until Ctrl+S. Off by default.</remarks>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = false)]
    public bool? AutoSave { get; set; }

    /// <summary>
    /// Gets or sets whether a node carries an action bar: the node menu's entries marked <c>InActionBar</c> — pin, rename and delete,
    /// and an application's own — as icons in a bar above the node the reader pressed, centred on it, until a press elsewhere or
    /// Escape; the rest behind its "…". Off by default.
    /// </summary>
    /// <remarks>
    /// Render-time only. The bar floats a small gap above the node at its size on screen, under it where the canvas leaves no room
    /// above, and stays over the node redrawn as the document changes. A read-only canvas, and one in the middle of a drag, shows
    /// none. A long press on a touch screen opens the node's menu with the bar's icons atop it.
    /// </remarks>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), IsBindable = false, DefaultValue = false)]
    public bool? NodeActionBar { get; set; }

    /// <summary>
    /// Gets or sets whether the menu a node bar's "…" opens repeats the entries the bar shows. Off by default: the "…" opens the rest
    /// of the node menu (colour, an application's own entries), and a right-click or a long press the whole of it.
    /// </summary>
    /// <remarks>Render-time only.</remarks>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), IsBindable = false, DefaultValue = false)]
    public bool? NodeActionBarRepeatInMore { get; set; }

    /// <summary>
    /// Gets or sets whether a moved item's position, and a node's size on the node canvas, snap to the grid step. On by default.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = true)]
    public bool? SnapToGrid { get; set; }

    /// <summary>
    /// Gets or sets how far the canvas may be zoomed out.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = 0.1d, GenerateSetter = false)]
    public double? MinZoom { get; set; }

    /// <summary>
    /// Gets or sets how far the canvas may be zoomed in.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = 2.5d, GenerateSetter = false)]
    public double? MaxZoom { get; set; }

    /// <summary>
    /// Gets or sets the least height the canvas stands at, in rem; a canvas given a height of its own — a fill — grows past it.
    /// </summary>
    [UIComponentProperty(Contract = typeof(IGraphCanvasComponent), DefaultValue = 32d, GenerateSetter = false)]
    public double? CanvasHeight { get; set; }

    /// <summary>
    /// Appends an entry to the corner menu, under the built-in commands.
    /// </summary>
    public T AddMenuEntry(MenuItem entry)
    {
        ArgumentNullException.ThrowIfNull(entry);

        _ = Menu.AddItems([entry]);
        return Self;
    }

    /// <summary>
    /// Appends a separator and then the given entries to the corner menu.
    /// </summary>
    public T AddMenuEntries(params MenuItem[] entries)
        => AppendEntries(Menu, entries);

    /// <inheritdoc cref="AddMenuEntries(MenuItem[])"/>
    public T AddMenuEntries(IEnumerable<MenuItem> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        return AppendEntries(Menu, [.. entries]);
    }

    /// <summary>
    /// Appends a separator and then the given entries to the menu the right button opens on the empty surface.
    /// </summary>
    public T AddContextMenuEntries(params MenuItem[] entries)
        => AppendEntries(CanvasMenu, entries);

    /// <inheritdoc cref="AddContextMenuEntries(MenuItem[])"/>
    public T AddContextMenuEntries(IEnumerable<MenuItem> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        return AppendEntries(CanvasMenu, [.. entries]);
    }

    /// <summary>
    /// Adds a separator and then the given entries to the menu the right button opens on an item, ahead of the rule over Delete,
    /// which stays last; the command hears which item.
    /// </summary>
    public T AddNodeMenuEntries(params MenuItem[] entries)
        => AddNodeMenuEntries((IEnumerable<MenuItem>)entries);

    /// <inheritdoc cref="AddNodeMenuEntries(MenuItem[])"/>
    public T AddNodeMenuEntries(IEnumerable<MenuItem> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);

        MenuItem[] buffer = [.. entries];

        if (buffer.Length == 0)
            return Self;

        IMenuItemModel[] items = [.. NodeMenu.Items ?? []];
        var deleteAt = Array.FindIndex(items, static item => string.Equals(item.Id, UIGraphCommands.Delete, StringComparison.Ordinal));

        if (items.Length == 0)
            _ = NodeMenu.SetItems(buffer);
        else if (deleteAt == 0)
            _ = NodeMenu.SetItems([.. buffer, Separator(), .. items]);
        else
            InsertAhead(NodeMenu, UIGraphCommands.Delete, [Separator(), .. buffer]);

        return Self;
    }

    /// <summary>
    /// Puts entries into a menu ahead of one command's entry and the rule over it, found by its command so a kind's own
    /// entries or a removed entry cannot shift them; at the end where the menu holds no such entry.
    /// </summary>
    protected void InsertAhead(MenuComponent menu, string command, params MenuItem[] entries)
    {
        ArgumentNullException.ThrowIfNull(menu);
        ArgumentNullException.ThrowIfNull(entries);

        IMenuItemModel[] items = [.. menu.Items ?? []];
        var at = Array.FindIndex(items, item => string.Equals(item.Id, command, StringComparison.Ordinal));

        if (at < 0)
            at = items.Length;
        else if (at > 0 && items[at - 1].Kind == UIMenuItemKind.Separator)
            at--;

        _ = menu.SetItems([.. items[..at], .. entries, .. items[at..]]);
    }

    /// <summary>
    /// Appends a separator and then the given entries to the menu the right button opens on an edge; the command hears which edge.
    /// </summary>
    public T AddEdgeMenuEntries(params MenuItem[] entries)
        => AppendEntries(EdgeMenu, entries);

    /// <inheritdoc cref="AddEdgeMenuEntries(MenuItem[])"/>
    public T AddEdgeMenuEntries(IEnumerable<MenuItem> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        return AppendEntries(EdgeMenu, [.. entries]);
    }

    /// <summary>
    /// Appends a separator and then the given entries to the menu the right button opens on a group's band; the command hears which group.
    /// </summary>
    public T AddGroupMenuEntries(params MenuItem[] entries)
        => AppendEntries(GroupMenu, entries);

    /// <inheritdoc cref="AddGroupMenuEntries(MenuItem[])"/>
    public T AddGroupMenuEntries(IEnumerable<MenuItem> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        return AppendEntries(GroupMenu, [.. entries]);
    }

    /// <summary>The application's entries under a menu's fixed ones, a rule between them when fixed entries precede them.</summary>
    protected T AppendEntries(MenuComponent menu, MenuItem[] entries)
    {
        ArgumentNullException.ThrowIfNull(menu);
        ArgumentNullException.ThrowIfNull(entries);

        if (entries.Length == 0)
            return Self;

        if (menu.Items is { Count: > 0 } existing && existing[^1].Kind != UIMenuItemKind.Separator)
            _ = menu.AddItems([Separator()]);

        _ = menu.AddItems(entries);

        return Self;
    }

    /// <summary>
    /// Removes entries with the given keys from the corner menu and collapses any orphaned separators.
    /// </summary>
    public T RemoveMenuEntries(params string[] commands)
        => RemoveEntries(Menu, commands);

    /// <summary>
    /// Removes entries with the given keys from the empty-surface context menu and collapses any orphaned separators.
    /// </summary>
    public T RemoveContextMenuEntries(params string[] commands)
        => RemoveEntries(CanvasMenu, commands);

    /// <summary>
    /// Removes entries with the given keys from an item's context menu and collapses any orphaned separators.
    /// </summary>
    public T RemoveNodeMenuEntries(params string[] commands)
        => RemoveEntries(NodeMenu, commands);

    /// <summary>
    /// Removes entries with the given keys from a group's context menu and collapses any orphaned separators.
    /// </summary>
    public T RemoveGroupMenuEntries(params string[] commands)
        => RemoveEntries(GroupMenu, commands);

    /// <summary>
    /// Removes entries with the given keys from an edge's context menu and collapses any orphaned separators.
    /// </summary>
    public T RemoveEdgeMenuEntries(params string[] commands)
        => RemoveEntries(EdgeMenu, commands);

    /// <summary>Strips matching entries (including nested choices) from a menu and trims leading, trailing and duplicate separators.</summary>
    private T RemoveEntries(MenuComponent menu, string[] commands)
    {
        ArgumentNullException.ThrowIfNull(menu);
        ArgumentNullException.ThrowIfNull(commands);

        if (commands.Length == 0 || menu.Items is not { Count: > 0 } existing)
            return Self;

        HashSet<string> targets = new(commands, StringComparer.Ordinal);
        List<IMenuItemModel> kept = FilterEntries(existing, targets);

        _ = menu.SetItems([.. kept]);

        return Self;
    }

    private static List<IMenuItemModel> FilterEntries(IReadOnlyList<IMenuItemModel> items, HashSet<string> targets)
    {
        List<IMenuItemModel> kept = [];

        foreach (IMenuItemModel item in items)
        {
            if (item.Kind == UIMenuItemKind.Separator)
            {
                if (kept.Count > 0 && kept[^1].Kind != UIMenuItemKind.Separator)
                    kept.Add(item);

                continue;
            }

            if (targets.Contains(item.Id))
                continue;

            if (item is MenuItem group && group.Items.Count > 0)
            {
                List<IMenuItemModel> nested = FilterEntries(group.Items, targets);

                group.Items.Clear();

                foreach (IMenuItemModel child in nested)
                {
                    if (child is MenuItem childEntry)
                        group.Items.Add(childEntry);
                }

                if (group.Items.Count == 0)
                    continue;
            }

            kept.Add(item);
        }

        if (kept.Count > 0 && kept[^1].Kind == UIMenuItemKind.Separator)
            kept.RemoveAt(kept.Count - 1);

        return kept;
    }

    /// <summary>
    /// Replaces the framework glyph of the canvas's own entries of one command with an application's icon, in every menu that has
    /// it.
    /// </summary>
    /// <remarks>See <see cref="UIGraphCommands"/> for the keys.</remarks>
    public T SetCommandIcon(string command, string icon)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(command);
        ArgumentException.ThrowIfNullOrWhiteSpace(icon);

        var found = false;

        foreach (MenuItem entry in _builtIn)
        {
            if (string.Equals(entry.Id, command, StringComparison.Ordinal))
            {
                entry.Icon = icon;
                found = true;
            }
        }

        return found ? Self : throw new ArgumentException($"'{command}' is not one of the canvas's own menu entries.", nameof(command));
    }

    /// <summary>
    /// Sets the colours an item's or a group's menu offers in place of the theme's series; the first choice, taking the colour away,
    /// stays ahead of them.
    /// </summary>
    public T SetColorChoices(params UIGraphColorChoice[] choices)
        => SetColorChoices((IEnumerable<UIGraphColorChoice>)choices);

    /// <inheritdoc cref="SetColorChoices(UIGraphColorChoice[])"/>
    public T SetColorChoices(IEnumerable<UIGraphColorChoice> choices)
    {
        ArgumentNullException.ThrowIfNull(choices);

        UIGraphColorChoice[] buffer = [.. choices];

        foreach (UIGraphColorChoice choice in buffer)
        {
            ArgumentNullException.ThrowIfNull(choice);
            ArgumentException.ThrowIfNullOrWhiteSpace(choice.Title);
            ArgumentException.ThrowIfNullOrWhiteSpace(choice.Color);
        }

        ColorChoices = buffer;
        return Self;
    }

    /// <summary>
    /// Sets the step of the grid behind the canvas.
    /// </summary>
    public T SetGridSize(double gridSize)
    {
        if (!double.IsFinite(gridSize))
            throw new ArgumentOutOfRangeException(nameof(gridSize), gridSize, "Grid size must be finite.");

        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(gridSize);

        GridSize = gridSize;
        return Self;
    }

    /// <summary>
    /// Sets how far the canvas may be zoomed out and in.
    /// </summary>
    public T SetZoomRange(double minZoom, double maxZoom)
    {
        if (!double.IsFinite(minZoom))
            throw new ArgumentOutOfRangeException(nameof(minZoom), minZoom, "Minimum zoom must be finite.");

        if (!double.IsFinite(maxZoom))
            throw new ArgumentOutOfRangeException(nameof(maxZoom), maxZoom, "Maximum zoom must be finite.");

        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(minZoom);
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(maxZoom, minZoom);

        MinZoom = minZoom;
        MaxZoom = maxZoom;

        return Self;
    }

    /// <summary>
    /// Sets the least height the canvas stands at, in rem.
    /// </summary>
    public T SetCanvasHeight(double canvasHeight)
    {
        if (!double.IsFinite(canvasHeight))
            throw new ArgumentOutOfRangeException(nameof(canvasHeight), canvasHeight, "Canvas height must be finite.");

        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(canvasHeight);

        CanvasHeight = canvasHeight;
        return Self;
    }

    /// <summary>
    /// Rounds a moved item's position to the grid's step.
    /// </summary>
    public T SetSnapToGrid()
        => SetSnapToGrid(true);

    /// <summary>
    /// Gives every node an action bar above it: the node menu's entries marked <c>InActionBar</c>, as icons.
    /// </summary>
    public T SetNodeActionBar()
        => SetNodeActionBar(true);

    /// <summary>A kind's own entry of the node menu, after Duplicate and Disconnect all and ahead of the rule over Colour.</summary>
    protected void AddNodeEntry(MenuItem entry)
    {
        ArgumentNullException.ThrowIfNull(entry);

        InsertAhead(NodeMenu, UIGraphCommands.Color, entry);
    }

    /// <summary>A built-in entry a kind puts ahead of the shared ones in a menu, as the node canvas puts Add node.</summary>
    protected void PrependEntries(MenuComponent menu, params MenuItem[] entries)
    {
        ArgumentNullException.ThrowIfNull(menu);
        ArgumentNullException.ThrowIfNull(entries);

        _ = menu.SetItems([.. entries, .. menu.Items ?? []]);
    }

    /// <summary>A part the kind carries as a region of the canvas, under a name its renderer reads it by.</summary>
    protected void SetCanvasRegion(string name, IVisualComponent component)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentNullException.ThrowIfNull(component);

        RegionEntries[name] = component;
    }

    /// <summary>Takes out every region whose name starts with the prefix — a kind's templates about to be built again.</summary>
    protected void RemoveCanvasRegions(string prefix)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(prefix);

        List<string> previous = [];

        foreach (var name in RegionEntries.Keys)
        {
            if (name.StartsWith(prefix, StringComparison.Ordinal))
                previous.Add(name);
        }

        foreach (var name in previous)
            _ = RegionEntries.Remove(name);
    }

    /// <summary>One of the canvas's own menu entries, in one of the framework's glyphs; remembered so SetCommandIcon can replace it.</summary>
    protected MenuItem Entry(string key, string title, string icon, string? shortcut = null, UIMenuItemKind kind = UIMenuItemKind.Item)
    {
        MenuItem entry = new() { Id = key, Title = title, Icon = icon, Shortcut = shortcut, Kind = kind };

        _builtIn.Add(entry);
        return entry;
    }

    /// <summary>A line between two groups of a menu's entries.</summary>
    protected static MenuItem Separator()
        => new() { Id = Guid.NewGuid().ToString("N"), Kind = UIMenuItemKind.Separator };

    /// <summary>Its save submits its form, so an <c>OnSubmit</c> document goes before the command (<c>graph.ts</c> registers it so).</summary>
    public bool SubmitsForm(string eventName)
        => eventName == GraphEvents.Save;

    /// <inheritdoc/>
    public virtual bool SubmitsComponent(string eventName)
        => false;

    /// <inheritdoc/>
    public virtual bool AllowsWhenReadOnly(string eventName, out IReadOnlyList<string> allowedFirstEventValues)
    {
        allowedFirstEventValues = [];
        return eventName == GraphEvents.NodeClick;
    }
}
