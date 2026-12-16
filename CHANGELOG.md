# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 2.21.0

### Added

- Corner menu view settings for edge shape (`UIGraphCommands.EdgeShape`, `EdgeShapeOrthogonal`, `EdgeShapeBezier`, `EdgeShapeStraight`) and grid snapping (`UIGraphCommands.SnapToGrid`), with localized `UIGraphWords` entries.
- `RemoveMenuEntries`, `RemoveContextMenuEntries`, `RemoveNodeMenuEntries`, `RemoveGroupMenuEntries`, and `RemoveEdgeMenuEntries` on `GraphCanvasComponentBase` to remove built-in or nested entries while collapsing orphaned separators.

### Changed

- Improved width-aware orthogonal lane routing and layered sheet layout, and updated plugin Less mixins (`ne-standard-ui.less`) for the 2.21.0 CSS selector, popup ground, and scroll-fade overhaul.
- Upgraded `DemoApp.Nodes` and `DemoApp.Graph` and moved `NE.Test.Standard.UI.Graph` into the public slice mirror.
- Built on the framework's 2.21.0 release.
