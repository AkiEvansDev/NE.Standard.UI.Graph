# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 4.2.1

### Added

- **Border and surface controls on Graph canvases and parameters**: implemented `IBorderedComponent` (`SetBorderThickness`, `SetBorderRadius`, `SetBorderColor`, and responsive `Bind*` counterparts) on `IGraphCanvasComponent` / `GraphCanvasComponentBase` (`.ui-graph__viewport`, keeping `NodesComponent.NodeCornerRadius` separate for nodes and group frames), and implemented `ISurfaceComponent` and `IBorderedComponent` on `NodesParametersComponent` (`.ui-graph-parameters`). Unframed (`0`) and one-sided borders automatically square default outer corners to `0` for full-bleed sheets while honoring an explicit `BorderRadius`, and `CanvasView` accounts for `clientLeft` and `clientTop` across live and cached gestures.

### Changed

- Built on the framework's 4.2.1 release.
