// usePainting's handleWorldDab runs in C++ (src/core/stroke/DabRouter.h) when
// the module-level switch below is on and the host has the router. The JS
// side keeps the router's inputs current and serves its hooks: the stamp
// plan on a node's first hit, and the full stamp paths (session ensure,
// stroke begin, its side effects) until a node's session is active. Held to
// the dab-stream oracle's goldens byte for byte (engine 'native-router').

import { useMemo, useRef } from "react"
import type { DabRouterHandle, DabRouterHooks, DabRouterNode } from "../../magerie-stroke-router"
import type { BrushSettings, Dab } from "../../brush"
import { NATIVE_STROKE_ENGINE_DEFAULT } from "../../brush"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT, HEADER_HEIGHT, BRUSH_PREVIEW_HEIGHT } from "../types"
import { NODE_PREVIEW_PADDING_H, NODE_PREVIEW_PADDING_TOP } from "../nodePreviewLayout"
import { buildStrokeWalkList, type ImageStampPlan } from "./dabRouting"
import type { ActiveStrokes } from "./activeStrokes"
import { registerSuiteGlobal } from "../../utils"

let nativeDabRouterOn = NATIVE_STROKE_ENGINE_DEFAULT

/** From the next stroke on: a stroke keeps the router it began with.
 *  Default in brush/strokeEngineDefault.ts. */
export function setNativeDabRouter(on: boolean): void {
    nativeDabRouterOn = on
}

registerSuiteGlobal("native dab router", {
    capture: () => nativeDabRouterOn,
    restore: startup => { nativeDabRouterOn = startup },
})

/** The switch, and a host that has the router. */
export function nativeDabRouterEnabled(): boolean {
    return nativeDabRouterOn && typeof magerie !== "undefined" && typeof magerie.stroke?.createDabRouter === "function"
}

/** A walk list (buildStrokeWalkList) as the router reads it: the node
 *  geometry handleWorldDab resolves per dab (dabOverlapsNode, the brush
 *  preview pad), resolved once per push. */
export function routerWalk(walk: readonly GraphNode[]): DabRouterNode[] {
    return walk.map(n => {
        const brush = n.type === "brush"
        const isMinimal = !!n.minimal
        return {
            id: n.id,
            brush,
            x: n.x,
            y: n.y,
            w: n.width ?? NODE_WIDTH,
            h: n.height ?? NODE_HEIGHT,
            rotation: n.rotation ?? 0,
            previewPad: brush && !isMinimal ? NODE_PREVIEW_PADDING_H : 0,
            headerOffset: brush && !isMinimal ? HEADER_HEIGHT + NODE_PREVIEW_PADDING_TOP : 0,
        }
    })
}

/** What useNativeDabRouter reads from usePainting: its per-stroke refs and
 *  the JS paths the router's hooks run. */
export interface NativeDabRouterDeps {
    latestNodesRef: React.MutableRefObject<GraphNode[]>
    strokePaintableImageNodeIdsRef: React.MutableRefObject<Set<string>>
    recordingBrushNodeRef: React.MutableRefObject<{ nodeId: string } | null>
    brushSettingsRef: React.MutableRefObject<BrushSettings | null>
    strokeStampPlansRef: React.MutableRefObject<Map<string, ImageStampPlan>>
    /** The board's in-flight strokes; attached to the router, which mirrors them. */
    activeStrokes: ActiveStrokes
    /** The node's stamp plan, built on its first overlapped dab. */
    stampPlanFor: (node: GraphNode, dab: Dab, settings: BrushSettings) => ImageStampPlan
    /** A dab inside a recording brush node's preview pad. */
    stampBrushPreview: (node: GraphNode, previewW: number, localX: number, localY: number, dab: Dab, settings: BrushSettings) => void
    stampDabOnImage: (rawNodeId: string, jsLayerKey: string, texW: number, texH: number, texX: number, texY: number,
        texSize: number, dab: Dab, settings: BrushSettings, lassoMaskId: string, plan?: NonNullable<ImageStampPlan>) => void
}

export interface NativeDabRouter {
    /** At stroke begin: latch the router the stroke routes through (the
     *  native one when the switch is on and the host has it). */
    beginStroke(): void
    /** Whether the in-flight stroke routes natively. */
    routes(): boolean
    routeDab(dab: Dab): void
    /** Push the router's inputs if one changed (routeDab does it per dab).
     *  A native caller that routes its own dabs calls it on entry. */
    syncContext(): void
    /** The router the in-flight stroke routes through, null when it routes
     *  in JS. A native coordinator built with it routes its own dabs (no JS
     *  per dab) and calls syncContext on entry. */
    handle(): DabRouterHandle | null
    /** The router's half of a stroke reset (plans, solo node). */
    resetStroke(): void
    /** [dabs the router stamped itself, dabs sent through the hooks]; null
     *  before a stroke made the router. */
    stats(): [number, number] | null
}

