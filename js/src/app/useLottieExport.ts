// The Frame's Export Lottie: Keyframes tracks as they are, or a States
// animation SAMPLED through the shared evaluator (bake == export). Losses
// (text / image members, visibility reduced to in/out) are listed on the
// completed toast.
//
// An agent's press carries `args.path`, never stored, through the MCP file
// jail (.json only); the outcome lands in `lottieExportResult`, so an agent's
// await returns a refusal at once. No modal on that path, and a throw is
// reported.

import { useCallback } from "react"
import type { MutableRefObject } from "react"
import { computeFrameMembers, frameMemberLabels, outputPixelsPerUnit } from "../node-graph"
import { exportLottie, sampleAnimationToTracks, describeLottieExportLoss } from "../lottie"
import type { LottieExportGroup, LottieExportMember } from "../lottie"
import { frameAnimationDuration, frameAnimationMode, groupAnimationPivots, resolveFrameAnimation } from "../pipeline-core"
import { access } from "../mcp"
import type { Graph, GraphNode, NodeGraphAction } from "../node-graph"
import type { VectorFrameParams } from "../node-types"
import { boardNow } from "../determinism"

const DEFAULT_EXPORT_FPS = 30

export interface UseLottieExportOptions {
    graphRef: MutableRefObject<Graph>
    /** Persists an agent press's result (`lottieExportResult`). */
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
}

function buildFrameLottie(graph: Graph, node: GraphNode) {
    const params = (node.params ?? {}) as unknown as VectorFrameParams
    const paths = graph.annotations?.paths ?? []
    const groups = graph.annotations?.groups ?? []
    const images = graph.annotations?.images ?? []
    const texts = graph.annotations?.texts ?? []
    const raw = computeFrameMembers(node, paths, groups, images, texts)
    const pathLabels = frameMemberLabels(paths.filter(p => p.frameId === node.id), [], [])
    const parentOf = new Map([...paths, ...images, ...texts].filter(e => e.frameId === node.id).map(e => [e.id, e.parentId]))
    const members: LottieExportMember[] = raw.map((m, i) => ({
        id: m.id ?? `#${i}`,
        label: m.id && paths.some(p => p.id === m.id) ? pathLabels.get(m.id) : undefined,
        anchors: m.anchors,
        closed: m.closed,
        style: m.style,
        pivot: m.pivot,
        kind: m.image ? "image" : m.text ? "text" : "path",
        ...(m.opacity !== undefined ? { opacity: m.opacity } : {}),
        ...(m.rotation ? { rotation: m.rotation } : {}),
        ...(m.arc ? { arc: m.arc } : {}),
        ...(m.id && parentOf.get(m.id) ? { parentId: parentOf.get(m.id) } : {}),
    }))
    // Frame groups as real parents (#993): one with a rest transform or a
    // track that moves is a precomp (#995). A track with no stored pivot
    // turns where the board turns it.
    const frameGroups = groups.filter(g => g.frameId === node.id)
    const animPivots = groupAnimationPivots(frameGroups, raw.map((m, i) => ({ parentId: members[i].parentId, bounds: m.bounds ?? m.image?.rect })))
    const exportGroups: LottieExportGroup[] = frameGroups.map(g => ({
        id: g.id, parentId: g.parentId, name: g.name, transform: g.transform, pivot: animPivots.get(g.id),
    }))
    const mode = frameAnimationMode(params)
    const fps = mode === "keyframes" ? (params.keyframes?.fps ?? DEFAULT_EXPORT_FPS) : DEFAULT_EXPORT_FPS
    const duration = frameAnimationDuration(params)
    let tracks = mode === "keyframes" ? (params.keyframes?.tracks ?? {}) : {}
    if (mode === "states" && duration > 0) {
        // Groups are sampled too: their tracks become their precomps' keys.
        const groupIds = frameGroups.map(g => g.id)
        const elementIds = [...members.map(m => m.id), ...groupIds]
        const pivots = new Map<string, { x: number; y: number }>(animPivots)
        for (const m of members) if (m.pivot) pivots.set(m.id, m.pivot)
        tracks = sampleAnimationToTracks(
            t => resolveFrameAnimation(params, { playing: true, time: t, elementIds, pivots, groupIds: new Set(groupIds) }),
            elementIds, fps, duration,
        )
    }
    const name = (node.label || "Frame").replace(/[\\/:]/g, "-")
    const result = exportLottie({
        name, width: params.width, height: params.height, pixelsPerUnit: outputPixelsPerUnit(params),
        fps, duration, members, tracks, groups: exportGroups,
    })
    const note = result.lossy ? describeLottieExportLoss(result.stats) : undefined
    return { name, result, note }
}

function toastExported(name: string, note: string | undefined) {
    if (!magerie.progress) return
    const pid = magerie.progress.start(`Exported ${name}.json${note ? `: ${note}` : ""}`, 1)
    magerie.progress.done(pid)
}

export function useLottieExport({ graphRef, dispatchGraphActionRef }: UseLottieExportOptions) {
    const handleLottieExportFromNode = useCallback((nodeId: string, args?: Record<string, unknown>) => {
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node || node.type !== "vectorFrame") return

        if (args !== undefined) {
            const report = (outcome: { path?: string; error?: string; note?: string }) =>
                dispatchGraphActionRef.current?.({
                    type: "paramChange", nodeId, paramKey: "lottieExportResult",
                    value: { ...outcome, at: boardNow() },
                    interim: false, transient: true, dirties: true,
                })
            try {
                const path = typeof args.path === "string" ? args.path : ""
                if (!path) { report({ error: "Pass args.path: an absolute path ending in .json." }); return }
                const check = access(path, "write", { extensions: ["json"] })
                if (!check.ok) { report({ error: check.error ?? "That path is not allowed." }); return }
                const { name, result, note } = buildFrameLottie(graph, node)
                if (result.anim.layers.length === 0) { report({ error: "The Frame has no vector members." }); return }
                const w = magerie.fs.writeFile(path, JSON.stringify(result.anim))
                if (!w.ok) { report({ error: w.error.message }); return }
                report(note ? { path, note } : { path })
                toastExported(name, note)
            } catch (e) {
                report({ error: e instanceof Error ? e.message : String(e) })
            }
            return
        }

        const { name, result, note } = buildFrameLottie(graph, node)
        if (result.anim.layers.length === 0) {
            magerie.dialog.showAlert({ title: "Nothing to Export", message: "The Frame has no vector members.", buttons: ["OK"] }, () => {})
            return
        }
        magerie.dialog.showSaveDialog({
            title: "Export Lottie",
            defaultName: `${name}.json`,
            filters: [{ name: "Lottie Animation", extensions: ["json"] }],
        }, (path: string) => {
            if (!path) return
            const w = magerie.fs.writeFile(path, JSON.stringify(result.anim))
            if (!w.ok) {
                magerie.dialog.showAlert({ title: "Export Failed", message: w.error.message, buttons: ["OK"] }, () => {})
                return
            }
            toastExported(name, note)
        })
    }, [graphRef, dispatchGraphActionRef])

    return { handleLottieExportFromNode }
}
