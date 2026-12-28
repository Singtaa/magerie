// Text image-source node params (#419).
export interface TextImageNodeParams {
    /** The text to render. Multiline; empty = no output. */
    content: string
    /** Font size in points (8-200). */
    fontSize: number
    /** Text color as a hex string ("#ffffff" or "#ffffffff"). */
    color: string
    bold: boolean
    /** Horizontal alignment (only meaningful once the text wraps to Wrap Width). */
    align: "left" | "center" | "right"
    /** Transparent margin in pixels around the text. */
    padding: number
    /** Wrap width in pixels (0 = no wrap; the raster grows to fit one line). */
    maxWidth: number
    /** System font family ("" = the platform default). */
    fontFamily?: string
}
