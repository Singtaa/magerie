// Public types of the spreadsheet module (#1088).

import type { ViewStyle, StyleProp, PointerEvent, ScrollEvent, KeyboardEvent } from "../styles"

/** What a pasted table hands seedSpreadsheetFromPaste: the paste
 *  classifier's spreadsheet intent satisfies it (js/src/paste). */
export interface SheetPaste {
    /** The whole text to import, `delimiter` between fields. */
    text: string
    delimiter: "\t" | "," | ";" | "|"
    /** The first row is a header: bold and frozen. */
    hasHeader: boolean
    /** The first rows as parsed, for the header's width. */
    sample?: readonly (readonly string[])[]
    /** Where the table came from: a Markdown table and JSON rows are read
     *  again from `text` (delimitedTable); the rest import as delimited. */
    source?: "tsv" | "html-table" | "csv-text" | "markdown" | "json"
    /** The copy's HTML table (Excel, Sheets, Numbers): imported with its
     *  look (bold, colours, number formats) in place of `text`. */
    html?: string
}

export interface SpreadsheetGridProps {
    /** A magerie.sheet workbook id. The grid shows its selected sheet. */
    sheetId: string
    /** Cell text size in points. Default 13. */
    fontSize?: number
    /** Takes keyboard focus (the node focuses it while it is the sole selection). */
    focusable?: boolean
    onFocus?: () => void
    onBlur?: () => void
    onKeyDown?: (e: KeyboardEvent) => void
    onPointerDown?: (e: PointerEvent) => void
    onPointerMove?: (e: PointerEvent) => void
    onPointerUp?: (e: PointerEvent) => void
    onLostPointerCapture?: (e: PointerEvent) => void
    /** Return false to let the scroll bubble on. */
    onScroll?: (e: ScrollEvent) => void | boolean
    /** Its box: the grid fills it, headers included. */
    style?: StyleProp<ViewStyle>
    testID?: string
}
