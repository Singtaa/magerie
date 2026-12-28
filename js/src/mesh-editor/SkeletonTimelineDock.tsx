// The Skeleton editor's timeline (docs/design/3d-animation.md section
// 2: drag a limb in the Animate view, keys on the timeline): the shared
// Timeline along Animate's bottom edge over skeletonTimeline's model of the
// open keyed clip. New Clip keys the pose at frame 0; from then on a drag
// or slider in the view keys the control at the playhead (the view's
// editClip), one step each. A scrub or playback moves the view's frame: the
// body, the board and the Scene show the clip there. A key move, scale or
// key mark is one step too; Delete takes the selected keys (the editor's
// key, through `keys`). A right-click on a key mark gives it (a picked one:
// the selection) Linear, Smooth or Hold, one step (ease by right-click).
// The clip's name opens its menu: the clips, New Clip, Rename Clip (in
// place), Length, Frame Rate, Delete Clip, one step each.
//
// A clip it does not key (an imported one, picked from that menu) opens over
// its edit (clipEditTimeline): a Time row of retime pins and a row a layer,
// the clip's own keys untouched. Add Layer in the
// clip menu; a layer's row holds its weight and mute, and a press on its
// name picks it: a drag in the view keys the picked layer at the playhead.
// With no layer yet, the first drag makes "Layer 1" and keys it, one step.

import React, { useEffect, useMemo, useRef, useState } from "react"
import { Button, GlassPill, Icon, NodeListRowLabel, Pressable, PropertyPercent, Text, View, useContextMenu } from "../components"
import type { MenuItemOrSeparator } from "../components"
import { useSharedValue } from "../animation"
import type { MeshControlGroup, MeshControlInfo, MeshJointInfo, MeshKeyEase, MeshOp, MeshViewElement } from "../magerie"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { Timeline } from "../timeline"
import type { TimelineAction } from "../timeline"
import { KEY_EASES, deleteKeysOp, easeKeysOp, keyRowOp, keysEase, moveKeysOp, selectKeys, skeletonTimelineModel } from "./skeletonTimeline"
import * as clipEdit from "./clipEditTimeline"
import type { EditableClip } from "./clipEditTimeline"

export const SKELETON_TIMELINE_HEIGHT = 240
// Length's choices in seconds, and Frame Rate's (the video timeline's).
const LENGTHS = [1, 2, 3, 4, 5, 10]
// A key's menu (a right-click on its mark): the ease it moves on to the next.
const EASE_WORD: Record<MeshKeyEase, string> = { linear: "Linear", smooth: "Smooth", hold: "Hold" }
const FRAME_RATES = [24, 25, 30, 50, 60]

/** The clip name's width: the text, at least room to type a few letters, at most 160. */
function nameWidth(name: string, fontSize: number): number {
    const w = magerie.measureText(name, { fontSize })?.width ?? 160
    return Math.min(160, Math.max(48, Math.ceil(w) + 10))
}

/** What the editor asks of the dock: its Delete key takes the selected keys. */
export interface SkeletonTimelineKeys {
    /** True when keys were selected (and are now deleted, one step). */
    deleteSelected: () => boolean
}

export interface SkeletonTimelineDockProps {
    skeletonId: string
    view: React.RefObject<MeshViewElement | null>
    controls: readonly MeshControlInfo[]
    joints: readonly MeshJointInfo[]
    /** The control groups Animate hides: their limbs' rows are left out too. */
    hidden: readonly MeshControlGroup[]
    /** Bumped on every step on the skeleton: the keys are read again. */
    revision: number
    /** One op on the skeleton as one step; false when refused. */
    run: (op: MeshOp) => boolean
    /** The ops' controls spec (the template's), so the clip solves as the view does. */
    controlOp: <T extends MeshOp>(op: T) => T
    /** The open clip and the frame shown, for the card and the menu. */
    onClip?: (clip: string | null, frame: number) => void
    keys?: React.MutableRefObject<SkeletonTimelineKeys | null>
    style?: object
}

