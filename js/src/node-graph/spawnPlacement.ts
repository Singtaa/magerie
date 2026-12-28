// Where a node added from the Omni menu lands when the spot it asked for is
// taken (F17 in docs/ux/omni-menu-audit.md): a keyboard or click add steps
// down-right until its rect clears every node, so two Tab-adds don't stack,
// but only to spots on the board the user sees. With nodes selected it sits
// right of them instead, where their wire goes (spotBeside). A DROP keeps its
// point: the user chose that spot. A node made by letting go of a wire on the
// board keeps its port at the pointer when there is room, else takes the
// nearest clear spot (nearestFreeSpot). Pure and world-space, so the rule is
// pinned without a board.
//
// A node takes the room of its body AND the name tag under it
// (NAME_TAG_BAND): every add, paste and agent add places by this one rule, so
// none lands on a name or lays its own name on a node.

import { PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./titlePillMetrics"

/** A node's body, world px: the name tag is added here, not by callers. */
export interface SpawnRect {
    x: number
    y: number
    width: number
    height: number
}

/** Diagonal step per try, in world px: far enough to read as "the next one". */
export const SPAWN_STEP = 32
/** Clearance kept between the new node and its neighbours. */
export const SPAWN_GAP = 12
/** Gap between the selection and a node added beside it. */
export const BESIDE_GAP = 48
/** The name tag under a node's body, with its gap: part of the node's room. */
export const NAME_TAG_BAND = PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT

/** A node's body rect grown down to take in its name tag. */
export function withNameTag(rect: SpawnRect): SpawnRect {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height + NAME_TAG_BAND }
}

/** The y of a node placed under `above`, clear of its name tag. */
export function yBelow(above: Pick<SpawnRect, "y"> & { height?: number }): number {
    return above.y + (above.height ?? 0) + NAME_TAG_BAND + SPAWN_GAP
}

/** Whether two nodes' rooms (body and name tag) come within `gap`. */
export function nodesOverlap(a: SpawnRect, b: SpawnRect, gap = 0): boolean {
    return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
        && a.y < b.y + b.height + NAME_TAG_BAND + gap && b.y < a.y + a.height + NAME_TAG_BAND + gap
}

/**
 * The first position at or after `rect`'s, stepping down-right by
 * `SPAWN_STEP`, where `rect` overlaps none of `occupied`. A step is taken
 * only if its centre, the spot an add is centred on, lies on `view` (the
 * board the user sees, world px), so the node shows. When no clear spot in
 * view remains, `rect`'s own spot is kept, overlap and all, rather than one
 * off the view. The asked spot itself needs no view.
 */
export function firstFreeSpot(rect: SpawnRect, occupied: readonly SpawnRect[], view: SpawnRect): { x: number; y: number } {
    const clear = (x: number, y: number) =>
        !occupied.some(o => nodesOverlap({ x, y, width: rect.width, height: rect.height }, o, SPAWN_GAP))
    if (clear(rect.x, rect.y)) return { x: rect.x, y: rect.y }
    // Steps only grow, so the first centre past the view's right or bottom
    // edge ends the search.
    const hw = rect.width / 2
    const hh = rect.height / 2
    for (let x = rect.x + SPAWN_STEP, y = rect.y + SPAWN_STEP;
        x + hw <= view.x + view.width && y + hh <= view.y + view.height;
        x += SPAWN_STEP, y += SPAWN_STEP) {
        if (x + hw >= view.x && y + hh >= view.y && clear(x, y)) return { x, y }
    }
    return { x: rect.x, y: rect.y }
}

/**
 * The spot nearest `rect`'s own, on a `SPAWN_STEP` grid around it, where
 * `rect` overlaps none of `occupied` and its centre lies on `view`: a node
 * made by letting go of a wire on the board stays as close to the release as
 * room allows, in any direction. `rect`'s own spot when it is clear, or when
 * no clear spot is on view.
 */
export function nearestFreeSpot(rect: SpawnRect, occupied: readonly SpawnRect[], view: SpawnRect): { x: number; y: number } {
    const clear = (x: number, y: number) =>
        !occupied.some(o => nodesOverlap({ x, y, width: rect.width, height: rect.height }, o, SPAWN_GAP))
    if (clear(rect.x, rect.y)) return { x: rect.x, y: rect.y }
    const cx = rect.width / 2
    const cy = rect.height / 2
    const onView = (x: number, y: number) =>
        x + cx >= view.x && x + cx <= view.x + view.width && y + cy >= view.y && y + cy <= view.y + view.height
    // Ring r holds the grid spots r steps out (Chebyshev); every spot in it is
    // at least r steps away, so once r*r passes the best found, none is nearer.
    const rings = Math.ceil(Math.max(view.width, view.height) / SPAWN_STEP) + 1
    let best: { x: number; y: number; d: number } | null = null
    for (let r = 1; r <= rings && (!best || r * r < best.d); r++) {
        for (let i = -r; i <= r; i++) {
            for (const [dx, dy] of [[i, -r], [i, r], [-r, i], [r, i]]) {
                const d = dx * dx + dy * dy
                if (best && d >= best.d) continue
                const x = rect.x + dx * SPAWN_STEP
                const y = rect.y + dy * SPAWN_STEP
                if (onView(x, y) && clear(x, y)) best = { x, y, d }
            }
        }
    }
    return best ? { x: best.x, y: best.y } : { x: rect.x, y: rect.y }
}

/** The rect around `rects`; undefined for none. */
export function boundsOf(rects: readonly SpawnRect[]): SpawnRect | undefined {
    if (rects.length === 0) return undefined
    const minX = Math.min(...rects.map(r => r.x))
    const minY = Math.min(...rects.map(r => r.y))
    const maxX = Math.max(...rects.map(r => r.x + r.width))
    const maxY = Math.max(...rects.map(r => r.y + r.height))
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/**
 * The offset that moves a whole GROUP clear of `occupied`, keeping its own
 * layout: a Library brush lands with its Shape and Grain nodes beside it, and
 * all three step together. The group's bounding box steps like one node.
 */
export function groupClearOffset(group: readonly SpawnRect[], occupied: readonly SpawnRect[], view: SpawnRect): { dx: number; dy: number } {
    const box = boundsOf(group)
    if (!box) return { dx: 0, dy: 0 }
    const free = firstFreeSpot(box, occupied, view)
    return { dx: free.x - box.x, dy: free.y - box.y }
}

/**
 * Where a keyboard add of `size` lands while `selection` (the selected
 * nodes' bounds) is selected: `BESIDE_GAP` right of it, tops aligned,
 * stepping down by `SPAWN_STEP` until it clears `occupied`. Only spots
 * whose centre lies on `view`; null when none is left, and the add lands as
 * if nothing were selected.
 */
export function spotBeside(selection: SpawnRect, size: { width: number; height: number }, occupied: readonly SpawnRect[], view: SpawnRect): { x: number; y: number } | null {
    const x = selection.x + selection.width + BESIDE_GAP
    const cx = x + size.width / 2
    if (cx < view.x || cx > view.x + view.width) return null
    for (let y = selection.y; y + size.height / 2 <= view.y + view.height; y += SPAWN_STEP) {
        if (y + size.height / 2 < view.y) continue
        if (!occupied.some(o => nodesOverlap({ x, y, width: size.width, height: size.height }, o, SPAWN_GAP))) return { x, y }
    }
    return null
}
