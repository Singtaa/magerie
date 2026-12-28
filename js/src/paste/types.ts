// Shape of the paste classifier (#1090): what the clipboard holds, and what a
// paste could become. docs/proposals/smart-paste.md is the design.

/** The whole clipboard at one paste, built from the clipboard bindings
 *  (readClipboardSnapshot). Strings are "" when the flavour is absent. */
export interface ClipboardSnapshot {
    changeCount: number
    /** Raw flavour names, for the decision log. */
    types: string[]
    text: string
    html: string
    tsv: string
    /** Web URLs the clipboard names (not file URLs). */
    urls: string[]
    filePaths: string[]
    hasImage: boolean
    /** A flavour was over the native cap and came back empty. */
    truncated: boolean
}

export type SheetSource = "tsv" | "html-table" | "csv-text" | "markdown" | "json"
export type SheetDelimiter = "\t" | "," | ";" | "|"
import type { VideoLink } from "../webvideo"

export type MediaKind = "image" | "video" | "audio"

/** The hand-over for createSpreadsheetFromPaste (the Spreadsheet
 *  node's proposal, #1088, section 6): the node parses `text` natively; `sample` is at most 50 rows. */
export interface SpreadsheetIntent {
    kind: "spreadsheet"
    confidence: number
    source: SheetSource
    text: string
    html?: string
    delimiter: SheetDelimiter
    hasHeader: boolean
    sample: string[][]
}

export type PasteIntent =
    | { kind: "package"; confidence: number; text: string }
    | { kind: "files"; confidence: number; paths: string[] }
    | { kind: "image"; confidence: number }
    | SpreadsheetIntent
    /** One YouTube or Vimeo video (docs/proposals/webpage-video.md). */
    | { kind: "videoLink"; confidence: number; url: string; link: VideoLink }
    | { kind: "webpage"; confidence: number; urls: string[] }
    | { kind: "mediaUrl"; confidence: number; url: string; media: MediaKind }
    | { kind: "svg"; confidence: number; markup: string }
    /** Lottie (bodymovin) JSON: an animation for a Frame. */
    | { kind: "lottie"; confidence: number; text: string }
    | { kind: "color"; confidence: number; hex: string }
    | { kind: "text"; confidence: number; text: string }

export type PasteIntentKind = PasteIntent["kind"]

export interface ClassifyOptions {
    /** Whether text is a node package (the board's parsePackageFile). The
     *  classifier stays free of the document module this way. */
    isPackage?: (text: string) => boolean
}
