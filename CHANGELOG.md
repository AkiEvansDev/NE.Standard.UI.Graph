# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 4.1.0

### Added

- Added *Copy* (`UIGraphCommands.Copy`, `UIGraphCommands.CopySelection`, `Ctrl+C`) and *Paste* (`UIGraphCommands.Paste`, `Ctrl+V`) entries to `NodeMenu` and `CanvasMenu` across `NodesComponent` (cross-sheet clipboard in the window, including read-only sheets) and `LayeredGraphComponent` / `ProductionGraphComponent` (within-sheet draft snapshots under `EditStructure`), anchoring `CanvasMenu` pastes at the pointer and cascading `NodeMenu` / `Ctrl+V` pastes by two grid steps.

### Changed

- Built on the framework's 4.1.0 release.

### Fixed

- Eliminated stationary lane wire jitter during node drags by scoping `LaneBox` obstacle checks to column neighbors and freezing stationary lanes while dragging, preserved internal level pin-aligned runs when snapping multi-node and group drops, isolated layered-layout column widths per disconnected subgraph, and ordered multi-pin forks and merges by pin depth.
