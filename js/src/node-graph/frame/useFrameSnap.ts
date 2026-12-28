// Frame snapping for gestures (docs/frame-alignment-design.md). One service
// per NodeGraph, read through FrameSnapContext by every move / resize / draw
// site. A session snapshots targets at the press and snaps the RAW position
// each move; Ctrl is read per move (on the Mac, Ctrl at the press is a
// right-click). Guides go to a channel: a move re-renders only the guides.

import React from "react"
import type { SharedValue } from "../../animation"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import { snapTargets, snapMove, snapPoint, snapPointAlong, snappedGaps, measureBoxes, BreakAway, withGuideLines, type Box, type IdBox, type PointSnap, type FrameSnapPrefs, type Measure, type SnapAxes, type SnapFeedback, type SnapOptions, type SnapTargets } from "../../frame-snap"
import { frameMemberBoxes, frameRectBox, unionBox, frameAnchorPoints, frameWorldSpace, groupPivotTargets, type FrameSnapScene } from "./frameSnapBounds"
import { readFrameGuides } from "./frameGuides"
import { frameSnapPrefs } from "./frameSnapPrefs"
import type { FrameSnapApi, SizeLabel, FrameStateRenderData } from "./types"

/** Screen px: snap reach at every zoom. */
export const SNAP_TOLERANCE_PX = 6

export interface FrameGuides extends SnapFeedback {
    /** World position of the Frame's top-left (guides are Frame space). */
    originX: number
    originY: number
    /** The moving selection's box, Frame space, when the caller has no box
     *  of its own (a path body drag). */
    box?: Box
    /** Alt+hover measure: the hovered target and the dashed edge runs (its
     *  distance marks are `gaps`). */
    measure?: Pick<Measure, "target" | "extensions">
    /** A gesture's live size (a move, a draw, a point drag); wins over the
     *  selection's own label while it is up. */
    label?: SizeLabel
}

/** What the box of a gesture shows once it has landed (`settle`). */
export interface SettleShow {
    /** Distance marks to the members its snapped edges lined up with. */
    gaps?: boolean
    /** Its size label. */
    label?: boolean
}

export interface MoveSnapSession {
    /** World delta in, snapped world delta out. */
    snap(rawDx: number, rawDy: number, ctrl: boolean): { dx: number; dy: number }
    end(): void
}

export interface AnchorSnapSession {
    /** The dragged anchor's raw position in world space, as drawn (through
     *  its group chain), in; snapped out (same space). `axes`: as a point
     *  session's, for a points box's dragged edge or corner. */
    snap(x: number, y: number, ctrl: boolean, axes?: SnapAxes): { x: number; y: number }
    end(): void
}

export interface HandleSnapSession {
    /** A Bezier handle's raw end point and its anchor, both in world space
     *  as drawn (through the group chain), in; the end point to keep out
     *  (same space). Shift: the
     *  handle turns to the nearest 45° step, its length kept, and nothing
     *  snaps (Shift wins, as in Figma). */
    snap(anchorX: number, anchorY: number, endX: number, endY: number, mods: { ctrl: boolean; shift: boolean }): { x: number; y: number }
    end(): void
}

export const FrameSnapContext = React.createContext<FrameSnapApi | null>(null)

export function useFrameSnapApi(): FrameSnapApi | null {
    return React.useContext(FrameSnapContext)
}

const noSubscribe = () => () => {}

/** Alt measure is up: member style bars step aside so they never sit on a
 *  run. Re-renders only when that flips, not on every snapped move. */
export function useFrameMeasureShown(): boolean {
    const api = useFrameSnapApi()
    return React.useSyncExternalStore(api?.subscribeGuides ?? noSubscribe, () => !!api?.guides()?.measure)
}

