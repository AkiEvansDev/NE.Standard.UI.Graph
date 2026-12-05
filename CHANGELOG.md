# Changelog — Graph

Each section below becomes the GitHub release body for that tag (`v<version>` in `NE.Standard.UI.Graph`) and is removed from this file after the release is cut.

## 2.15.3

- Replaces eager full-document `JSON.parse`/`JSON.stringify` cloning on every `DocumentHistory.commit` with versioned lazy materialization and periodic compaction, passes `CancellationToken.None` when clearing running node indicators in `UINodeRuns` `finally` blocks, and builds on the framework's 2.15.3 release.
