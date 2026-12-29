# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 4.2.0

### Added

- **Split read-only node graph execution (`GraphEvents.Run`, `OnRun`)**: added `GraphEvents.Run` and `NodesComponentExtensions.OnRun` / `OnRunLiteral`, gating `Run` and `RunStop` behind `ShowRunPanel` (`IEventGateComponent`) and allowing read-only canvases to execute without saving (`IReadOnlyInteractiveComponent`, `SubmitsComponent`) while editable canvases commit only their own document; added `UIComponentReference` targeting overloads to `UINodeRuns`.

### Changed

- Built on the framework's 4.2.0 release.

### Fixed

- Enforced `UINodeImageLimits.MaxPixels` in `ImageWork.Draw` across `ResizeImageNode`, `RotateImageNode`, `CropImageNode`, `BlurImageNode`, `FlipImageNode`, and `GrayscaleImageNode`.
- Hardened canvas document editing, node parameter editors, run panel, and image uploads against inert and read-only states, and fixed `DemoApp.Graph` Planner SQLite startup.
