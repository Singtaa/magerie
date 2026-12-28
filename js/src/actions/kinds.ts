// The list of every ActionKind (#823), for code that walks the kinds: the
// remount table in history-remount.test.tsx checks it lists each one. The
// record makes the compiler hold this list to the ActionKind union, both
// ways.

import type { ActionKind } from "./types"

const KINDS: Record<ActionKind, true> = {
    "graph-snapshot": true,
    "paint-stroke": true,
    "color-drop": true,
    "layer-move": true,
    "layer-op": true,
    "image-flipH": true,
    "image-flipV": true,
    "image-rotate90": true,
    "image-fill": true,
    "image-contentAwareFill": true,
    "image-resize": true,
    "image-crop": true,
    "v-drag": true,
    "lasso-change": true,
    "action-bar-slot": true,
    "paint-group": true,
    "flipbook-frame-op": true,
    "sheet-edit": true,
    "mesh-edit": true,
    "scene-edit": true,
    "effect-edit": true,
}

export const ACTION_KINDS: readonly ActionKind[] = Object.keys(KINDS) as ActionKind[]
