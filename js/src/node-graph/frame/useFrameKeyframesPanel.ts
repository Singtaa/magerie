// The Frame's Keyframes panel bundle: node-local view state (expanded rows,
// snap), dope-sheet rows, and every write through the Keyframes ops. The
// PLAYHEAD is written FINAL + TRANSIENT (it must reach the UI, never undo); a
// live scrub rides the board's scrub channel and only the release writes the
// param, so the raster runs once per scrub.

import { useCallback, useMemo, useRef, useState } from "react"
import { frameAnimationDuration, isKeyframesMode, keyframePlayhead, keyframesHaveKeys } from "../../pipeline-core"
import {
    deleteKeys, hasKeyAt, keyAllAt, KEY_CHANNELS, moveKeys, setKeyframePlayhead, setKeyframesSettings, setKeysEase, toggleKeyAt,
    DEFAULT_KEYFRAME_FPS, writeKeyAt, sampleChannelAt,
} from "./frameKeyframes"
import type { TrimValue } from "../../vector"
import type { KeyRef } from "./frameKeyframes"
import { buildFrameTree, flattenVisibleRows } from "./vectorFrameTree"
import type { FrameTreeNode } from "./vectorFrameTree"
import type { DopeRow, FrameKeyframesPanelProps } from "./VectorFrameKeyframesPanel"
import type { GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../../graph-model"
import type { KeyChannel, KeyEase, Keyframe, VectorFrameParams } from "../../node-types"
import type { ChangePhase } from "../../utils"
import { frameMemberLabels } from "./frameMemberLabels"
import { frameElementSelectionIds } from "./frameElementSelection"

export interface UseFrameKeyframesPanelOptions {
    node: GraphNode
    params: VectorFrameParams
    paramsRef: { current: VectorFrameParams }
    open: boolean
    width: number
    members: VectorPath[]
    groups: VectorGroup[]
    images: FrameImageElement[]
    texts: TextObject[]
    selectedMemberId: string | null | undefined
    /** The board's element selection (frameElementSelection): a group
     *  picked alone highlights its row. */
    selectedElementKey?: string
    bakeState: "unbaked" | "fresh" | "stale"
    isPreviewing: boolean
    getScale: () => number
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void
    onToggleStatePreview?: (nodeId: string) => void
    onScrubPlayhead?: (nodeId: string, t: number | null) => void
    onRenderVideo: () => void
    onExportLottie: () => void
    onSelectMember?: (id: string, kind: "path" | "image" | "text") => void
    /** The Contents row's group select. */
    onSelectGroup?: (groupId: string) => void
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set()

/** A group keys its own transform and opacity (#993); paint, trim and shape
 *  are a path's, visibility its eye's. */
const GROUP_CHANNELS: readonly KeyChannel[] = ["translate", "scale", "rotation", "opacity"]

/** Every id under `n`, `n` included: a nested group keys too. */
function subtreeIds(n: FrameTreeNode, out: string[]): void {
    out.push(n.id)
    if (n.kind === "group") for (const c of n.children) subtreeIds(c, out)
}

export function useFrameKeyframesPanel(o: UseFrameKeyframesPanelOptions): FrameKeyframesPanelProps | undefined {
    const { node, paramsRef, open, members, groups, images, texts } = o
    // A Duration drag's keyframes: the timeline shows them as it goes, and
    // the release's params replace them.
    const [liveKeyframes, setLiveKeyframes] = useState<VectorFrameParams["keyframes"] | null>(null)
    const params = useMemo(() => liveKeyframes ? { ...o.params, keyframes: liveKeyframes } : o.params, [o.params, liveKeyframes])
    const [expanded, setExpanded] = useState<Set<string>>(new Set())
    const [snap, setSnap] = useState(true)
    const oRef = useRef(o); oRef.current = o

    const write = useCallback((next: VectorFrameParams, phase: ChangePhase = "commit") => {
        const cur = oRef.current.paramsRef.current
        if (next === cur || next.keyframes === cur.keyframes) return
        oRef.current.onParamChange?.(oRef.current.node.id, "keyframes", next.keyframes, phase)
    }, [])
    const writeTransient = useCallback((next: VectorFrameParams) => {
        const cur = oRef.current.paramsRef.current
        if (next === cur || next.keyframes === cur.keyframes) return
        oRef.current.onParamChange?.(oRef.current.node.id, "keyframes", next.keyframes, "commit", true)
    }, [])

    const onSetPlayhead = useCallback((t: number, phase: ChangePhase) => {
        const { node: n, onScrubPlayhead } = oRef.current
        if (phase === "live") { onScrubPlayhead?.(n.id, t); return }
        onScrubPlayhead?.(n.id, null)
        writeTransient(setKeyframePlayhead(oRef.current.paramsRef.current, t))
    }, [writeTransient])
    const onToggleLoop = useCallback(() => {
        const cur = oRef.current.paramsRef.current
        write(setKeyframesSettings(cur, { loop: cur.keyframes?.loop === false }))
    }, [write])
    const onSetFps = useCallback((fps: number) => write(setKeyframesSettings(oRef.current.paramsRef.current, { fps })), [write])
    const onSetDuration = useCallback((d: number | undefined, phase: ChangePhase = "commit") => {
        const next = setKeyframesSettings(oRef.current.paramsRef.current, { duration: d })
        setLiveKeyframes(phase === "live" ? next.keyframes ?? null : null)
        write(next, phase)
    }, [write])
    const onToggleSnap = useCallback(() => setSnap(s => !s), [])
    const onToggleExpand = useCallback((id: string) => setExpanded(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n }), [])
    // Absolute channels key the member's BASE value when nothing is keyed.
    const baseValueFor = useCallback((id: string, ch: KeyChannel): unknown => {
        const path = oRef.current.members.find(m => m.id === id)
        if (!path) return undefined
        if (ch === "fill") return path.style.fill
        if (ch === "stroke") return path.style.stroke
        if (ch === "strokeWidth") return path.style.strokeWidth
        return undefined
    }, [])
    const onToggleKey = useCallback((id: string, ch: KeyChannel) => {
        const cur = oRef.current.paramsRef.current
        write(toggleKeyAt(cur, id, ch, keyframePlayhead(cur), baseValueFor(id, ch)))
    }, [write, baseValueFor])
    const onKeyAll = useCallback((id: string) => {
        const cur = oRef.current.paramsRef.current
        write(keyAllAt(cur, id, keyframePlayhead(cur)))
    }, [write])
    const onDeleteKeys = useCallback((keys: KeyRef[]) => write(deleteKeys(oRef.current.paramsRef.current, keys)), [write])
    // Re-planned from a gesture-start SNAPSHOT, never compounded.
    const moveStartRef = useRef<VectorFrameParams | null>(null)
    const onMoveKeys = useCallback((keys: KeyRef[], dt: number, phase: ChangePhase) => {
        if (!moveStartRef.current) moveStartRef.current = oRef.current.paramsRef.current
        const start = moveStartRef.current
        const next = moveKeys(start, keys, dt)
        if (next !== start) oRef.current.onParamChange?.(oRef.current.node.id, "keyframes", next.keyframes, phase)
        if (phase === "commit") moveStartRef.current = null
    }, [])
    const onSetEase = useCallback((keys: KeyRef[], ease: KeyEase | undefined) => write(setKeysEase(oRef.current.paramsRef.current, keys, ease)), [write])
    const trimStartRef = useRef<VectorFrameParams | null>(null)
    const onSetTrim = useCallback((id: string, value: TrimValue, phase: ChangePhase) => {
        if (!trimStartRef.current) trimStartRef.current = oRef.current.paramsRef.current
        const start = trimStartRef.current
        const next = writeKeyAt(start, id, "trim", keyframePlayhead(start), value, true)
        if (next !== start) oRef.current.onParamChange?.(oRef.current.node.id, "keyframes", next.keyframes, phase)
        if (phase === "commit") trimStartRef.current = null
    }, [])
    const onSelectMember = useCallback((id: string) => {
        const { members: ms, images: ims, groups: gs } = oRef.current
        if (gs.some(g => g.id === id)) { oRef.current.onSelectGroup?.(id); return }
        const kind = ms.some(p => p.id === id) ? "path" : ims.some(el => el.id === id) ? "image" : "text"
        oRef.current.onSelectMember?.(id, kind)
    }, [])
    const onTogglePreview = useCallback(() => oRef.current.onToggleStatePreview?.(oRef.current.node.id), [])

    const rows = useMemo((): DopeRow[] => {
        if (!open || !isKeyframesMode(params)) return []
        const tree = buildFrameTree(node.id, members, groups, images, texts)
        const flat = flattenVisibleRows(tree, EMPTY_COLLAPSED)
        const labels = frameMemberLabels(members, images, texts, 18)
        const t = keyframePlayhead(params)
        const tracks = params.keyframes?.tracks ?? {}
        return flat.map((r): DopeRow => {
            if (r.kind === "group") {
                const ids: string[] = []
                subtreeIds(r.node, ids)
                const times = new Set<number>()
                for (const id of ids) for (const ch of KEY_CHANNELS) for (const k of tracks[id]?.[ch] ?? []) times.add(k.t)
                const own = tracks[r.id]
                const channels = GROUP_CHANNELS.map(ch => ({ channel: ch, keys: (own?.[ch] ?? []) as readonly Keyframe<unknown>[], atPlayhead: hasKeyAt(params, r.id, ch, t) }))
                return { id: r.id, kind: "group", label: (r.node.kind === "group" && r.node.group.name) || "Group", depth: r.depth, expanded: expanded.has(r.id), channels, summaryTimes: [...times].sort((a, b) => a - b) }
            }
            const tr = tracks[r.id]
            // Trim and Shape morph are path-only, Arc an ellipse's.
            const path = members.find(m => m.id === r.id)
            const channels = KEY_CHANNELS.filter(ch => (path || (ch !== "trim" && ch !== "anchors")) && (ch !== "arc" || !!path?.arc))
                .map(ch => ({ channel: ch, keys: (tr?.[ch] ?? []) as readonly Keyframe<unknown>[], atPlayhead: hasKeyAt(params, r.id, ch, t) }))
            const times = new Set<number>()
            for (const c of channels) for (const k of c.keys) times.add(k.t)
            return { id: r.id, kind: "member", label: labels.get(r.id) ?? "Member", depth: r.depth, expanded: expanded.has(r.id), channels, summaryTimes: [...times].sort((a, b) => a - b) }
        })
    }, [open, params, node.id, members, groups, images, texts, expanded])

    // A member, else a group picked alone on the board or by its row.
    const picked = frameElementSelectionIds(o.selectedElementKey ?? "")
    const soleGroupId = picked.length === 1 && groups.some(g => g.id === picked[0]) ? picked[0] : null
    const selectedRowId = o.selectedMemberId ?? soleGroupId

    return useMemo((): FrameKeyframesPanelProps | undefined => {
        if (!open || !isKeyframesMode(params)) return undefined
        return {
            nodeId: node.id,
            width: o.width,
            playhead: keyframePlayhead(params),
            duration: frameAnimationDuration(params),
            explicitDuration: params.keyframes?.duration,
            fps: params.keyframes?.fps ?? DEFAULT_KEYFRAME_FPS,
            loop: params.keyframes?.loop !== false,
            snap,
            hasKeys: keyframesHaveKeys(params.keyframes),
            isPreviewing: o.isPreviewing,
            rows,
            selectedMemberId: selectedRowId,
            bakeState: o.bakeState,
            getScale: o.getScale,
            onTogglePreview, onSetPlayhead, onToggleLoop, onSetFps, onSetDuration, onToggleSnap, onToggleExpand,
            onSelectMember, onToggleKey, onKeyAll, onDeleteKeys, onMoveKeys, onSetEase,
            onRenderVideo: o.onRenderVideo,
            onExportLottie: o.onExportLottie,
            selectedTrim: o.selectedMemberId && members.some(m => m.id === o.selectedMemberId)
                ? sampleChannelAt(params, o.selectedMemberId, "trim", keyframePlayhead(params))
                : undefined,
            onSetTrim,
        }
    }, [open, params, node.id, o.width, snap, o.isPreviewing, rows, o.selectedMemberId, selectedRowId, o.bakeState, o.getScale, o.onRenderVideo, o.onExportLottie,
        onTogglePreview, onSetPlayhead, onToggleLoop, onSetFps, onSetDuration, onToggleSnap, onToggleExpand, onSelectMember, onToggleKey, onKeyAll, onDeleteKeys, onMoveKeys, onSetEase, onSetTrim, members])
}