export interface UseFrameSnapInputs {
    nodes: readonly GraphNode[]
    paths: readonly VectorPath[]
    groups: readonly VectorGroup[]
    images: readonly FrameImageElement[]
    texts: readonly TextObject[]
    frameStateData: Map<string, FrameStateRenderData> | undefined
    textRect: (id: string) => { x: number; y: number; width: number; height: number } | undefined
    viewportScale: SharedValue<number>
    /** Every selected member id (paths, images, texts). */
    selection: () => readonly string[]
    copyFor?: FrameSnapApi["beginCopyFor"]
    /** Rulers show, so the Frames' guides snap (under each Frame's own-lines
     *  toggle). */
    guidesShown?: boolean
}

const FRAME_TYPE = "vectorFrame"

export function useFrameSnap(inputs: UseFrameSnapInputs): FrameSnapApi {
    const ref = React.useRef(inputs)
    ref.current = inputs
    return React.useMemo((): FrameSnapApi => {
        let current: FrameGuides | null = null
        const listeners = new Set<() => void>()
        const publish = (g: FrameGuides | null) => {
            if (g === current || (!g && !current)) return
            current = g
            for (const l of [...listeners]) l()
        }
        const frameOf = (id: string): string | undefined => {
            const i = ref.current
            return i.paths.find(p => p.id === id)?.frameId
                ?? i.images.find(e => e.id === id)?.frameId
                ?? i.texts.find(t => t.id === id)?.frameId
        }
        const sceneFor = (frame: GraphNode): FrameSnapScene => {
            const i = ref.current
            return { frame, paths: i.paths, groups: i.groups, images: i.images, texts: i.texts, overrides: i.frameStateData?.get(frame.id)?.overrides, textRect: i.textRect }
        }
        const tolerance = () => SNAP_TOLERANCE_PX / (((ref.current.viewportScale.value as number) || 1))
        const opts = (prefs: FrameSnapPrefs, ctrl: boolean, brk: BreakAway): SnapOptions => ({
            tolerance: tolerance(),
            objects: !ctrl && (prefs.shapes || prefs.frame),
            pixel: !ctrl && prefs.pixels,
            distances: prefs.distances,
            ignore: brk.ignore(),
        })
        const setup = (frameId: string, exclude: readonly string[], anchor?: { pathId: string; indices: readonly number[] }, pivotOf?: string) => {
            const frame = ref.current.nodes.find(n => n.id === frameId && n.type === FRAME_TYPE)
            if (!frame) return null
            const prefs = frameSnapPrefs(frame)
            const scene = sceneFor(frame)
            const boxes = frameMemberBoxes(scene)
            const points = !prefs.shapes ? []
                : anchor ? frameAnchorPoints(scene, anchor)
                : pivotOf ? groupPivotTargets(scene, pivotOf)
                : []
            const targets: SnapTargets = snapTargets(frameRectBox(frame), prefs.shapes ? boxes : [], new Set(exclude), prefs.frame, points)
            return { frame, prefs, boxes, targets: withGuideLines(targets, ref.current.guidesShown && prefs.frame ? readFrameGuides(frame.params) : []), brk: new BreakAway() }
        }
        const feedback = (frame: GraphNode, f: SnapFeedback, box?: Box, label?: SizeLabel) =>
            publish(f.guides.length || f.gaps.length || box || label ? { originX: frame.x, originY: frame.y, guides: f.guides, gaps: f.gaps, box, label } : null)
        const toWorld = (frame: GraphNode, b: Box): Box => ({ minX: b.minX + frame.x, minY: b.minY + frame.y, maxX: b.maxX + frame.x, maxY: b.maxY + frame.y })
        const sizeOf = (box: Box): SizeLabel => ({ box, w: box.maxX - box.minX, h: box.maxY - box.minY })
        /** `settle` for a point session: `last` is its latest snap. */
        const settle = (s: { frame: GraphNode; prefs: FrameSnapPrefs; targets: SnapTargets }, last: PointSnap | null, box: Box, show: SettleShow) => {
            const fb = { minX: box.minX - s.frame.x, minY: box.minY - s.frame.y, maxX: box.maxX - s.frame.x, maxY: box.maxY - s.frame.y }
            const gaps = show.gaps && last && s.prefs.distances ? snappedGaps(fb, { x: last.lines.x?.value, y: last.lines.y?.value }, s.targets) : []
            feedback(s.frame, { guides: last?.guides ?? [], gaps }, undefined, show.label ? sizeOf(box) : undefined)
        }
        let measuring = false
        // The selection label, kept while the selection and the scene hold.
        let selected: { key: string; src: readonly unknown[]; label: SizeLabel | null } | null = null
        // One Alt hover's boxes: built once, reused while the scene and the
        // selection hold (no button is down, so they rarely move).
        let hover: { frame: GraphNode; sel: string; src: readonly unknown[]; rect: Box; boxes: IdBox[]; selBox: Box; target?: Box } | null = null
        const contains = (b: Box, x: number, y: number) => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY
        const area = (b: Box) => (b.maxX - b.minX) * (b.maxY - b.minY)

        return {
            beginMove(ids, showBox = false) {
                const fid = ids.length ? frameOf(ids[0]) : undefined
                if (!fid || ids.some(id => frameOf(id) !== fid)) return null
                const s = setup(fid, ids)
                if (!s) return null
                this.endMeasure()
                const moving = new Set(ids)
                const start: Box | null = unionBox(s.boxes.filter(b => moving.has(b.id)).map(b => b.box))
                if (!start) return null
                return {
                    snap(rawDx, rawDy, ctrl) {
                        const raw = { minX: start.minX + rawDx, minY: start.minY + rawDy, maxX: start.maxX + rawDx, maxY: start.maxY + rawDy }
                        let r = snapMove(raw, s.targets, opts(s.prefs, ctrl, s.brk))
                        if (s.brk.update(r.lines, tolerance(), { x: rawDx, y: rawDy })) r = snapMove(raw, s.targets, opts(s.prefs, ctrl, s.brk))
                        const moved = { minX: raw.minX + r.dx, minY: raw.minY + r.dy, maxX: raw.maxX + r.dx, maxY: raw.maxY + r.dy }
                        feedback(s.frame, r, showBox ? moved : undefined, sizeOf(toWorld(s.frame, moved)))
                        return { dx: rawDx + r.dx, dy: rawDy + r.dy }
                    },
                    end() { publish(null) },
                }
            },
            beginMoveFor(leadId, showBox) {
                const sel = ref.current.selection()
                return this.beginMove(sel.length > 1 && sel.includes(leadId) ? sel : [leadId], showBox)
            },
            beginPoint(frameId, exclude = [], pivotOf) {
                const s = setup(frameId, exclude, undefined, pivotOf)
                if (!s) return null
                this.endMeasure()
                let last: PointSnap | null = null
                return {
                    snap(wx, wy, ctrl, axes, quiet) {
                        const px = wx - s.frame.x
                        const py = wy - s.frame.y
                        const at = (o: SnapOptions) => axes && "along" in axes ? snapPointAlong(px, py, axes.along, s.targets, o) : snapPoint(px, py, s.targets, o, axes)
                        let r = at(opts(s.prefs, ctrl, s.brk))
                        if (s.brk.update(r.lines, tolerance(), { x: px, y: py })) r = at(opts(s.prefs, ctrl, s.brk))
                        last = r
                        if (!quiet) feedback(s.frame, r)
                        return { x: r.x + s.frame.x, y: r.y + s.frame.y }
                    },
                    settle(box, show) { settle(s, last, box, show) },
                    end() { publish(null) },
                }
            },
            beginAnchor(pathId, moving) {
                const fid = frameOf(pathId)
                const s = fid ? setup(fid, [pathId], { pathId, indices: moving }) : null
                if (!s) return null
                this.endMeasure()
                const space = frameWorldSpace(s.frame)
                return {
                    snap(x, y, ctrl, axes) {
                        const p = space.toFrame(x, y)
                        // A line's direction in Frame space: the map's linear part.
                        const o = space.toFrame(0, 0)
                        const along = axes && "along" in axes ? (q => ({ x: q.x - o.x, y: q.y - o.y }))(space.toFrame(axes.along.x, axes.along.y)) : null
                        const at = (so: SnapOptions) => along ? snapPointAlong(p.x, p.y, along, s.targets, so) : snapPoint(p.x, p.y, s.targets, so, axes && !("along" in axes) ? axes : undefined)
                        let r = at(opts(s.prefs, ctrl, s.brk))
                        if (s.brk.update(r.lines, tolerance(), { x: p.x, y: p.y })) r = at(opts(s.prefs, ctrl, s.brk))
                        feedback(s.frame, r)
                        // Unsnapped axes keep the raw value exactly (no
                        // round trip through the matrix).
                        if (!r.lines.x && !r.lines.y && r.x === p.x && r.y === p.y) return { x, y }
                        return space.fromFrame(r.x, r.y)
                    },
                    end() { publish(null) },
                }
            },
            beginHandle(pathId) {
                const fid = frameOf(pathId)
                const s = fid ? setup(fid, [pathId], { pathId, indices: [] }) : null
                if (!s) return null
                this.endMeasure()
                const space = frameWorldSpace(s.frame)
                const STEP = Math.PI / 4
                // cos / sin of a 45° multiple, with the axis zeros exact.
                const unit = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v)
                return {
                    snap(ax, ay, ex, ey, mods) {
                        const a = space.toFrame(ax, ay)
                        const p = space.toFrame(ex, ey)
                        if (mods.shift) {
                            publish(null)
                            const len = Math.hypot(p.x - a.x, p.y - a.y)
                            const ang = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / STEP) * STEP
                            return space.fromFrame(a.x + len * unit(Math.cos(ang)), a.y + len * unit(Math.sin(ang)))
                        }
                        let r = snapPoint(p.x, p.y, s.targets, opts(s.prefs, mods.ctrl, s.brk))
                        if (s.brk.update(r.lines, tolerance(), { x: p.x, y: p.y })) r = snapPoint(p.x, p.y, s.targets, opts(s.prefs, mods.ctrl, s.brk))
                        feedback(s.frame, r)
                        if (!r.lines.x && !r.lines.y && r.x === p.x && r.y === p.y) return { x: ex, y: ey }
                        return space.fromFrame(r.x, r.y)
                    },
                    end() { publish(null) },
                }
            },
            beginPointForMember(id) {
                const fid = frameOf(id)
                return fid ? this.beginPoint(fid, [id]) : null
            },
            measureAt(wx, wy, viewMoved = false) {
                const sel = ref.current.selection()
                const fid = sel.length ? frameOf(sel[0]) : undefined
                const frame = fid && sel.every(id => frameOf(id) === fid)
                    ? ref.current.nodes.find(n => n.id === fid && n.type === FRAME_TYPE) : undefined
                const rect = frame && frameRectBox(frame)
                const px = frame ? wx - frame.x : 0
                const py = frame ? wy - frame.y : 0
                if (!frame || !rect || !contains(rect, px, py)) return this.endMeasure()
                const picked = new Set(sel)
                const i = ref.current
                const src = [i.paths, i.groups, i.images, i.texts, i.frameStateData]
                const key = sel.join(",")
                if (!hover || hover.frame !== frame || hover.sel !== key || hover.src.some((v, k) => v !== src[k])) {
                    const boxes = frameMemberBoxes(sceneFor(frame))
                    const selBox = unionBox(boxes.filter(b => picked.has(b.id)).map(b => b.box))
                    if (!selBox) return this.endMeasure()
                    hover = { frame, sel: key, src, rect, boxes, selBox }
                }
                const { boxes, selBox, rect: frameBox } = hover
                // The smallest other member under the pointer, so an inner
                // shape wins over the one around it.
                let target: Box = frameBox
                for (const b of boxes) {
                    if (!picked.has(b.id) && contains(b.box, px, py) && (target === frameBox || area(b.box) < area(target))) target = b.box
                }
                if (measuring && target === hover.target && !viewMoved) return
                hover.target = target
                const m = measureBoxes(selBox, target)
                measuring = true
                publish({ originX: frame.x, originY: frame.y, guides: [], gaps: m.gaps, measure: { target: m.target, extensions: m.extensions } })
            },
            endMeasure() {
                hover = null
                if (!measuring) return
                measuring = false
                publish(null)
            },
            frameAt(wx, wy) {
                const frames = ref.current.nodes.filter(n => n.type === FRAME_TYPE)
                for (let k = frames.length - 1; k >= 0; k--) {
                    const f = frames[k]
                    const b = frameRectBox(f)
                    if (wx >= f.x && wy >= f.y && wx <= f.x + b.maxX && wy <= f.y + b.maxY) return f.id
                }
                return null
            },
            selectionLabel() {
                const i = ref.current
                const sel = i.selection()
                const fid = sel.length ? frameOf(sel[0]) : undefined
                const frame = fid && sel.every(id => frameOf(id) === fid)
                    ? i.nodes.find(n => n.id === fid && n.type === FRAME_TYPE) : undefined
                if (!frame) return null
                const key = sel.join(",")
                const src = [frame, i.paths, i.groups, i.images, i.texts, i.frameStateData]
                if (selected && selected.key === key && selected.src.every((v, k) => v === src[k])) return selected.label
                // Only the selected members' geometry: a live edit rebuilds it
                // per move. Groups stay whole for their chains.
                const want = new Set(sel)
                const all = sceneFor(frame)
                const only = { ...all, paths: all.paths.filter(p => want.has(p.id)), images: all.images.filter(e => want.has(e.id)), texts: all.texts.filter(t => want.has(t.id)) }
                const u = unionBox(frameMemberBoxes(only).map(b => b.box))
                selected = { key, src, label: u ? sizeOf(toWorld(frame, u)) : null }
                return selected.label
            },
            subscribeGuides(l) {
                listeners.add(l)
                return () => { listeners.delete(l) }
            },
            guides: () => current,
            beginCopyFor: (leadId, deep) => ref.current.copyFor?.(leadId, deep) ?? null,
            selectionBox() {
                const sel = ref.current.selection()
                const fid = sel.length ? frameOf(sel[0]) : undefined
                const frame = fid && sel.every(id => frameOf(id) === fid)
                    ? ref.current.nodes.find(n => n.id === fid && n.type === FRAME_TYPE) : undefined
                const box = frame ? unionBox(frameMemberBoxes(sceneFor(frame), sel).map(b => b.box)) : null
                return frame && box ? { frame, box } : null
            },
        }
    }, [])
}

