# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 4.0.0

### Breaking Changes

- Replaced `NodesComponent.MaxImageSize` / `SetMaxImageSize` with the framework's `IMaxFileSizeComponent` contract, generalized `NodesParametersComponent.SetCanvas<TCanvas>(...)` with `IViewValidatedComponent`, and removed `UIGraphCommands.Editor`.
- Updated graph client effects to `[UIClientEffect]` and migrated the browser client plugin to framework `ContractVersion = 5` and aligned Less tokens.

### Added

- Added `Image` on production graph entries (`UIResource`, `UICraft`, `UICraftDraft`) and paired craft `Workers` count in the production planner.
- Added `IEnumerable` overloads for `GraphCanvasComponentBase` menu and color choices (`AddMenuEntries`, `AddContextMenuEntries`, `AddNodeMenuEntries`, `AddEdgeMenuEntries`, `AddGroupMenuEntries`, `SetColorChoices`), `NodesComponentExtensions.OnImageUploadLiteral`, and `ITooltipComponent` / `IAccessibleNameComponent` support on `NodesParametersComponent`.

### Changed

- Optimized `UIProductionPlanner` matrix assembly to O(C * deg), filtered client DOM observers, and tightened canvas, card, and production rendering and tooltip localization.
- Built on the framework's 4.0.0 release.
