import type { ViewStyle } from "../../styles"
import type { Tokenizer, StyledToken, TokenizedLine, LineDecoration, TokenizerState } from "../../tokenizers"

export type { Tokenizer, StyledToken, TokenizedLine, LineDecoration, TokenizerState }

export interface Pos {
    line: number
    col: number
}

/** May be backwards: start after end. */
export interface Selection {
    start: Pos
    end: Pos
}

/** Internal: not exported from index.ts. */
export interface UndoEntry {
    lines: string[]
    cursor: Pos
}

export type StyledTextEditAction =
    | { type: "change"; text: string }
    | { type: "cursorChange"; cursor: Pos; selection: Selection | null }
    | { type: "save" }
    | { type: "escape" }

export interface StyledTextEditProps {
    value: string
    onAction?: (action: StyledTextEditAction) => void
    /** null = plain text. */
    tokenizer?: Tokenizer | null
    /** Default true. */
    editable?: boolean
    /** Default true. */
    showLineNumbers?: boolean
    /** Default 13. */
    fontSize?: number
    /** Default: the platform monospace stack. */
    fontFamily?: string
    /** Spaces. Default 4. */
    tabSize?: number
    testID?: string
    style?: ViewStyle
}
