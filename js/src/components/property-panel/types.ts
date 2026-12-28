import type { ReactNode } from "react"
import type { ChangePhase } from "../../utils"

/** A pressed value box's screen rect: where its menu or picker opens. */
export interface PropertyAnchor {
    x: number
    y: number
    width: number
    height: number
}

export interface PropertyCardProps {
    /** The object's name, the card's header. Omit for a card with no header. */
    title?: string
    /** Its kind beside the title, in a Keycap ("Mesh", "Light and sky"). */
    type?: string
    /** Fills the column's height below a card above it (flex: 1). */
    fill?: boolean
    testID?: string
    children?: ReactNode
}

export interface PropertyTitleProps {
    title: string
    /** The kind, in a Keycap after the title. */
    type?: string
    testID?: string
}

export interface PropertySectionProps {
    /** Shown uppercase. */
    title: string
    testID?: string
}

/** The key mark: "on" where the property has a key at the playhead, "off"
 *  where it can be keyed and has none. */
export type PropertyKeyMark = "on" | "off"

export interface PropertyRowProps {
    label: string
    /** Omit for a property that cannot be keyed: the slot stays, empty, so
     *  every row's value ends at the same x. */
    keyMark?: PropertyKeyMark
    /** False in a panel where nothing can be keyed (a tool's options): no
     *  key-mark slot, so the value runs to the edge. Default true. */
    keySlot?: boolean
    /** The key mark pressed (it shows as a button only with this). */
    onKey?: () => void
    /** The label column's width; default PROPERTY_LABEL_WIDTH (120). A
     *  narrow panel with three numbers a row (the Hierarchy's inspector)
     *  gives a shorter one, the same for each of its rows. */
    labelWidth?: number
    /** testID; the label is `${testID}-label`, the key mark `${testID}-key`. */
    testID?: string
    /** The value column: a PropertyValue, PropertyAxes or any control. */
    children?: ReactNode
}

export interface PropertyValueProps {
    text: string
    /** A colour's swatch, before the text. */
    swatch?: string
    /** A choice: a chevron after the text. */
    choice?: boolean
    /** The box pressed, with its screen rect (the caller opens the menu). */
    onPress?: (anchor: PropertyAnchor) => void
    testID?: string
}

export interface PropertyAxesProps {
    /** One box an axis, already formatted ("0.0", "-90°"). */
    values: readonly string[]
    /** An axis box pressed: its index and screen rect. */
    onPress?: (axis: number, anchor: PropertyAnchor) => void
    /** testID; axis i is `${testID}-${i}`. */
    testID?: string
}

export interface PropertySwitchProps {
    label: string
    value: boolean
    onChange: (value: boolean) => void
    /** testID; the switch itself is `${testID}-switch`. */
    testID?: string
}

export interface PropertyNumberProps {
    value: number
    /** "live" while a drag runs, "commit" at its end and for a typed value. */
    onChange: (value: number, phase: ChangePhase) => void
    /** A drag's change a point, and what values snap to (Shift: a tenth).
     *  Default 0.01. */
    step?: number
    min?: number
    max?: number
    /** The shown text ("35°", "1.20 s"); default the value to the step's
     *  decimals. */
    format?: (value: number) => string
    /** The typed text to a value, for a format with units; default parseFloat. */
    parse?: (text: string) => number
    /** The value box; its text is `${testID}-text`. */
    testID?: string
}

export interface PropertyPercentProps {
    /** 0 to 1, shown as a percent ("50%"); a typed "50" is 0.5. */
    value: number
    /** A drag sends "live" values and one "commit"; typing one "commit". */
    onChange: (value: number, phase: ChangePhase) => void
    testID?: string
}