export function SkeletonTimelineDock({ skeletonId, view, controls, joints, hidden, revision, run, controlOp, onClip, keys, style }: SkeletonTimelineDockProps) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const clips = useMemo(() => magerie.mesh?.keyedClips(skeletonId) ?? [], [skeletonId, revision])
    const allClips = useMemo(() => magerie.mesh?.info(skeletonId)?.clips ?? [], [skeletonId, revision])
    const [clipName, setClipName] = useState<string | null>(null)
    // A clip it does not key, picked by name: its edit's rows in place of keys.
    const plain: EditableClip | null = clipName !== null && !clips.some(c => c.name === clipName) ? allClips.find(c => c.name === clipName) ?? null : null
    const clip = plain ? null : clips.find(c => c.name === clipName) ?? clips[0] ?? null
    const [pickedName, setPickedName] = useState<string | null>(null)
    const layers = plain?.edit?.layers ?? []
    // The picked layer: the one pressed, else the top one.
    const picked = layers.find(l => l.name === pickedName)?.name ?? layers[layers.length - 1]?.name ?? null
    const openName = plain?.name ?? clip?.name ?? null
    const playhead = useSharedValue(0)
    const [frame, setFrame] = useState(0)
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
    const [playing, setPlaying] = useState(false)
    const [loop, setLoop] = useState(true)
    // Rename Clip's ask: each new number opens the name's edit in place.
    const [renameAsk, setRenameAsk] = useState(0)
    const menuAt = useRef({ x: 0, y: 0 })
    const { openContextMenu } = useContextMenu()
    const jointSides = useMemo(() => new Map(joints.map(j => [j.id, j.side] as const)), [joints])
    const model = useMemo(() => clip ? skeletonTimelineModel(clip, controls, jointSides, hidden, open, selected, frame) : null, [clip, controls, jointSides, hidden, open, selected, frame])
    const layerControls = (layer: (typeof layers)[number]) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
            {/* The field fills its wrapper (flex 1): the wrapper is the row's height. */}
            <View style={{ width: 56, height: sizing.controlHeight }}>
                <PropertyPercent testID={`skeleton-timeline-weight-${layer.name}`} value={layer.weight}
                    onChange={(weight, phase) => { if (phase === "commit" && plain) run({ op: "clipLayer", clip: plain.name, layer: layer.name, weight }) }} />
            </View>
            <Pressable testID={`skeleton-timeline-mute-${layer.name}`} style={{ hitSlop: spacing.xs }}
                onPress={() => { if (plain) run({ op: "clipLayer", clip: plain.name, layer: layer.name, muted: !layer.muted }) }}>
                <Icon name={layer.muted ? "ui-eye-closed" : "ui-eye"} size={sizing.iconSizeSm} color={layer.muted ? colors.textSecondary : colors.text} />
            </Pressable>
        </View>
    )
    const editModel = useMemo(() => plain ? clipEdit.clipEditTimelineModel(plain, open, selected, picked, frame, layerControls) : null,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [plain, open, selected, picked, frame, run, colors, sizing, spacing])
    const shown = model ?? editModel

    // The view keys and shows the open clip at the frame (a clip it does not
    // key: the picked layer keyed, or with none the layer its first drag
    // makes); none when the dock goes.
    const viewLayer = plain ? picked ?? clipEdit.newLayerName(plain) : null
    // The layer a drag made opens its row, as Add Layer's does.
    const awaited = useRef<string | null>(null)
    useEffect(() => {
        const made = awaited.current
        if (made && plain?.edit?.layers.some(l => l.name === made)) setOpen(o => new Set(o).add(clipEdit.layerRowId(made)))
        awaited.current = plain && !picked ? clipEdit.newLayerName(plain) : null
    }, [plain, picked])
    useEffect(() => {
        view.current?.editClip(openName, frame, viewLayer)
        onClip?.(openName, frame)
    }, [view, openName, frame, viewLayer, onClip])
    useEffect(() => () => view.current?.editClip(null, 0), [view])

    const live = useRef({ model, editModel, frame, selected, loop })
    live.current = { model, editModel, frame, selected, loop }
    const goTo = (f: number) => {
        playhead.value = f
        setFrame(f)
    }
    const goToRef = useRef(goTo)
    goToRef.current = goTo
    const fps = shown?.fps ?? 0
    useEffect(() => {
        if (!playing || fps <= 0) return
        const id = setInterval(() => {
            const { model: keyed, editModel: edited, frame: f, loop: looping } = live.current
            const m = keyed ?? edited
            if (!m) return
            const next = f + 1 > m.length ? (looping ? 0 : m.length) : f + 1
            goToRef.current(next)
            if (!looping && f + 1 > m.length) setPlaying(false)
        }, 1000 / fps)
        return () => clearInterval(id)
    }, [playing, fps])

    const newClip = () => {
        const before = new Set(clips.map(c => c.name))
        if (!run(controlOp({ op: "newClip" }))) return
        const made = (magerie.mesh?.keyedClips(skeletonId) ?? []).find(c => !before.has(c.name))
        if (made) setClipName(made.name)
        setSelected(new Set())
        setPlaying(false)
        goTo(0)
    }
    const choose = (name: string) => {
        setClipName(name)
        setPickedName(null)
        setSelected(new Set())
        setPlaying(false)
        goTo(0)
    }
    if (keys) {
        keys.current = {
            deleteSelected: () => {
                const { model: m, editModel: em, selected: sel } = live.current
                if (em) {
                    const ops = clipEdit.deleteKeysOps(em, sel)
                    if (ops.length === 0) return false
                    for (const op of ops) run(op)
                    setSelected(new Set())
                    return true
                }
                const op = m ? deleteKeysOp(m, sel) : null
                if (!op) return false
                if (run(controlOp(op))) setSelected(new Set())
                return true
            },
        }
    }
    useEffect(() => () => { if (keys) keys.current = null }, [keys])
    const settings = (change: { name?: string; frames?: number; fps?: number }) => {
        if (!clip) return
        if (run({ op: "clipSettings", clip: clip.name, ...change })) {
            if (change.name) setClipName(change.name)
            setSelected(new Set())
            if (change.frames !== undefined || change.fps !== undefined) {
                const now = (magerie.mesh?.keyedClips(skeletonId) ?? []).find(c => c.name === (change.name ?? clip.name))
                if (now) goTo(Math.min(frame, now.frames - 1))
            }
        }
    }
    const rename = (name: string) => {
        if (clip && name !== clip.name) settings({ name })
    }
    const addLayer = () => {
        if (!plain) return
        const layer = clipEdit.newLayerName(plain)
        if (!run({ op: "clipLayer", clip: plain.name, layer, add: true })) return
        setPickedName(layer)
        setOpen(o => new Set(o).add(clipEdit.layerRowId(layer)))
    }
    const clipMenu = (): MenuItemOrSeparator[] => {
        const rows: MenuItemOrSeparator[] = []
        // Every clip: the keyed ones and the rest (an imported clip opens over its edit).
        if (allClips.length > 1 || (allClips.length === 1 && openName === null)) {
            for (const c of allClips) rows.push({ label: c.name, checked: c.name === openName, onSelect: () => choose(c.name) })
            rows.push({ separator: true })
        }
        if (!clip) {
            rows.push({ label: "New Clip", onSelect: newClip })
            if (plain) {
                rows.push({ label: "Add Layer", onSelect: addLayer })
                if (picked) {
                    const layer = picked
                    rows.push({ separator: true })
                    rows.push({ label: `Delete ${layer}`, onSelect: () => { if (run({ op: "clipLayer", clip: plain.name, layer, remove: true })) setPickedName(null) } })
                }
            }
            return rows
        }
        const seconds = (clip.frames - 1) / clip.fps
        rows.push({ label: "New Clip", onSelect: newClip })
        rows.push({ label: "Rename Clip", onSelect: () => setRenameAsk(n => n + 1) })
        rows.push({
            label: "Length",
            submenu: LENGTHS.map(n => ({ label: `${n} s`, checked: Math.abs(seconds - n) < 1e-6, onSelect: () => settings({ frames: Math.round(n * clip.fps) + 1 }) })),
        })
        rows.push({
            label: "Frame Rate",
            submenu: FRAME_RATES.map(f => ({ label: `${f}`, checked: Math.abs(clip.fps - f) < 1e-6, onSelect: () => settings({ fps: f }) })),
        })
        rows.push({ separator: true })
        rows.push({
            label: "Delete Clip",
            onSelect: () => {
                if (!run({ op: "clip", name: clip.name, remove: true })) return
                setClipName(null)
                setSelected(new Set())
                setPlaying(false)
                goTo(0)
            },
        })
        return rows
    }

    const onEditAction = (a: TimelineAction, m: clipEdit.ClipEditTimelineModel) => {
        const { frame: f, selected: sel } = live.current
        switch (a.type) {
            case "select": setSelected(selectKeys(m, sel, a.keys, a.mode)); return
            case "move":
            case "scale": {
                if (a.phase !== "commit") return
                const to = a.type === "move" ? (x: number) => x + a.by : (x: number) => a.about + (x - a.about) * a.factor
                const moved = clipEdit.moveKeysOps(m, a.keys, to)
                let ok = moved.ops.length > 0
                for (const op of moved.ops) ok = run(op) && ok
                if (ok) setSelected(moved.selected)
                return
            }
            case "key": {
                const op = clipEdit.keyRowOp(m, a.row, f)
                if (op) run(op)
                return
            }
            case "pick": {
                const layer = clipEdit.layerOfRow(a.row)
                if (layer) setPickedName(layer)
                return
            }
            default: onShared(a, m.length)
        }
    }
    /** The words both kinds of clip take the same way: the playhead and the rows' folds. */
    const onShared = (a: TimelineAction, length: number) => {
        const f = live.current.frame
        switch (a.type) {
            case "scrub": goTo(Math.round(a.frame)); return
            case "fold": setOpen(o => { const n = new Set(o); if (a.folded) n.delete(a.row); else n.add(a.row); return n }); return
            case "transport":
                if (a.do === "play") setPlaying(p => !p)
                else if (a.do === "start") goTo(0)
                else if (a.do === "back") goTo(Math.max(0, f - 1))
                else if (a.do === "forward") goTo(Math.min(length, f + 1))
                else if (a.do === "loop") setLoop(l => !l)
                return
            default: return
        }
    }
    const onAction = (a: TimelineAction) => {
        const { model: m, editModel: em, frame: f, selected: sel } = live.current
        if (em) return onEditAction(a, em)
        if (!m) return
        switch (a.type) {
            case "select": setSelected(selectKeys(m, sel, a.keys, a.mode)); return
            case "move":
            case "scale": {
                if (a.phase !== "commit") return
                const to = a.type === "move" ? (x: number) => x + a.by : (x: number) => a.about + (x - a.about) * a.factor
                const moved = moveKeysOp(m, a.keys, to)
                if (moved && run(controlOp(moved.op))) setSelected(moved.selected)
                return
            }
            case "key": {
                const op = keyRowOp(m, a.row, f)
                if (op) run(controlOp(op))
                return
            }
            case "menu": {
                const now = keysEase(m, a.keys)
                openContextMenu(KEY_EASES.map(ease => ({
                    label: EASE_WORD[ease], checked: ease === now,
                    onSelect: () => {
                        const op = easeKeysOp(live.current.model ?? m, a.keys, ease)
                        if (op) run(controlOp(op))
                    },
                })), { x: a.x, y: a.y })
                return
            }
            default: onShared(a, m.length)
        }
    }

    const clipControls = (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            {clip && (
                // As wide as the name (room to type in it), up against its arrow; a row so the
                // label's flex keeps its own height, centred on the timeline's header.
                <View style={{ width: nameWidth(clip.name, typography.fontSizeMd), height: sizing.controlHeight, flexDirection: "row", alignItems: "center" }}>
                    <NodeListRowLabel testID="skeleton-timeline-clip" editTestID="skeleton-timeline-clip-name" name={clip.name} fontSize={typography.fontSizeMd}
                        editTrigger={renameAsk || undefined} onRename={rename} />
                </View>
            )}
            {plain && (
                <Text testID="skeleton-timeline-clip" numberOfLines={1} style={{ width: nameWidth(plain.name, typography.fontSizeMd), fontSize: typography.fontSizeMd, color: colors.text }}>{plain.name}</Text>
            )}
            {allClips.length > 0 && (
                <Pressable testID="skeleton-timeline-clip-menu"
                    onPressIn={e => { menuAt.current = { x: e.x, y: e.y } }}
                    onPress={() => openContextMenu(clipMenu(), menuAt.current)}
                    style={({ hovered }) => ({ width: sizing.controlHeight, height: sizing.controlHeight, borderRadius: sizing.radiusSm, alignItems: "center" as const,
                        justifyContent: "center" as const, backgroundColor: hovered ? colors.surfaceHover : "transparent" })}>
                    <Icon name="ui-chevron-down" size={sizing.iconSizeSm} color={colors.textSecondary} />
                </Pressable>
            )}
            <Button testID="skeleton-timeline-new-clip" label="New Clip" variant="ghost" size="sm" height={sizing.controlHeight} onPress={newClip} />
        </View>
    )

    if (!shown) {
        return (
            <View style={[{ alignItems: "flex-start", pointerEvents: "box-none" }, style]}>
                <GlassPill testID="skeleton-timeline" borderRadius={sizing.radiusLg} boxShadow={overlay.omniShadow}
                           style={{ flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
                    <Text testID="skeleton-timeline-empty" style={{ fontSize: typography.fontSizeMd, color: colors.text }}>{allClips.length > 0 ? "Pick a clip, or New Clip keys this pose at frame 0." : "No clip yet. New Clip keys this pose at frame 0."}</Text>
                    {clipControls}
                </GlassPill>
            </View>
        )
    }
    return (
        <View style={[{ height: SKELETON_TIMELINE_HEIGHT }, style]}>
            <Timeline testID="skeleton-timeline" rows={shown.rows} keys={shown.keys} length={shown.length} fps={shown.fps}
                playhead={playhead} frame={frame} playing={playing} loop={loop ? [0, shown.length] : null}
                onAction={onAction} style={{ flex: 1 }} />
            <View style={{ position: "absolute", top: 0, right: spacing.sm, height: 36, justifyContent: "center", pointerEvents: "box-none" }}>
                {clipControls}
            </View>
        </View>
    )
}
