# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 2.22.4

### Changed

- Removed the outer contour from headed graph nodes at rest (open and folded) so the tinted header bleeds cleanly to the outer edge while keeping state and forced-colors frames intact, layered node tint as an opaque gradient over surface, and moved node/run progress and corner-stack animations to `transform`.
- Built on the framework's 2.22.4 release.
