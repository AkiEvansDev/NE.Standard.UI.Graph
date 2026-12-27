# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 4.0.1

### Changed

- Lowered the default `GraphCanvasComponentBase.MinZoom` (and client fallback) from `0.25` to `0.1` so wide sheets fit on narrow viewports without explicit `SetZoomRange` overrides.
- Replaced fixed-step curved-edge discretization with adaptive de Casteljau sagitta subdivision (`CurveFlatness = 0.24`, `MaxCurveDepth = 6`), pruned `placeLabels` obstacle and segment checks by X interval, deferred label placement when no edge has a caption, and skipped grid drawing and custom-property updates when the grid is off.
- Built on the framework's 4.0.1 release.

### Fixed

- Added hover and keyboard-focus styling across edge label chips (highlighting the linked edge line), read-only and pinned nodes and groups, node fold/pin buttons, and the minimap, including `forced-colors` outlines.
- Made production plan table rows directly keyboard-focusable (`Enter`/`Space`) instead of nesting button captions inside clickable rows, and offset the expanded mobile plan panel below the leading menu toggle so both controls stay clickable.
