// node-graph/controls: the module's public types (#926 A8).

export interface CropRectRoles {
    left: string
    top: string
    right: string
    bottom: string
}

export type HueBandRole = "hue" | "range"

export interface HueBandBinding {
    value: number
    /** Non-curve wired: upstream drives the param; handle read-only. */
    disabled?: boolean
}

export interface SelectOption {
    label: string
    value: string
}

export type SteppedValue = number | null

export interface TransformGizmoRoles {
    translateX: string
    translateY: string
    scale: string
    rotation: string
}

export type GizmoMode = "translate" | "scale" | "rotate"
