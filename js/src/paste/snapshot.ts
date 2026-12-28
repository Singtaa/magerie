// The clipboard at one paste, from the clipboard bindings (#1090). Text, file
// paths and the image come from the bindings the board always read (tests
// stub those one by one); getClipboardFlavors adds what they never exposed.

import type { ClipboardSnapshot } from "./types"

export function readClipboardSnapshot(): ClipboardSnapshot {
    const m = typeof magerie !== "undefined" ? magerie : undefined
    const flavors = typeof m?.getClipboardFlavors === "function"
        ? m.getClipboardFlavors()
        : { types: [], html: "", tsv: "", urls: [], truncated: false }
    return {
        changeCount: typeof m?.getClipboardChangeCount === "function" ? m.getClipboardChangeCount() : 0,
        types: flavors.types,
        text: typeof m?.getClipboardText === "function" ? m.getClipboardText() : "",
        html: flavors.html,
        tsv: flavors.tsv,
        urls: flavors.urls,
        filePaths: typeof m?.getClipboardFilePaths === "function" ? m.getClipboardFilePaths() : [],
        hasImage: typeof m?.hasClipboardImage === "function" ? m.hasClipboardImage() : false,
        truncated: flavors.truncated,
    }
}
