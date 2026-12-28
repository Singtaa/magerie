// A node box's border, one rule for every node kind. Selected,
// the outline is drawn OUTSIDE the node, nodeBorderWidthSelected screen px at
// every zoom (the screen-space border, #1014, as a Frame's outline already
// was): drawn inset it was covered by anything that fills the node to its
// edge, and a native view over the node (a Webpage video) hid it whatever the
// board painted. Otherwise the node keeps its own inset border, dashed while
// hidden.

import type { ThemeColors, ThemeNodeGraph } from "../theme"

export interface NodeBorderState {
    selected: boolean
    hidden?: boolean
    /** A drop target's colour: outlines the node like a selection. */
    highlight?: string
}

export interface NodeBorderStyle {
    borderWidth: number
    borderColor: string
    borderStyle?: "dashed"
    borderScreenSpace?: boolean
}

export function nodeBorderStyle(ng: ThemeNodeGraph, colors: ThemeColors, state: NodeBorderState): NodeBorderStyle {
    if (state.highlight || state.selected) {
        return { borderWidth: ng.nodeBorderWidthSelected, borderColor: state.highlight ?? colors.nodeSelected, borderScreenSpace: true }
    }
    if (state.hidden) return { borderWidth: 1, borderColor: colors.textSecondary, borderStyle: "dashed" }
    return { borderWidth: ng.nodeBorderWidth, borderColor: colors.nodeBorder }
}