interface RouterSync {
    nodes: readonly GraphNode[] | null
    paintable: ReadonlySet<string> | null
    recordingId: string | null
    recording: boolean
    hasSettings: boolean
    pixelSized: boolean
    walk: GraphNode[]
    routerNodes: DabRouterNode[]
}

/** The native dab router of one usePainting: made by the first stroke that
 *  routes natively, then kept. Its hooks read `deps` as of the latest
 *  render. */
export function useNativeDabRouter(deps: NativeDabRouterDeps): NativeDabRouter {
    const depsRef = useRef(deps)
    depsRef.current = deps
    return useMemo<NativeDabRouter>(() => {
        let router: DabRouterHandle | null = null
        let routing = false
        const sync: RouterSync = {
            nodes: null, paintable: null, recordingId: null, recording: false, hasSettings: false, pixelSized: false, walk: [],
            routerNodes: [],
        }

        const hooks: DabRouterHooks = {
            plan: (walkIndex, dab) => {
                const settings = depsRef.current.brushSettingsRef.current
                if (!settings) throw new Error("dab router: a plan asked for with no brush settings")
                const plan = depsRef.current.stampPlanFor(sync.walk[walkIndex], dab, settings)
                return plan ? [plan.tx.scale, plan.tx.offsetX, plan.tx.offsetY] : null
            },
            stampImage: (nodeId, dab, texX, texY, texSize) => {
                const d = depsRef.current
                const plan = d.strokeStampPlansRef.current.get(nodeId)
                if (!plan) throw new Error(`dab router: no stamp plan for ${nodeId}`)
                d.stampDabOnImage(
                    nodeId, plan.activeLayerKey,
                    plan.canvasW, plan.canvasH,
                    texX, texY, texSize,
                    dab, plan.effSettings, plan.lassoMaskId, plan,
                )
                const fast = plan.fast
                return fast && d.activeStrokes.has(fast.trackingKey) ? [fast.session.canvasId, fast.trackingKey] : null
            },
            stampBrush: (walkIndex, dab, localX, localY) => {
                const d = depsRef.current
                const settings = d.brushSettingsRef.current
                if (!settings) throw new Error("dab router: a brush stamp asked for with no brush settings")
                const node = sync.walk[walkIndex]
                const r = sync.routerNodes[walkIndex]
                // previewW exactly as handleWorldDab computes it.
                d.stampBrushPreview(node, r.w - r.previewPad * 2, localX, localY, dab, settings)
                const stroke = d.activeStrokes.get(node.id)
                return stroke ? [stroke.session.canvasId, node.id] : null
            },
        }

        // Push the router's inputs when one changed identity: the walk (on
        // strokeWalkCacheRef's keys), the settings and recording flags.
        const pushContext = (r: DabRouterHandle) => {
            const d = depsRef.current
            const nodes = d.latestNodesRef.current
            const paintable = d.strokePaintableImageNodeIdsRef.current
            const recording = d.recordingBrushNodeRef.current !== null
            const recordingId = d.recordingBrushNodeRef.current?.nodeId ?? null
            const hasSettings = !!d.brushSettingsRef.current
            const pixelSized = !!d.brushSettingsRef.current?.pixelShape
            const walkChanged = sync.nodes !== nodes || sync.paintable !== paintable || sync.recordingId !== recordingId
            if (!walkChanged && sync.recording === recording && sync.hasSettings === hasSettings
                && sync.pixelSized === pixelSized) return
            if (walkChanged) {
                sync.walk = buildStrokeWalkList(nodes, paintable, recordingId)
                sync.routerNodes = routerWalk(sync.walk)
                sync.nodes = nodes
                sync.paintable = paintable
                sync.recordingId = recordingId
            }
            sync.recording = recording
            sync.hasSettings = hasSettings
            sync.pixelSized = pixelSized
            r.setContext(sync.routerNodes, hasSettings, recording, BRUSH_PREVIEW_HEIGHT, pixelSized)
        }

        return {
            beginStroke: () => {
                routing = false
                if (!nativeDabRouterEnabled()) return
                if (!router) {
                    router = magerie.stroke?.createDabRouter(hooks) ?? null
                    if (!router) return
                    depsRef.current.activeStrokes.attach(router)
                }
                routing = true
            },
            routes: () => routing,
            routeDab: (dab: Dab) => {
                if (!router) return
                pushContext(router)
                // `rotation ?? 0`: NativeStrokeSession.dab's default.
                const wet = dab.wet
                router.dab(dab.x, dab.y, dab.pressure, dab.size, dab.dabOpacity, dab.rotation ?? 0, dab.flow ?? 1,
                    dab.velocity ?? 0, dab.tiltX ?? 0, dab.tiltY ?? 0, dab.final !== false,
                    wet?.pull, wet?.deposit, wet?.blurRadius, dab.roundness ?? 1)
            },
            syncContext: () => { if (router) pushContext(router) },
            handle: () => routing ? router : null,
            resetStroke: () => { router?.resetStroke() },
            stats: () => router?.stats() ?? null,
        }
    }, [])
}