export interface MoveSnapper {
    snap(rawDx: number, rawDy: number, ctrl: boolean): { dx: number; dy: number }
    end(): void
}

/** What a press reads: the platform's primary modifier picks a grouped
 *  member itself (Cmd on Mac, Ctrl elsewhere) (#993). */
export interface DragKeys { metaKey: boolean; ctrlKey: boolean }

/**
 * A drag's keys at the press. `deep`: the primary modifier was down.
 * `deepCtrl`: that modifier was Ctrl and it moved a member alone where the
 * press would otherwise move its group (`movesGroup`), so it is deep's, not
 * snap-off's, until released. Anywhere else a Ctrl press drops snapping as
 * it always has. On Mac a Ctrl press is a right-click, so `deepCtrl` is never
 * set there.
 */
export function dragKeysAtPress(e: DragKeys, platform: string, movesGroup: boolean): { deep: boolean; deepCtrl: boolean } {
    const deep = platform === "macos" ? e.metaKey : e.ctrlKey
    return { deep, deepCtrl: deep && movesGroup && platform !== "macos" }
}

/**
 * Per move: Ctrl drops snapping ("Hold Ctrl while you drag to place
 * freely"), except the Ctrl a deep press latched, until it is let go. Pure:
 * the caller keeps the returned `deepCtrl` for the next move.
 */
