// panels: the module's public types (#926 A8).

import type { ReactNode } from "react"
import type { ActiveTool } from "../document"

export type TitleBarAction =
    | { type: "new" }
    | { type: "open" }
    | { type: "openUserLib" }
    | { type: "openRecent"; path: string }
    | { type: "clearRecent" }
    | { type: "save" }
    | { type: "saveAs" }
    /** The board's file selected in its folder (Finder, Explorer). */
    | { type: "showInFolder" }
    | { type: "importAsSubgraph" }
    | { type: "settings" }
    | { type: "feedback" }
    | { type: "about" }
    /** The Library panel; the titlebar runs its command (graph.openLibrary). */
    | { type: "library" }
    | { type: "setActiveTool"; tool: ActiveTool }
    | { type: "togglePlayback" }
    | { type: "stopPlayback" }
    /** Drag-to-scrub on the time readout (#467 follow-up): set the engine
     *  clock to `time` while paused (the setManualTime path). */
    | { type: "scrubTime"; time: number }
    | { type: "setSnapToGrid"; enabled: boolean }
    | { type: "setGridSize"; size: number }
    | { type: "setGridMajorEvery"; count: number }

/** An editor's content in the title bar's three pills (TitleBar's
 *  `editorContent`): after the menu button, the centre, the tools pill. */
export interface TitleBarEditorContent {
    meta: ReactNode
    /** Or, given `compact` (the bar is too narrow for the whole centre pill
     *  between the side pills), what fits: the board's name goes first. */
    center: ReactNode | ((compact: boolean) => ReactNode)
    /** The centre content's narrowest width, its flexible part (a name) at
     *  its minimum, as measured: when the room between the side pills is
     *  narrower, the row wraps and the centre pill takes its own row under
     *  the bar (#1265). Undefined: it never wraps. */
    centerFloor?: number
    tools: ReactNode
    /** The board's colour swatch and picker after the tools (the 3D editor's
     *  Paint tool paints with the board's colour). */
    colorSwatch?: boolean
    /** A tool group's flyout open under the tools pill (ToolFlyout), drawn
     *  by the title bar over a click-away backdrop that calls `onClose`. */
    flyout?: TitleBarEditorFlyout
}

/** The window side a title bar pill sits on (toolsPillSide). */
export type PillSide = "left" | "right"

/** An editor's open flyout: its rows, under the button spanning `anchor`
 *  (window points): centred on it, or with `align: "pill"` flush with its
 *  outer edge on the tools pill's side (menuLeftUnder), the way a menu opens. */
export interface TitleBarEditorFlyout {
    testID: string
    rows: ToolFlyoutRow[]
    anchor: { x: number; width: number }
    align?: "centre" | "pill"
    width?: number
    onClose: () => void
}

/** A flyout row (ToolFlyout): a tool or a command with its key, or a
 *  setting ticked when on. */
export type ToolFlyoutRow =
    | {
        testID: string
        label: string
        icon?: string
        /** A chord as keybindings write it ("W", "Cmd+E"). */
        shortcut?: string
        /** The tool in use: the row filled with the accent. */
        active?: boolean
        /** A setting: ticked when true (before the label, or after it when
         *  the row has an icon), a blank tick's room when false. */
        checked?: boolean
        disabled?: boolean
        onSelect: () => void
    }
    | { separator: true }
