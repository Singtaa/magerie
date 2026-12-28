// Compact panel context, not full-screen: base type scale, and rows at the
// 26px control height so ports align.

import type React from "react"
import type { LayoutEvent } from "../../styles"
import type { DragHandleProps } from "../reorderable-list"

export interface NodeParamRowProps {
    tooltip?: NodeControlTooltip
    /** Omit to let the control fill the row (e.g. dropdown buttons). */
    label?: string
    /** Makes the whole row a Pressable (toggle rows). */
    onPress?: () => void
    /** For port-row alignment. */
    onLayout?: (e: { x: number; y: number; width: number; height: number }) => void
    testID?: string
    children: React.ReactNode
}

/** The param's name and what it does. */
export interface NodeControlTooltip {
    title: string
    description: string
}

export interface NodeControlLabelProps {
    tooltip?: NodeControlTooltip
    label: string
    /** Fixed width, e.g. to align swatches across rows. */
    width?: number
}

export interface NodeSectionProps {
    title: string
    /** Defaults to a slug of the title. */
    testID?: string
    children: React.ReactNode
}

export interface NodeSectionHeaderProps {
    /** Rendered uppercase; pass the plain name. */
    label: string
    collapsed: boolean
    /** 14px, before the label: makes collapsed stacks scannable. */
    icon?: string
    /** Accent dot: values differ from the schema defaults. */
    modified?: boolean
    /** Muted spec line ("off", "spacing 5% · jitter") shown only while
     *  collapsed. A lowercase fragment. */
    summary?: string
    /** On pointer-down, which survives the body's pointer capture. `accordion`
     *  (Alt): expand this, collapse siblings. `additive` (Shift): the
     *  independent toggle for accordion-by-default consumers. */
    onToggle: (accordion: boolean, additive?: boolean) => void
    /** A folded header can carry several ports along its edge. */
    minHeight?: number
    onLayout?: (event: LayoutEvent) => void
    /** The params container's horizontal padding, cancelled by a negative
     *  margin to paint edge to edge. Default 14. */
    insetX?: number
    /** The bevel groove along its top, which parts it from what is above.
     *  Off for the first row of a panel, whose own border is that line.
     *  Default true. */
    groove?: boolean
    /** Emitted on the Pressable; `-text`, `-icon`, and `-modified` variants
     *  go to the label, chevron, and modified dot. */
    testID?: string
}

export interface NodeListRowProps {
    testID?: string
    /** Accent border. */
    selected?: boolean
    /** Border plus outer glow (LayerRow's alt+drag filter target). */
    dropTarget?: boolean
    /** From ReorderableList; adds the grip at the leading edge. */
    dragHandleProps?: DragHandleProps
    /** Between the grip and the label: a toggle, thumbnail or icon. */
    leading?: React.ReactNode
    /** Typically `<NodeListRowLabel>`. */
    children: React.ReactNode
    /** Typically `<NodeListRowToggle>`s. */
    trailing?: React.ReactNode
    onSelect?: () => void
    onContextMenu?: (position: { x: number; y: number }) => void
    /** Default NODE_LIST_ROW_HEIGHT (50). */
    rowHeight?: number
}

export interface NodeListRowToggleProps {
    testID?: string
    /** Wins over `letter`. */
    icon?: string
    /** One glyph ("f", "α"). */
    letter?: string
    /** Default 14. */
    iconSize?: number
    /** Accent fill and white glyph; otherwise a hover-tinted bg. */
    active: boolean
    /** Off fades to 0.4, for always-visible toggles (lock, clipping). */
    dimWhenInactive?: boolean
    onPress: () => void
    accent?: string
    /** The glyph's colour; default the text colour. */
    glyphColor?: string
}

export interface NodeListRowLabelProps {
    testID?: string
    /** The rename input. Default `${testID}-input`. */
    editTestID?: string
    name: string
    /** Enables double-click rename. */
    onRename?: (newName: string) => void
    /** Each new value opens the edit: for a row whose own press handling (a
     *  list's drag) keeps the label from seeing its clicks, and which spots
     *  the double-click itself (NODE_LIST_DOUBLE_CLICK_MS). */
    editTrigger?: number
    /** Default fontSizeLg. */
    fontSize?: number
    color?: string
    /** How the name shows while not editing (a list's folder header as a
     *  SectionLabel); default plain text. */
    display?: (name: string) => React.ReactNode
}

export interface FieldKeysOptions {
    isEditing: boolean
    disabled?: boolean
    /** The editor's TextInput (one open at a time). */
    editorTestID: string
    /** Opens the editor on the shown value, its text selected; with `typed`,
     *  on that text, the caret after it. */
    open: (typed?: string) => void
    /** Commits and closes the editor. */
    commit: () => void
    /** Closes the editor, dropping what was typed. */
    cancel: () => void
}

export interface FieldKeys {
    /** On the field's root view: Tab order reads its rect. */
    rootTestID: string
    /** The field has the keys with its editor closed: draw the focus ring. */
    held: boolean
    /** Render inside the field's root while held. */
    heldInput: React.ReactElement | null
    /** The press that opens the editor. */
    start: () => void
    /** The editor's own key handler, for a tree with no keybindings
     *  provider; with one, the keys are taken before it. */
    onEditKeyDown: (e: { key: string; shiftKey?: boolean }) => void
}

/** Opens the picker without the swatch (GradientStopsEditor's double-click
 *  on a marker). */
export interface NodeColorEditorRef {
    openPicker: () => void
}
