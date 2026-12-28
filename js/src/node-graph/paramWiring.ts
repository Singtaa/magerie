// Classifies a node's alignWithParam input ports by driver, and routes a
// curve-driven param's control writes to the Curve node at the playhead (THE
// RULE across the wire).

import type { GraphNode, Connection as ConnectionData } from "./types"
import { isSamePortId } from "../graph-model"
import type { PlaybackStore } from "../pipeline"
import { setEnvelopePointAt } from "../pipeline-core"
import { nodeRegistry, SEED_INPUT_PORT_ID } from "../nodes"
import type { ChangePhase } from "../utils"

// Cached per type: this runs in the per-node render path, and definitions are
// static per session.
const genStatusByType = new Map<string, boolean>()
/** @internal exported for tests: every generation node type gets the
 *  slot-level genStatus merge without a hand-kept type list. */
export function hasGenStatusButton(nodeType: string): boolean {
    let has = genStatusByType.get(nodeType)
    if (has === undefined) {
        const params = nodeRegistry.get(nodeType)?.parameters as
            | Record<string, { type?: string; statusParam?: string }>
            | undefined
        has = !!params && Object.values(params).some(p => p?.type === "button" && p.statusParam === "genStatus")
        genStatusByType.set(nodeType, has)
    }
    return has
}

/** The crop preview shows the INPUT image, so the window overlays what it
 *  crops. Matches prefixed and short port ids. */
export function resolveCropSourceNodeId(
    node: GraphNode,
    connections: ConnectionData[],
): string | undefined {
    const rectRoles = nodeRegistry.get(node.type)?.capabilities?.cropRect
    if (!rectRoles) return undefined
    const imagePort = nodeRegistry.get(node.type)?.ports.inputs.find(p => p.type === "image")
    if (!imagePort) return undefined
    const conn = connections.find(c => c.toNodeId === node.id
        && (c.toPortId === imagePort.id || c.toPortId === `${node.id}-${imagePort.id}`))
    return conn?.fromNodeId
}

// Shared empties keep <Node>'s memo intact.
export const EMPTY_PARAM_KEYS: ReadonlySet<string> = new Set()
const EMPTY_CURVE_DRIVEN: ReadonlyMap<string, string> = new Map()

export interface AlignedParamWiring {
    /** Wired from a NON-curve source: controls render read-only. */
    connectedParamKeys: ReadonlySet<string>
    /** Driven by a Curve node (value = its id): controls stay LIVE and
     *  write at the playhead. */
    curveDrivenParams: ReadonlyMap<string, string>
    curveDrivenParamKeys: ReadonlySet<string>
}

export function sameKeysOr(prev: ReadonlySet<string> | undefined, next: ReadonlySet<string>): ReadonlySet<string> {
    if (!prev || prev === next || prev.size !== next.size) return next
    for (const k of next) if (!prev.has(k)) return next
    return prev
}

function sameEntriesOr(prev: ReadonlyMap<string, string> | undefined, next: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
    if (!prev || prev === next || prev.size !== next.size) return next
    for (const [k, v] of next) if (prev.get(k) !== v) return next
    return prev
}

export const EMPTY_PARAM_WIRING: AlignedParamWiring = Object.freeze({
    connectedParamKeys: EMPTY_PARAM_KEYS,
    curveDrivenParams: EMPTY_CURVE_DRIVEN,
    curveDrivenParamKeys: EMPTY_PARAM_KEYS,
})

/** While the wiring holds, `prev` itself comes back, so a memoized slot or
 *  <Node> doesn't re-render on every graph change. */
export function alignedParamWiring(
    node: GraphNode,
    connections: ConnectionData[],
    nodeMap: Map<string, GraphNode>,
    prev?: AlignedParamWiring | null,
): AlignedParamWiring {
    let set: Set<string> | null = null
    let curveMap: Map<string, string> | null = null
    for (const port of node.inputs) {
        if (!port.alignWithParam && !port.alignWithParams?.length) continue
        // The graph Seed adds to the row: the Seed control stays live.
        if (port.id === SEED_INPUT_PORT_ID) continue
        const conn = connections.find(c => c.toNodeId === node.id && isSamePortId(node.id, c.toPortId, port.id))
        if (!conn) continue
        if (port.alignWithParams?.length) {
            // Multi-component mapping: always read-only (a scalar curve can't
            // split across components).
            for (const key of port.alignWithParams) (set ??= new Set()).add(key)
        } else if (nodeMap.get(conn.fromNodeId)?.type === "curve") {
            (curveMap ??= new Map()).set(port.alignWithParam!, conn.fromNodeId)
        } else {
            (set ??= new Set()).add(port.alignWithParam!)
        }
    }
    if (!set && !curveMap) return EMPTY_PARAM_WIRING
    const connectedParamKeys = sameKeysOr(prev?.connectedParamKeys, set ?? EMPTY_PARAM_KEYS)
    const curveDrivenParams = sameEntriesOr(prev?.curveDrivenParams, curveMap ?? EMPTY_CURVE_DRIVEN)
    const curveDrivenParamKeys = sameKeysOr(prev?.curveDrivenParamKeys, curveMap ? new Set(curveMap.keys()) : EMPTY_PARAM_KEYS)
    if (prev && connectedParamKeys === prev.connectedParamKeys && curveDrivenParams === prev.curveDrivenParams
        && curveDrivenParamKeys === prev.curveDrivenParamKeys) return prev
    return { connectedParamKeys, curveDrivenParams, curveDrivenParamKeys }
}

/** A curve-driven `paramId`'s numeric write becomes a playhead point write
 *  on the Curve node. True when handled; interim drags stage and the merge
 *  collapses the gesture to ONE entry on the curve. */
export function routeParamWriteToCurve(
    curveDrivenParams: ReadonlyMap<string, string>,
    nodeMap: Map<string, GraphNode>,
    playbackStore: PlaybackStore | undefined,
    onParamChange: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean) => void,
    paramId: string,
    value: unknown,
    phase?: ChangePhase,
): boolean {
    const curveId = curveDrivenParams.get(paramId)
    if (curveId === undefined || typeof value !== "number") return false
    const curveNode = nodeMap.get(curveId)
    if (!curveNode) return false
    const pts = (curveNode.params as { points?: Array<{ t: number; v: number }> } | undefined)?.points ?? []
    const t = playbackStore?.getSnapshot().currentTime ?? 0
    onParamChange(curveId, "points", setEnvelopePointAt(pts, t, value), phase)
    return true
}