export function snapOffKey(e: Pick<DragKeys, "ctrlKey">, deepCtrl: boolean): { off: boolean; deepCtrl: boolean } {
    const latched = deepCtrl && e.ctrlKey
    return { off: e.ctrlKey && !latched, deepCtrl: latched }
}

/** Shift: the move keeps to the axis the pointer has gone further along
 *  (Figma). Per move, so Shift can come and go mid-drag. */
export function axisLock(dx: number, dy: number, shift: boolean | undefined): "x" | "y" | null {
    return shift ? (Math.abs(dx) >= Math.abs(dy) ? "x" : "y") : null
}

/** One drag's snapping; the session starts at the first snapped move. */
export function moveSnapper(api: FrameSnapApi | null, leadId: string, showBox = false): MoveSnapper {
    let s: MoveSnapSession | null | undefined
    return {
        snap(dx, dy, ctrl) {
            if (s === undefined) s = api?.beginMoveFor(leadId, showBox) ?? null
            return s ? s.snap(dx, dy, ctrl) : { dx, dy }
        },
        end() {
            s?.end()
            s = undefined
        },
    }
}

/** A drag that moves a group snaps the group's members as one box (#993). */
export function groupMoveSnapper(api: FrameSnapApi | null, ids: readonly string[]): MoveSnapper {
    let s: MoveSnapSession | null | undefined
    return {
        snap(dx, dy, ctrl) {
            if (s === undefined) s = api?.beginMove(ids, true) ?? null
            return s ? s.snap(dx, dy, ctrl) : { dx, dy }
        },
        end() {
            s?.end()
            s = undefined
        },
    }
}

