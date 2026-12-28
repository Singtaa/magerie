// Smart paste's classifier (#1090): see README.md.

export type {
    ClipboardSnapshot, ClassifyOptions, MediaKind, PasteIntent, PasteIntentKind,
    SheetDelimiter, SheetSource, SpreadsheetIntent,
} from "./types"
export { classifyPaste, describePaste, pasteIntentLabel, webUrlOf, mediaKindOf, colorOf, isSvgMarkup } from "./classify"
export { parseDelimited, htmlTableRows, tableFromText, tableFromTsvFlavor, tableFromHtmlFlavor } from "./table"
export { readClipboardSnapshot } from "./snapshot"
