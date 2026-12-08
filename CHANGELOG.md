# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 2.17.2

### Fixed

- **Faster initial graph open and SSR collection hydration:** switches node and group coordinate positioning to registered CSS `@property` `<number>` variables, pools `<line>` SVG edge elements and updates layered items in place, and batches `DraftedCollection` hydration onto a single microtask while skipping redundant initial SSR snapshots.
- **Sharp touch node dragging and hidden-tab (`0×0`) reveal handling:** quantizes pan and drag coordinates to the device pixel ratio (`DPR`), caches minimap node styles via `WeakMap`, sets `touch-action: none` and suppresses `SplittingAttribute` long-press menus during touch drags, skips `0×0` hidden-tab measurements in `snapBoxes` until a positive resize arrives, and redraws the minimap on non-refitting viewport reveals.
