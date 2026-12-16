// Classic head script, built as one with what it imports: as the parser produces the body, runs the shared pre-paint pass so stored
// boot patches, tree folds, held regions, tier classes, rail shapes, theme choices, timestamps, page-written words, file-tile sizes,
// and query-addressed tabs are in place before the first paint.

import { createPrePaintPass } from "./rendering/pre-paint-pass.ts";

(() => {
    const pass = createPrePaintPass(document, typeof location !== "undefined" ? location.search : "", true);

    const observer = new MutationObserver(records => {
        pass.retryPending();

        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof Element)
                    pass.visit(node);
            }
        }

        pass.retryPending();
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });

    document.addEventListener("DOMContentLoaded", () => {
        pass.visit(document.documentElement);
        pass.retryPending();
        observer.disconnect();
    });
})();
