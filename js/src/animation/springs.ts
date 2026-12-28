import type { SpringConfig } from "../magerie"
import type { SpringPreset } from "./types"

const defaultSpring: SpringConfig = {
    stiffness: 180,
    damping: 12,
    mass: 1,
}

const bouncySpring: SpringConfig = {
    stiffness: 300,
    damping: 10,
    mass: 1,
}

const stiffSpring: SpringConfig = {
    stiffness: 400,
    damping: 30,
    mass: 1,
}

const gentleSpring: SpringConfig = {
    stiffness: 120,
    damping: 14,
    mass: 1,
}

const wobblySpring: SpringConfig = {
    stiffness: 180,
    damping: 8,
    mass: 1,
}

const molassesSpring: SpringConfig = {
    stiffness: 80,
    damping: 20,
    mass: 2,
}

export const springs: Record<SpringPreset, SpringConfig> = {
    default: defaultSpring,
    bouncy: bouncySpring,
    stiff: stiffSpring,
    gentle: gentleSpring,
    wobbly: wobblySpring,
    molasses: molassesSpring,
}

export type { SpringPreset }