/** The members a press on a member drags with its group, or null when it
 *  moves alone (`deep`: the primary modifier was down). */
export type GroupDragMembers = (id: string, deep?: boolean) => readonly string[] | null

/** World units a body drag waits before it moves. */
export const BODY_DRAG_THRESHOLD = 4

/** One body drag's snapping and keys, from its press. */
export interface DragSnap {
    /** The press picked the member itself. */
    deep: boolean
    /** A move's delta, snapped unless this move's Ctrl drops snapping;
     *  Shift keeps it to one axis (axisLock). Alt on the first move copies
     *  (FrameSnapApi.beginCopyFor). */
    snap(dx: number, dy: number, e: Pick<DragKeys, "ctrlKey"> & { shiftKey?: boolean; altKey?: boolean }): { dx: number; dy: number }
    /** After the drag's last edit. */
    end(): void
}

/**
 * The press decides it all: deep or not (dragKeysAtPress), whether a group
 * moves (then its box snaps), and whether a Windows Ctrl is deep's. Each
 * move then asks snapOffKey.
 */
export function dragSnap(api: FrameSnapApi | null, leadId: string, e: DragKeys, groupMembers: GroupDragMembers | undefined, showBox = false): DragSnap {
    const platform = typeof magerie !== "undefined" ? magerie.platform : "unknown"
    const members = groupMembers?.(leadId, false) ?? null
    const keys = dragKeysAtPress(e, platform, members !== null)
    const snapper = !keys.deep && members ? groupMoveSnapper(api, members) : moveSnapper(api, leadId, showBox)
    let deepCtrl = keys.deepCtrl
    let copy: { end(): void } | null | undefined
    return {
        deep: keys.deep,
        snap(dx, dy, ev) {
            if (copy === undefined) copy = ev.altKey ? api?.beginCopyFor(leadId, keys.deep) ?? null : null
            const k = snapOffKey(ev, deepCtrl)
            deepCtrl = k.deepCtrl
            const lock = axisLock(dx, dy, ev.shiftKey)
            const s = snapper.snap(lock === "y" ? 0 : dx, lock === "x" ? 0 : dy, k.off)
            return { dx: lock === "y" ? 0 : s.dx, dy: lock === "x" ? 0 : s.dy }
        },
        end: () => {
            snapper.end()
            copy?.end()
        },
    }
}
