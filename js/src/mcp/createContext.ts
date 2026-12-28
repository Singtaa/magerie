import type { MeshEditResult, MeshSnapshot, MeshNumbers, MCPContext, WindowInfo, GraphSnapshot, NodeSnapshot, PortSnapshot, ConnectionSnapshot, OutputSnapshot, PipelineSnapshot, NodeCatalogEntry, UndoSnapshot, PaintRequest, PaintResult, ViewportSnapshot, ButtonWaitResult, StoredActionRow, GraphMutationAction, TransportSnapshot, TransportToolAction, MCPAppRefs } from "./types"
import { waitUntilIdle, pipelineBusy, longJobsBusy } from "./waitIdle"
import type { Graph, GraphNode, Connection } from "../graph-model"
import { NODE_WIDTH, NODE_HEIGHT, getRootGraphHandle, isSamePortId, toLocalPortId } from "../graph-model"
import type { NodeGraphAction, ButtonPressOutcome } from "../node-graph"
import {
    resolveStoredInterior,
    commitStoredInterior,
    embedAndProbeImage,
    createImportedImageNode,
    createGraphNode,
    MESH_IMPORT_MAX_BYTES,
    glbPictureNodes,
    flushStrokeEndUpdates,
} from "../node-graph"
import { generateConnectionId, packageFromNodes, importPackage, base64Encode } from "../document"
import type { MeshOp } from "../magerie"
import type { NodeOutput } from "../pipeline"
import { meshPictures, slotTextureIds } from "../pipeline-core"
import { atFullSize, bringUpToDate as bringNodeUpToDate, retryReason, WORKING_SCALES, WORKING_SCALE_LABELS } from "../pipeline"

import { frameMembersOf } from "./frameMembers"
import { runLayerAction } from "./layerAction"
// Re-exported: tests import it from here.
export { frameMembersOf }
import { getNodeRegistry, getJavaScriptRuntimeError, findAgentButton, nodePortId } from "../nodes"
import type { PipelineState, Renderable, Renderer2DMetadata, VideoTransportHandle } from "../pipeline"
import type { VideoCompositionDesc, VideoClip } from "../video"
import type { ImageArrayDesc } from "../image-array"
import { clipSourceTimeAt } from "../video"
import { access } from "./pathPolicy"
import { checkBodyOp, checkPoses, conformForAgent, embeddedTemplate, listSkeletonTemplates, meshForNode, meshInputWaiting, readCheckBodyProfile, templateForBody, writeMeshGlb } from "../mesh"
import type { ConformAnswer } from "../mesh"
import { resolveConformRequest } from "./conformRequest"
import { checkRetargetSource, retargetMesh } from "./retargetTool"
import { sceneContext } from "./sceneTool"
import { sheetContext } from "./sheetTool"
import { personAnswers } from "./personAnswers"
import { validateActionShape } from "./actionShape"
import { applyActionsToInterior, isCodeSourceNode, planGraphVerb, planRow } from "./graphVerbs"
import { placeUnpositionedNode } from "./automaticPlacement"
import { boardImports } from "./boardImports"
import { fromBridgeResult, subgraphVerbError } from "./subgraphVerbs"
// Re-exported: tests import it from here.
export { isCodeSourceNode }

// Re-exported for existing importers (tools.ts, tests).
export { validateActionShape }
import { executePaintRequest, DEFAULT_PAINT_SPEED } from "./paint"
import { loadStrokesFile } from "./strokesFile"
import { pictureBoard as takeBoardPicture, nodeBounds } from "./pictureBoard"
import { pictureMeshNode, meshToDraw } from "./pictureMesh"
import type { MeshPictureTextures } from "./pictureMesh"
import { readNodePixels, picturedAsMesh } from "./pixelsRead"
import { pictureSheet as takeSheet } from "./pictureSheet"
import { bakeMeshMaps, pngFromRGBA } from "./bakeMaps"
import { agentSession } from "./agentSession"
import { whyEmpty } from "./codeRun"
import { searchNodeCatalog } from "./searchNodes"

/** new_document / open_document on a board with unsaved changes. */
const UNSAVED_REFUSAL = "The board has unsaved changes. Save them first (save_document), or pass discard: true to drop them."

export function pathsEqual(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i])
}

/** An agentSurface button or a button-type param: the union searchNodes
 *  advertises, so anything discoverable is triggerable and the rest fails
 *  loudly. */
export function isValidNodeButton(nodeType: string, buttonKey: string): boolean {
    const def = getNodeRegistry().get(nodeType)
    if (!def) return false
    if (findAgentButton(def, buttonKey) !== undefined) return true
    const param = def.parameters?.[buttonKey] as { type?: string } | undefined
    return param?.type === "button"
}

/** Video tracks composite top-wins: the first video clip containing t,
 *  walking down from the top track. */
export function topmostVideoClipAt(desc: VideoCompositionDesc, t: number): VideoClip | null {
    const tracks = Array.isArray(desc.tracks) ? desc.tracks : []
    for (let i = tracks.length - 1; i >= 0; i--) {
        const track = tracks[i]
        if (!track || track.kind === "audio") continue
        for (const clip of track.clips ?? []) {
            if (clip.kind === "audio") continue
            if (t >= clip.timelineStart && t < clip.timelineStart + clip.duration) return clip
        }
    }
    return null
}

export function createMCPContext(refs: MCPAppRefs): MCPContext {
    const eventCallbacks = new Map<string, Set<Function>>()
    /** A paced paint call is drawing (see paintStrokes). */
    let paintInFlight = false

    function emit(event: string, ...args: unknown[]) {
        const callbacks = eventCallbacks.get(event)
        if (callbacks) {
            for (const cb of callbacks) {
                (cb as (...a: unknown[]) => void)(...args)
            }
        }
    }

    const WINDOW_ID = "main"

    // "main", or this board's own id ("w2", the runtime file's window=).
    function validateWindow(windowId: string): boolean {
        return windowId === WINDOW_ID || (windowId !== "" && windowId === magerie.mcp?.getWindowId?.())
    }

    const userPath = (): string[] => refs.getUserGraphPath?.() ?? []

    /** Nodes that gave nothing for want of an input: the ports each waits for (#1402). */
    const waitingOf = (): Record<string, string[]> => Object.fromEntries(refs.pipeline.getWaiting?.() ?? [])

    /** Why `nodeId` is no Mesh node an agent can edit, or null. */
    function meshNodeError(windowId: string, nodeId: string): string | null {
        const node = context.getNodeSnapshot(windowId, nodeId)
        if (!node) return `Node not found: ${nodeId}`
        if (node.type !== "mesh") return `Node ${nodeId} is a ${node.type}, not a Mesh node.`
        return null
    }

    /** The one rule for every call that reads a node's output (a picture, an
     *  export, read_output): bringUpToDate (pipeline), the Export button's
     *  own. A stroke that has ended counts, its tail still settling or its
     *  word to the pipeline still on its timer; one being drawn is left alone.
     *  Returns why the node is not up to date after it, or null. */
    function bringUpToDate(nodeId: string): string | null {
        refs.getBridge()?.finishPendingSettle?.()
        flushStrokeEndUpdates()
        const graph = refs.getGraph()
        const id = bringNodeUpToDate(refs.pipeline, graph.connections, nodeId)
        if (id === null) return null
        const node = graph.nodes.find(n => n.id === id)
        const what = node ? `${node.label && node.label.length > 0 ? `"${node.label}" ` : ""}(${node.type}, ${id})` : id
        const why = retryReason(refs.pipeline, id, node?.outputs ?? [])
        const state = why ? `could not read yet (${why}) and tries again in a few seconds` : "is still working and answers later"
        return id === nodeId
            ? `Node ${what} ${state}. Call wait, then ask again.`
            : `Node ${nodeId} is not up to date: it is waiting on node ${what}, which ${state}. Call wait, then ask again.`
    }

    let nextPictureFile = 1

    /** An imported .glb's pictures and glows as Image and Material nodes
     *  beside the Mesh node, wired into its material inputs
     *  (glbPictureNodes): the file's pictures are in the document and the
     *  mesh is drawn with them. Nothing when the file has none, or the node
     *  has a material wired in already (the board's own wins). Returns the
     *  first Image (none: a glow of one colour) and Material's ids. */
    function importedPicture(windowId: string, nodeId: string, file: ArrayBuffer): { picture?: string; material?: string } | undefined {
        const graph = refs.getGraph()
        const meshNode = graph.nodes.find(n => n.id === nodeId)
        if (!meshNode || graph.connections.some(c => c.toNodeId === nodeId && isSamePortId(nodeId, c.toPortId, "in-material"))) return undefined
        const made = glbPictureNodes(meshNode, file, { embedFile: refs.embedFile, readAsset: refs.readAsset })
        if (!made) return undefined
        if (made.materialSlots) refs.dispatchAction({ type: "paramChange", nodeId, paramKey: "materialSlots", value: made.materialSlots, interim: false })
        if (made.nodes.length === 0) return undefined
        const picture = made.nodes.find(n => n.type === "image")?.id
        const material = made.nodes.find(n => n.type === "material")?.id
        // The picture is decoded as its node first runs, in this call: the
        // script's next line may export the mesh with it.
        refs.pipeline.setBlockingAssetLoads?.(true)
        try {
            for (const n of made.nodes) refs.dispatchAction({ type: "addNode", node: n })
            for (const c of made.connections) refs.dispatchAction({ type: "addConnection", connection: c })
            refs.pipeline.execute()
        } finally {
            refs.pipeline.setBlockingAssetLoads?.(false)
        }
        emit("graphChanged", windowId)
        return { ...(picture ? { picture } : {}), ...(material ? { material } : {}) }
    }

    /** The Mesh output's material pictures, with further textures indexed by slot. */
    function meshTextures(nodeId: string): MeshPictureTextures {
        const out = refs.pipeline.getNodeOutput(nodeId, "out-mesh") as NodeOutput | null
        if (out?.type !== "mesh") return {}
        const albedo = out.material?.albedo
        return {
            albedo: albedo?.isGPU ? albedo.textureId : undefined,
            slotAlbedos: out.slotAlbedos?.map(h => h?.isGPU ? h.textureId : undefined),
            slotGlows: slotTextureIds(meshPictures(out).glows),
        }
    }

    /** What a picture of the node draws (pictureMesh.ts meshToDraw). */
    const modifiedMesh = (windowId: string, nodeId: string) => meshToDraw(nodeId, context.getNodeSnapshot(windowId, nodeId)?.type, () => refs.pipeline.getNodeOutput(nodeId, "out-mesh"))

    function meshSnapshot(nodeId: string, full: boolean): MeshSnapshot | null {
        const id = magerie.mesh ? meshForNode(nodeId) : null
        const info = id !== null ? magerie.mesh!.info(id) : null
        if (!info || id === null) return null
        const { revision: _r, contentRevision: _c, valid: _v, ...rest } = info
        const elements = full ? magerie.mesh!.elements(id) : null
        // Held by its edits with a new input on its wire (#1449).
        const waits = meshInputWaiting(nodeId)
        return { nodeId, ...rest, ...(waits ? { inputWaiting: true } : {}), ...(elements ? { elements } : {}) }
    }
    const rootGraph = (): Graph => refs.getRootGraph?.() ?? refs.getGraph()

    /** (parent, subgraphNodeId) frames for the commit fold; null = invalid
     *  path. Connection ids derive from endpoints (resolveStoredInterior). */
    function resolveStoredChain(graphPath: string[]) {
        return resolveStoredInterior(rootGraph(), graphPath)
    }

    /** One level's graph: the live one where the user is, else stored. */
    function levelGraph(graphPath: string[]): Graph | null {
        // The live level: refs.getGraph() is fresher than any stored copy.
        if (pathsEqual(graphPath, userPath())) return refs.getGraph()
        if (graphPath.length === 0) return rootGraph()
        return resolveStoredChain(graphPath)?.graph ?? null
    }

    function buildGraphSnapshot(graphPath: string[] = []): GraphSnapshot | null {
        const isUserLevel = pathsEqual(graphPath, userPath())
        const graph = levelGraph(graphPath)
        if (!graph) return null
        // Viewport and selection belong to the level the user is viewing.
        const bridge = isUserLevel ? refs.getBridge() : null

        const vp = bridge?.getViewport() ?? { x: 0, y: 0, scale: 1, width: isUserLevel ? 1200 : 0, height: isUserLevel ? 800 : 0 }
        const selectedIds = new Set(bridge?.getSelectedNodeIds() ?? [])

        // vp.x/y are screen-space pan offsets (screen = world * scale +
        // offset), so map the screen rect back. `vp.x .. vp.x + width/scale` is
        // right only at the default view.
        const vpLeft = -vp.x / vp.scale
        const vpTop = -vp.y / vp.scale
        const vpRight = (vp.width - vp.x) / vp.scale
        const vpBottom = (vp.height - vp.y) / vp.scale

        const connectedPorts = new Set<string>()
        for (const conn of graph.connections) {
            connectedPorts.add(`${conn.fromNodeId}:${conn.fromPortId}`)
            connectedPorts.add(`${conn.toNodeId}:${conn.toPortId}`)
        }

        const visibleNodeIds: string[] = []
        const nodes: NodeSnapshot[] = graph.nodes.map(node => {
            const w = node.width ?? NODE_WIDTH
            const h = node.height ?? NODE_HEIGHT
            const inViewport =
                node.x + w > vpLeft && node.x < vpRight &&
                node.y + h > vpTop && node.y < vpBottom

            if (inViewport) visibleNodeIds.push(node.id)

            // So agents see script errors without a separate probe.
            const runtimeError = node.type === "javascript" ? getJavaScriptRuntimeError(node.id) : null

            return {
                id: node.id,
                type: node.type,
                // JSON drops undefined: keep the key.
                label: node.label ?? "",
                ...(runtimeError ? { runtimeError } : {}),
                position: { x: node.x, y: node.y },
                dimensions: { width: w, height: h },
                params: node.params ?? {},
                inputs: node.inputs.map(p => ({
                    id: p.id,
                    name: p.name,
                    type: p.type,
                    connected: connectedPorts.has(`${node.id}:${p.id}`),
                })),
                outputs: node.outputs.map(p => ({
                    id: p.id,
                    name: p.name,
                    type: p.type,
                    connected: connectedPorts.has(`${node.id}:${p.id}`),
                })),
                isHidden: node.hidden ?? false,
                ...(node.exported ? { exported: true as const } : {}),
                isSelected: selectedIds.has(node.id),
                isInViewport: inViewport,
                ...(node.type === "vectorFrame" ? { members: frameMembersOf(node, graph.annotations) } : {}),
            }
        })

        const connections: ConnectionSnapshot[] = graph.connections.map(c => ({
            id: c.id,
            fromNodeId: c.fromNodeId,
            fromPortId: c.fromPortId,
            toNodeId: c.toNodeId,
            toPortId: c.toPortId,
        }))

        return {
            graphPath,
            isUserLevel,
            nodes,
            connections,
            viewport: vp,
            visibleNodeIds,
            selectedNodeIds: Array.from(selectedIds),
        }
    }

    const context: MCPContext = {
        listWindows(): WindowInfo[] {
            const bridge = refs.getBridge()
            const vp = bridge?.getViewport() ?? { x: 0, y: 0, scale: 1, width: 1200, height: 800 }
            return [{
                id: WINDOW_ID,
                documentName: refs.getDocumentName(),
                filePath: refs.getFilePath(),
                isDirty: refs.getIsDirty(),
                isActive: true,
                viewport: vp,
                userGraphPath: userPath(),
            }]
        },

        getActiveWindowId(): string {
            return WINDOW_ID
        },

        getNodePlacementView(windowId) {
            return validateWindow(windowId) ? refs.getNodePlacementView?.() ?? null : null
        },

        getGraph(windowId: string, graphPath?: string[]): GraphSnapshot | null {
            if (!validateWindow(windowId)) return null
            if (graphPath !== undefined && (!Array.isArray(graphPath) || graphPath.some(p => typeof p !== "string"))) return null
            return buildGraphSnapshot(graphPath ?? [])
        },

        levelNodes(windowId: string, graphPath?: string[]) {
            if (!validateWindow(windowId)) return null
            if (graphPath !== undefined && (!Array.isArray(graphPath) || graphPath.some(p => typeof p !== "string"))) return null
            const graph = levelGraph(graphPath ?? [])
            return graph ? graph.nodes.map(n => ({ id: n.id, label: n.label })) : null
        },

        getUserGraphPath(windowId: string): string[] {
            if (!validateWindow(windowId)) return []
            return userPath()
        },

        getNodeSnapshot(windowId: string, nodeId: string): NodeSnapshot | null {
            if (!validateWindow(windowId)) return null
            // Root first, then DFS into interiors. Ids are GUIDs: the first hit
            // is the only one.
            const rootSnap = buildGraphSnapshot([])
            const rootHit = rootSnap?.nodes.find(n => n.id === nodeId)
            if (rootHit) return { ...rootHit, graphPath: [] }
            const stack: string[][] = (rootSnap?.nodes ?? [])
                .filter(n => n.type === "subgraph")
                .map(n => [n.id])
            while (stack.length > 0) {
                const path = stack.pop()!
                const snap = buildGraphSnapshot(path)
                if (!snap) continue
                const hit = snap.nodes.find(n => n.id === nodeId)
                if (hit) return { ...hit, graphPath: path }
                for (const n of snap.nodes) {
                    if (n.type === "subgraph") stack.push([...path, n.id])
                }
            }
            return null
        },

        // Planned by graphVerbs.ts, then dispatched action by action so
        // history, pipeline and code sync see exactly what a user edit produces.
        // Dispatch is synchronous: the row reads the post-sync node (ports,
        // params._error) right after.
        applyGraphVerb(windowId, action) {
            if (!validateWindow(windowId)) return { action: action.action, success: false, error: `Window not found: ${windowId}` }
            if (action.action === "convertToSubgraph" || action.action === "exportOpenPorts") {
                // The board's own Cmd+G / Cmd+Shift+G: keeps annotations, honours the
                // mutation guard, selects the wrapper.
                const bridge = refs.getBridge()
                const r = bridge
                    ? fromBridgeResult(action.action, action.action === "convertToSubgraph"
                        ? bridge.convertNodesToSubgraph(action.nodeIds)
                        : bridge.exportOpenPortsOf(action.nodeIds))
                    : { ok: false as const, error: subgraphVerbError(action.action, "no-bridge") }
                if (!r.ok) return { action: action.action, success: false, error: r.error }
                emit("graphChanged", windowId)
                return {
                    action: action.action, success: true,
                    ...(action.action === "convertToSubgraph" ? { id: r.ids[0] } : { ids: r.ids }),
                    ...(r.warnings.length > 0 ? { warnings: r.warnings } : {}),
                }
            }
            // The native shadow answers the cycle check when mounted, as for the
            // board's own wire drop.
            const handle = getRootGraphHandle()
            const plan = planGraphVerb(refs.getGraph(), action, {
                connectionId: () => generateConnectionId(),
                placementView: action.action === "addNode" && action.position === undefined ? context.getNodePlacementView?.(windowId) : null,
                ...(handle ? { wouldCreateCycle: (from: string, to: string) => handle.wouldCreateCycle(from, to) } : {}),
            })
            if (!plan.ok) return { action: action.action, success: false, error: plan.error }
            for (const a of plan.actions) refs.dispatchAction(a)
            if (plan.actions.length > 0) emit("graphChanged", windowId)
            return planRow(action.action, plan, refs.getGraph())
        },

        triggerNodeButton(windowId, nodeId, buttonKey, args) {
            return context.pressNodeButton(windowId, nodeId, buttonKey, args).triggered
        },

        pressNodeButton(windowId, nodeId, buttonKey, args) {
            if (!validateWindow(windowId)) return { triggered: false }
            const graph = refs.getGraph()
            const node = graph.nodes.find(n => n.id === nodeId)
            if (!node) return { triggered: false }
            // Unknown keys fail loudly instead of dispatching a press nothing
            // handles. "resetButton" is definition-independent: it resets any
            // library-managed node (managedBy + _sourceParams) to its source params.
            if (buttonKey !== "resetButton" && !isValidNodeButton(node.type, buttonKey)) return { triggered: false }
            // Only an agent's press carries `args`, so nothing stored in the
            // document can steer one. Every press from here is an agent's,
            // with args or not: one without would take the person's path,
            // open a save dialog no agent can answer and, on Windows, leave it
            // waiting unseen to be answered later (#720).
            let outcome: ButtonPressOutcome | undefined
            refs.dispatchAction({
                type: "nodeButtonPress",
                nodeId,
                nodeType: node.type,
                buttonKey,
                args: args ?? {},
                // The press runs inside the dispatch: by its return, a
                // handler that reports has said what it did.
                report: (o) => { outcome = o },
            })
            return { triggered: true, ...(outcome ? { outcome } : {}) }
        },

        async triggerNodeButtonAndWait(windowId, nodeId, buttonKey, timeoutMs, args): Promise<ButtonWaitResult> {
            // Resolve the contract and capture the watched param BEFORE
            // triggering, so a completion faster than the first poll can't be missed.
            const node = refs.getGraph().nodes.find(n => n.id === nodeId)
            const def = node ? getNodeRegistry().get(node.type) : undefined
            const declared = (def ? findAgentButton(def, buttonKey) : undefined)?.completion
            // genStatus generate buttons run as parked executors: pipeline-idle
            // applies implicitly.
            const genParam = def?.parameters?.[buttonKey] as { type?: string; statusParam?: string } | undefined
            const contract = declared
                ?? (genParam?.type === "button" && genParam.statusParam === "genStatus"
                    ? { kind: "pipeline-idle" as const }
                    : undefined)
            const prevJson = contract?.kind === "param-change"
                ? JSON.stringify(node?.params?.[contract.paramKey] ?? null)
                : ""

            const pressed = context.pressNodeButton(windowId, nodeId, buttonKey, args)
            if (!pressed.triggered) return { triggered: false }
            // Nothing to wait for: it wrote, asks a person, or was refused.
            if (pressed.outcome) return { triggered: true, completed: pressed.outcome.kind === "wrote", outcome: pressed.outcome }
            // Script nodes: the run's error rides on whatever we resolve with.
            const withRuntimeError = (r: ButtonWaitResult): ButtonWaitResult => {
                const rtErr = node && node.type === "javascript" ? getJavaScriptRuntimeError(nodeId) : null
                return rtErr ? { ...r, runtimeError: rtErr } : r
            }
            if (!contract) {
                return withRuntimeError({ triggered: true, noCompletionContract: true })
            }

            // Polled: app-side completions (bake param writes) don't flow through
            // this context's emitter, and 250 ms polls are cheap.
            const started = Date.now()
            const POLL_MS = 250
            const sleep = () => new Promise<void>(r => setTimeout(r, POLL_MS))

            if (contract.kind === "param-change") {
                for (;;) {
                    const current = refs.getGraph().nodes.find(n => n.id === nodeId)?.params?.[contract.paramKey]
                    if (JSON.stringify(current ?? null) !== prevJson) {
                        return withRuntimeError({
                            triggered: true, completed: true, elapsedMs: Date.now() - started,
                            param: { key: contract.paramKey, value: current },
                        })
                    }
                    if (Date.now() - started >= timeoutMs) {
                        return withRuntimeError({ triggered: true, completed: false, timedOut: true, elapsedMs: Date.now() - started })
                    }
                    await sleep()
                }
            }

            // pipeline-idle: wait for it to leave idle (a grace window: execution
            // may start a tick after the press), then return to it. Nothing starting
            // in the window means it finished faster than one poll.
            const START_GRACE_MS = 600
            let sawBusy = false
            for (;;) {
                const state = refs.pipeline.getState?.()
                if (!state) {
                    // No pipeline state surface (test refs).
                    return withRuntimeError({ triggered: true, completed: true, elapsedMs: Date.now() - started, pipeline: { status: "idle", errors: {}, waiting: {} } })
                }
                if (state.status !== "idle") {
                    sawBusy = true
                } else if (sawBusy || Date.now() - started >= START_GRACE_MS) {
                    const errors: Record<string, string> = {}
                    state.errors.forEach((msg, id) => { errors[id] = msg })
                    return withRuntimeError({
                        triggered: true, completed: true, elapsedMs: Date.now() - started,
                        pipeline: { status: state.status, errors, waiting: waitingOf() },
                    })
                }
                if (Date.now() - started >= timeoutMs) {
                    const errors: Record<string, string> = {}
                    state.errors.forEach((msg, id) => { errors[id] = msg })
                    return withRuntimeError({
                        triggered: true, completed: false, timedOut: true, elapsedMs: Date.now() - started,
                        pipeline: { status: state.status, errors, waiting: waitingOf() },
                    })
                }
                await sleep()
            }
        },

        duplicateNodes(windowId, nodeIds, offset) {
            if (!validateWindow(windowId)) return null
            // A bare string would iterate per character through Set (untyped JSON
            // callers).
            if (!Array.isArray(nodeIds) || nodeIds.some(id => typeof id !== "string")) return null
            const graph = refs.getGraph()
            const wanted = new Set(nodeIds)
            if (!graph.nodes.some(n => wanted.has(n.id))) return null
            // The board's copy/paste round-trip (NodePackage): fresh node, port and
            // layer ids, intra-set connections remapped, painted textures cloned.
            const pkg = packageFromNodes({
                nodes: graph.nodes,
                connections: graph.connections,
                selectedNodeIds: wanted,
            })
            const result = importPackage(pkg)
            const dx = offset?.x ?? 40
            const dy = offset?.y ?? 40
            for (const n of result.nodes) {
                n.x += dx
                n.y += dy
            }
            for (const n of result.nodes) {
                refs.dispatchAction({ type: "addNode", node: n })
            }
            for (const c of result.connections) {
                refs.dispatchAction({ type: "addConnection", connection: c })
            }
            refs.dispatchAction({ type: "clonePaintedTextures", idMap: result.cloneIdMap, layerIdMaps: result.layerIdMaps, frameIds: result.frameIds })
            emit("graphChanged", windowId)
            return result.nodes.map(n => n.id)
        },

        applyStoredGraphActions(windowId, graphPath, actions) {
            const failAll = (msg: string): StoredActionRow[] => actions.map((a, i) => ({
                index: i,
                action: (a as { action?: string }).action ?? "unknown",
                success: false,
                error: msg,
            }))
            if (!validateWindow(windowId)) return failAll(`Window not found: ${windowId}`)
            const uPath = userPath()
            if (uPath.length > 0) {
                // Rewriting stored graphs under the user's navigation frames would
                // clobber their live level on exit; fail with their location so the
                // agent can retarget.
                return failAll(
                    `Blocked: the user is currently editing inside subgraph path [${uPath.join(" > ")}]. ` +
                    `Stored-graph edits require the user to be at the root board. ` +
                    `You can still edit the user's current level by passing graphPath ${JSON.stringify(uPath)}.`,
                )
            }
            const resolved = resolveStoredChain(graphPath)
            if (!resolved) return failAll(`Invalid graphPath [${graphPath.join(" > ")}]: not a subgraph-node chain from the root.`)

            const { interior, rows, mutated } = applyActionsToInterior(resolved.graph, actions)

            if (mutated) {
                // ONE undoable step; commitSubgraph reconciles boundary port slots and
                // prunes stale parent wires at each level.
                refs.dispatchAction({
                    type: "setGraph",
                    graph: commitStoredInterior(resolved, interior),
                    label: `Agent subgraph edit (${actions.length} action${actions.length === 1 ? "" : "s"})`,
                })
                emit("graphChanged", windowId)
            }
            return rows
        },

        imageLayerAction(windowId, nodeId, op) {
            if (!validateWindow(windowId)) return { ok: false, error: `Window not found: ${windowId}` }
            const bridge = refs.getBridge()
            if (!bridge) return { ok: false, error: "No board to edit layers on." }
            const nodes = refs.getGraph().nodes
            return runLayerAction(nodeId, op, {
                node: nodes.find(n => n.id === nodeId), nodes, isStroking: () => bridge.isStroking(),
                nodeNow: () => refs.getGraph().nodes.find(n => n.id === nodeId),
                undoCount: () => refs.getUndoCounts?.()?.undoCount ?? null,
                run: (id, action) => bridge.imageLayerAction(id, action),
            })
        },

        setSelection(windowId, nodeIds) {
            if (!validateWindow(windowId)) return false
            if (!Array.isArray(nodeIds) || nodeIds.some(id => typeof id !== "string")) return false
            const bridge = refs.getBridge()
            if (!bridge) return false
            // View state only: no graphChanged, nothing dirty.
            bridge.setSelection(nodeIds)
            return true
        },

        frameNodes(windowId, nodeIds) {
            if (!validateWindow(windowId)) return false
            const bridge = refs.getBridge()
            if (!bridge) return false
            // View state only: no graphChanged, nothing dirty.
            if (nodeIds && nodeIds.length > 0) {
                // World bounds from refs.getGraph(), not a bridge lookup: nodes built
                // and framed in one batch haven't re-rendered yet, so a lookup finds
                // nothing and resets the view.
                const bounds = nodeBounds(refs.getGraph(), nodeIds)
                if (!bounds) return false // none of the ids matched a node
                // An agent reads the board right after framing: land at once.
                // The rect only: frameBounds takes its four edges.
                const { minX, minY, maxX, maxY } = bounds
                bridge.frameBounds({ minX, minY, maxX, maxY }, { animate: false })
            } else {
                bridge.zoomToFit({ animate: false })
            }
            return true
        },

        getNodeOutput(windowId, nodeId, portId, thumbnailSize, time, pictureFormat) {
            if (!validateWindow(windowId)) return null
            // The pipeline's root is the level shown. A node inside a Subgraph
            // below it ran on the board's pass and reads from the interior
            // table; one on a level above or beside it is not running at all.
            const here = refs.getGraph().nodes.find(n => n.id === nodeId)
            const at = here ? null : context.getNodeSnapshot(windowId, nodeId)
            // An id a renamed port had (PortDefinition.formerIds) reads the port.
            const nodeType = here?.type ?? at?.type
            if (portId !== undefined && nodeType) portId = nodePortId({ id: nodeId, type: nodeType }, portId)
            const user = userPath()
            const below = at?.graphPath && at.graphPath.length >= user.length && user.every((id, i) => at.graphPath![i] === id)
                ? at.graphPath.slice(user.length) : null
            if (at && !below) {
                const where = user.length > 0 ? `inside Subgraph ${user[user.length - 1]}` : "on the board"
                return {
                    nodeId, portId: portId ?? at.outputs[0]?.id ?? "out", type: "error",
                    error: `Node ${nodeId} is not running: the person is ${where}, and only that level and the Subgraphs inside it run. It runs again when they go back to its level.`,
                }
            }
            // Directive-driven nodes (JavaScript: `${nodeId}-out-${name}`) have no
            // universal port id; an "out-image" fallback would silently miss them.
            const resolvedPortId = portId ?? (here?.outputs ?? at?.outputs)?.[0]?.id
            if (here) {
                const late = bringUpToDate(nodeId)
                if (late) return { nodeId, portId: resolvedPortId ?? "out", type: "error", error: late }
            }
            const output = below && below.length > 0
                ? refs.pipeline.getInteriorOutput?.(below, nodeId, resolvedPortId) ?? null
                : refs.pipeline.getNodeOutput(nodeId, resolvedPortId)
            if (!output) return null

            const o = output as Record<string, unknown>
            const type = o.type as string
            const result: OutputSnapshot = { nodeId, portId: resolvedPortId ?? "out", type: type as OutputSnapshot["type"] }

            switch (type) {
                case "number":
                    result.value = o.value as number
                    break
                case "text":
                    result.text = o.value as string
                    break
                case "color": {
                    const r = o.r as number, g = o.g as number, b = o.b as number, a = o.a as number
                    const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0")
                    result.color = { r, g, b, a, hex: `#${toHex(r)}${toHex(g)}${toHex(b)}` }
                    break
                }
                case "vector2":
                    result.vector = { x: o.x as number, y: o.y as number }
                    break
                case "vector3":
                    result.vector = { x: o.x as number, y: o.y as number, z: o.z as number }
                    break
                case "vector4":
                    result.vector = { x: o.x as number, y: o.y as number, z: o.z as number, w: o.w as number }
                    break
                case "image": {
                    const handle = o.handle as Record<string, unknown> | undefined
                    if (handle) {
                        const width = handle.width as number
                        const height = handle.height as number
                        result.image = { width, height }

                        // thumbnailSize defaults to 256; 0 skips.
                        const maxSize = thumbnailSize ?? 256
                        const textureId = handle.textureId as string | undefined
                        if (textureId && maxSize > 0 && refs.pipeline.encodeThumbnail) {
                            const thumbnail = refs.pipeline.encodeThumbnail(textureId, width, height, maxSize, pictureFormat)
                            if (thumbnail) {
                                result.image.thumbnail = thumbnail.base64
                                result.image.thumbnailMime = thumbnail.mime
                            }
                        }
                    }
                    break
                }
                case "renderer2d": {
                    // Rendered offscreen through Renderer2D's own path
                    // (renderRenderableToTexture), so the agent sees the visual without a
                    // Renderer 2D node.
                    const renderable = o.renderable as Renderable | undefined
                    const metadata = o.metadata as Renderer2DMetadata | undefined
                    if (renderable && refs.pipeline.renderRecipe) {
                        const rendered = refs.pipeline.renderRecipe(renderable, metadata, time ?? 0)
                        if (!rendered) {
                            // The recipe registers draw throws as runtime errors before
                            // rethrowing; surface that, not a silent bare snapshot.
                            const paintError = getJavaScriptRuntimeError(nodeId)
                            if (paintError) result.error = paintError
                        }
                        if (rendered) {
                            result.image = { width: rendered.width, height: rendered.height }
                            const maxSize = thumbnailSize ?? 256
                            if (maxSize > 0 && refs.pipeline.encodeThumbnail) {
                                const thumbnail = refs.pipeline.encodeThumbnail(rendered.textureId, rendered.width, rendered.height, maxSize, pictureFormat)
                                if (thumbnail) {
                                    result.image.thumbnail = thumbnail.base64
                                    result.image.thumbnailMime = thumbnail.mime
                                }
                            }
                            refs.pipeline.releaseTexture?.(rendered.textureId)
                        }
                    }
                    break
                }
                case "video": {
                    // Summarized: the clip tree's sources carry local file paths.
                    const desc = o.descriptor as VideoCompositionDesc | undefined
                    if (desc) {
                        const tracks = Array.isArray(desc.tracks) ? desc.tracks : []
                        result.video = {
                            width: desc.width ?? 0,
                            height: desc.height ?? 0,
                            fps: desc.fps ?? 0,
                            duration: desc.duration ?? 0,
                            trackCount: tracks.length,
                            clipCount: tracks.reduce((sum, t) => sum + (Array.isArray(t?.clips) ? t.clips.length : 0), 0),
                            hasAudio: tracks.some(t => t?.kind === "audio"),
                        }

                        // Video ports follow the live transport, so unlike renderer2d the
                        // frame is decoded from the topmost clip's SOURCE file at the mapped
                        // time: no compositing or clip transforms.
                        const maxSize = thumbnailSize ?? 256
                        const decode = refs.pipeline.decodeVideoFrame
                        if (maxSize > 0 && decode) {
                            // An exact-duration t sits past the last clip's half-open range.
                            const duration = desc.duration ?? 0
                            const t = Math.max(0, Math.min(time ?? 0, duration > 0 ? duration - 1e-3 : 0))
                            const clip = topmostVideoClipAt(desc, t)
                            const srcPath = clip?.sourceRef?.path
                            if (clip && srcPath) {
                                const srcTime = clipSourceTimeAt(clip, t)
                                return decode(srcPath, srcTime, maxSize).then(frame => {
                                    if (!frame) return result
                                    result.video!.frameTime = t
                                    result.image = { width: frame.width, height: frame.height }
                                    const thumbnail = refs.pipeline.encodeThumbnail?.(frame.textureId, frame.width, frame.height, maxSize, pictureFormat)
                                    if (thumbnail) {
                                        result.image.thumbnail = thumbnail.base64
                                        result.image.thumbnailMime = thumbnail.mime
                                    }
                                    refs.pipeline.releaseTexture?.(frame.textureId)
                                    return result
                                })
                            }
                        }
                    }
                    break
                }
                case "imageArray": {
                    // A Flipbook's Frames port: every frame in ONE contact sheet.
                    const desc = o.descriptor as ImageArrayDesc | undefined
                    if (desc && Array.isArray(desc.frames)) {
                        result.imageArray = {
                            width: desc.width, height: desc.height, frameCount: desc.frames.length,
                            frames: desc.frames.map((f, index) => ({ index, ...(f.hold && f.hold > 1 ? { hold: f.hold } : {}) })),
                        }
                        const compose = refs.pipeline.composeFrameSheet
                        if ((thumbnailSize ?? 256) > 0 && compose && desc.frames.length > 0) {
                            const sheet = compose(desc, 192)
                            if (sheet) {
                                // At least 160 px per column (up to 768), so a
                                // 3x3 sheet is not nine specks in a 256 px image.
                                const maxSize = Math.max(thumbnailSize ?? 256, Math.min(768, sheet.columns * 160))
                                result.imageArray.columns = sheet.columns
                                result.imageArray.shown = sheet.shown
                                result.image = { width: sheet.width, height: sheet.height }
                                const thumbnail = refs.pipeline.encodeThumbnail?.(sheet.textureId, sheet.width, sheet.height, maxSize, pictureFormat)
                                if (thumbnail) {
                                    result.image.thumbnail = thumbnail.base64
                                    result.image.thumbnailMime = thumbnail.mime
                                }
                                refs.pipeline.releaseTexture?.(sheet.textureId)
                            }
                        }
                    }
                    break
                }
                case "error":
                    result.error = o.message as string
                    break
            }

            return result
        },

        transportAction(windowId, action: TransportToolAction, opts) {
            if (!validateWindow(windowId)) return null
            const transport = refs.transport
            if (!transport) {
                throw new Error("Transport is unavailable in this context (no playback surface wired).")
            }
            const snap = (): TransportSnapshot => ({
                isPlaying: transport.isPlaying(),
                time: transport.getTime(),
                monitors: (transport.monitors?.() ?? []).map(m => {
                    const st = m.handle.getStatus()
                    return { nodeId: m.nodeId, time: st?.time ?? 0, duration: st?.duration ?? 0, playing: st?.playing ?? false, ...(st?.soundFailure ? { soundFailure: st.soundFailure } : {}), ...(st?.frameFailure ? { frameFailure: st.frameFailure } : {}) }
                }),
            })
            // Park every live monitor at the board time, pausing a playing one
            // first (the timeline's scrub-drive pattern). Native seeks coalesce
            // latest-wins, so a status read right after may briefly lag.
            const syncMonitorsTo = (t: number) => {
                for (const m of transport.monitors?.() ?? []) {
                    if (m.handle.getStatus()?.playing) m.handle.pause()
                    m.handle.seek(t)
                }
            }
            switch (action) {
                case "status":
                    return snap()
                case "play":
                    if (!transport.isPlaying()) transport.play()
                    return snap()
                case "pause":
                    if (transport.isPlaying()) transport.pause()
                    syncMonitorsTo(transport.getTime())
                    return snap()
                case "seek":
                case "step": {
                    const fps = typeof opts?.fps === "number" && Number.isFinite(opts.fps) && opts.fps > 0 ? opts.fps : 30
                    const target = action === "seek"
                        ? opts?.time ?? 0
                        : transport.getTime() + (opts?.frames ?? 1) / fps
                    const t = Math.max(0, target)
                    // usePipeline.seekTime needs a paused clock.
                    if (transport.isPlaying()) transport.pause()
                    return Promise.resolve(transport.seek(t)).then(() => {
                        syncMonitorsTo(t)
                        return snap()
                    })
                }
                default:
                    throw new Error(`Unknown transport action "${String(action)}"`)
            }
        },

        paintStrokes(windowId, req: PaintRequest): PaintResult | Promise<PaintResult> {
            if (!validateWindow(windowId)) return { ok: false, error: `Window not found: ${windowId}` }
            // One paced call at a time: a second would interleave its strokes into
            // the first's frames.
            if (paintInFlight) return { ok: false, error: "A paint call is still drawing. Wait for its result, then call again." }
            // Strokes from a jailed .json file are validated like inline ones.
            if (req.strokesFile !== undefined) {
                if (req.strokes !== undefined) return { ok: false, error: "Pass strokes or strokesFile, not both." }
                const loaded = loadStrokesFile(req.strokesFile)
                if (!loaded.ok) return { ok: false, error: loaded.error }
                req = { ...req, strokes: loaded.strokes }
            }
            const schedule = refs.schedulePaintFrame
            const speed = typeof req.speed === "number" && Number.isFinite(req.speed) && req.speed > 0
                ? Math.max(50, Math.min(20000, req.speed))
                : DEFAULT_PAINT_SPEED
            const pacing = schedule && req.pace !== "instant"
                ? { schedule, now: () => Date.now(), speed, userActive: refs.isUserPointerActive }
                : undefined
            const out = executePaintRequest(refs.getGraph(), refs.getBridge(), req, refs.pipeline.encodeThumbnail, pacing)
            if (!(out instanceof Promise)) return out
            paintInFlight = true
            return out.finally(() => { paintInFlight = false })
        },

        inPlace(fn) {
            refs.pipeline.setBlockingAssetLoads?.(true)
            try {
                return fn()
            } finally {
                refs.pipeline.setBlockingAssetLoads?.(false)
            }
        },

        getPipelineState(windowId) {
            if (!validateWindow(windowId)) return null
            const getState = refs.pipeline.getState
            if (!getState) return { status: "idle" as const, nodeStates: {}, errors: {}, waiting: {} }

            // PipelineState's per-node union matches PipelineSnapshot's 1:1.
            const state = getState()
            const nodeStates: PipelineSnapshot["nodeStates"] = {}
            state.nodeStates.forEach((st, id) => { nodeStates[id] = st })
            const errors: Record<string, string> = {}
            state.errors.forEach((msg, id) => { errors[id] = msg })
            return { status: state.status, nodeStates, errors, waiting: waitingOf() }
        },

        searchNodes: searchNodeCatalog,

        undo(windowId) {
            if (!validateWindow(windowId)) return false
            if (!refs.getCanUndo()) return false
            const out = refs.undo()
            emit("graphChanged", windowId)
            return typeof out === "object" && out !== null && "refused" in out ? { refused: out.refused } : true
        },

        redo(windowId) {
            if (!validateWindow(windowId)) return false
            if (!refs.getCanRedo()) return false
            const out = refs.redo()
            emit("graphChanged", windowId)
            return typeof out === "object" && out !== null && "refused" in out ? { refused: out.refused } : true
        },

        peekHistory(windowId) {
            if (!validateWindow(windowId) || !refs.peekHistory) return null
            return refs.peekHistory()
        },

        getUndoState(windowId) {
            if (!validateWindow(windowId)) return null
            const counts = refs.getUndoCounts?.() ?? null
            return {
                canUndo: refs.getCanUndo(),
                canRedo: refs.getCanRedo(),
                ...(counts ?? {}),
            }
        },

        addPicture(windowId, width, height, rgba, position, label) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            if (!refs.embedFile) return { error: "A picture from pixels is unavailable here: there is no document to keep it in." }
            const png = pngFromRGBA(width, height, rgba)
            if ("error" in png) return png
            // An asset is embedded from a file: the picture goes through one of this process's own.
            const folder = magerie.fs.processCacheDir("script-picture")
            const path = folder ? magerie.fs.join(folder, `${Date.now()}-${nextPictureFile++}.png`) : null
            if (!path || !magerie.fs.writeFileBuffer(path, png.bytes.buffer.slice(png.bytes.byteOffset, png.bytes.byteOffset + png.bytes.byteLength) as ArrayBuffer).ok) return { error: "The picture could not be written." }
            const { assetRef } = embedAndProbeImage(path, { embedFile: refs.embedFile, readAsset: refs.readAsset })
            magerie.fs.delete(path)
            // Not embedded: the node would point at the file just deleted.
            if (assetRef === path) return { error: "The document did not take the picture." }
            const pos = position ?? { x: 0, y: 0 }
            const node = createImportedImageNode(assetRef, { width, height }, pos.x, pos.y, label)
            const placement = position === undefined ? context.getNodePlacementView?.(windowId) : null
            if (placement) placeUnpositionedNode(refs.getGraph(), node, placement)
            // The picture is decoded as its node first runs, in this call: the
            // script's next lines may wire it to a mesh and picture the mesh.
            refs.pipeline.setBlockingAssetLoads?.(true)
            try {
                refs.dispatchAction({ type: "addNode", node })
                refs.pipeline.execute()
            } finally {
                refs.pipeline.setBlockingAssetLoads?.(false)
            }
            emit("graphChanged", windowId)
            return { nodeId: node.id }
        },

        editMesh(windowId, nodeId, ops) {
            const none = { opsApplied: 0, undoSteps: 0, made: { verts: [], edges: [], faces: [] }, results: [] }
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}`, ...none }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { success: false, error: notMesh, ...none }
            if (!refs.meshOps) return { success: false, error: "Mesh editing is unavailable here.", ...none }
            // An import names a file; the engine's op carries its bytes, so
            // undo, redo and a replay need no file. Every file is read
            // before any op runs.
            const ready: MeshOp[] = []
            // The last imported file: its picture goes on the board after the ops.
            let imported: ArrayBuffer | null = null
            for (const [i, op] of ops.entries()) {
                const refuse = (why: string) => ({ success: false as const, error: `Op ${i} (${op.op}): ${why}`, ...none })
                if ((op.op === "join" && op.data === undefined) || op.op === "attachPart") {
                    // The piece (or the part) is another Mesh node's mesh, as it is now.
                    if (typeof op.from !== "string" || op.from.length === 0) return refuse("needs from, the id of the Mesh node whose mesh is the piece.")
                    const notPiece = meshNodeError(windowId, op.from) ?? bringUpToDate(op.from)
                    if (notPiece) return refuse(notPiece)
                    // The engine finds a part by its node's id (MeshRegistry::FindMesh).
                    if (op.op === "attachPart") { ready.push(op); continue }
                    const piece = magerie.mesh ? meshForNode(op.from) : null
                    const bytes = piece !== null ? magerie.mesh!.toBytes(piece) : null
                    if (!bytes) return refuse(`node ${op.from}'s mesh is empty: there is no piece to join.`)
                    const { from: _from, ...rest } = op
                    ready.push({ ...rest, data: base64Encode(bytes) })
                    continue
                }
                if (op.op === "retargetClip") {
                    const why = checkRetargetSource(windowId, op.profile?.sourceNode, meshNodeError, bringUpToDate)
                    if (why) return refuse(why)
                }
                if (op.op === "checkBody") {
                    // The profile from its file, and the templates its rules name.
                    const given = op as { profile?: unknown; profileFile?: unknown; body?: string; select?: string }
                    let profile = given.profile as Extract<MeshOp, { op: "checkBody" }>["profile"] | undefined
                    let folder: string | undefined
                    if (typeof given.profileFile === "string") {
                        const check = access(given.profileFile, "read", { extensions: ["json"] })
                        if (!check.ok || !check.path) return refuse(check.error ?? "Path not allowed.")
                        const read = readCheckBodyProfile(check.path)
                        if ("error" in read) return refuse(read.error)
                        profile = read.profile
                        folder = read.folder
                    }
                    if (!profile || typeof profile !== "object") return refuse("needs profile (the standard as JSON) or profileFile (an absolute path to one).")
                    const filled = checkBodyOp(profile, { folder, body: given.body, select: given.select })
                    // Templates the caller gave win over the stock ones of that id.
                    ready.push(op.templates ? { ...filled, templates: { ...filled.templates, ...op.templates } } : filled)
                    continue
                }
                if (op.op !== "import" || op.data !== undefined) {
                    ready.push(op)
                    continue
                }
                if (typeof op.filePath !== "string" || op.filePath.length === 0) return refuse("needs filePath, an absolute path to a .glb.")
                const check = access(op.filePath, "read", { extensions: ["glb"] })
                if (!check.ok || !check.path) return refuse(check.error ?? "Path not allowed.")
                const file = magerie.fs.readFileBuffer(check.path)
                if (!file.ok) return refuse(`could not read ${check.path}: ${file.error.message}`)
                if (file.value.byteLength > MESH_IMPORT_MAX_BYTES) return refuse(`${check.path} is ${Math.round(file.value.byteLength / 1048576)} MB; an import takes up to ${MESH_IMPORT_MAX_BYTES / 1048576} MB.`)
                ready.push({ op: "import", data: base64Encode(file.value) })
                imported = file.value
            }
            const run = refs.meshOps(nodeId, ready)
            const made = { verts: [] as number[], edges: [] as number[], faces: [] as number[] }
            for (const out of run.applied) {
                made.verts.push(...out.made.verts)
                made.edges.push(...out.made.edges)
                made.faces.push(...out.made.faces)
            }
            if (run.applied.length > 0) emit("graphChanged", windowId)
            const mesh = meshSnapshot(nodeId, false)
            const result: MeshEditResult = {
                success: run.error === undefined,
                opsApplied: run.applied.length,
                undoSteps: run.applied.some(out => out.edit) ? 1 : 0,
                made,
                // Each op's label and what it reports (quads, symmetrize, snapped, ...).
                results: run.applied.map(({ made: _made, edit: _edit, ...facts }) => facts),
                ...(mesh ? { mesh } : {}),
            }
            const conform = [...run.applied].reverse().find(out => out.conform)?.conform
            if (conform) result.conform = conform
            const checked = [...run.applied].reverse().find(out => out.checkBody)
            if (checked?.checkBody) result.checkBody = checked.checkBody
            if (checked?.selected) result.selected = checked.selected
            if (run.error !== undefined) result.error = `Op ${run.applied.length} (${ops[run.applied.length]?.op ?? "?"}): ${run.error}`
            else if (imported) {
                const added = importedPicture(windowId, nodeId, imported)
                if (added) Object.assign(result, added)
            }
            return result
        },

        exportMesh(windowId, nodeId, filePath, thin, attributes) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { success: false, error: notMesh }
            const check = access(filePath, "write", { extensions: ["glb"] })
            if (!check.ok || !check.path) return { success: false, error: check.error ?? "Path not allowed." }
            const label = refs.getGraph().nodes.find(n => n.id === nodeId)?.label
            // Written at Full size, whatever the board's Working Size.
            const glb = atFullSize(refs.pipeline, () => {
                const late = bringUpToDate(nodeId)
                if (late) return { ok: false as const, error: late }
                const { albedo, slotAlbedos } = meshTextures(nodeId)
                return writeMeshGlb(nodeId, check.path!, { name: label, albedoTextureId: albedo, slotTextureIds: slotAlbedos, thin, attributes })
            })
            if (!glb.ok) return { success: false, error: glb.error }
            // A skinned file says so; a plain one answers as it always has.
            const rig = glb.joints > 0 ? { joints: glb.joints, clips: glb.clips, keys: glb.keys, unweighted: glb.unweighted } : {}
            return { success: true, filePath: glb.filePath, bytes: glb.bytes, vertices: glb.vertices, triangles: glb.triangles, textured: glb.textured, ...rig }
        },

        ...sceneContext(refs, validateWindow, (windowId, nodeId) => context.getNodeSnapshot(windowId, nodeId)),
        ...sheetContext(refs, validateWindow, (windowId, nodeId) => context.getNodeSnapshot(windowId, nodeId)),

        readMesh(windowId, nodeId, full) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { error: notMesh }
            return meshSnapshot(nodeId, full === true) ?? { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
        },

        bakeMeshMaps(windowId, nodeId, request) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { error: notMesh }
            return bakeMeshMaps(nodeId, request)
        },

        readMeshArrays(windowId, nodeId, pose) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { error: notMesh }
            const id = magerie.mesh ? meshForNode(nodeId) : null
            const read = id === null ? null : pose ? magerie.mesh!.posed(id, pose.clip ?? null, pose.time ?? 0, pose.frame) : magerie.mesh!.arrays(id)
            if (!read) return { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
            const out: MeshNumbers = {}
            for (const [key, value] of Object.entries(read)) {
                out[key] = ArrayBuffer.isView(value)
                    ? Array.from(value as Float32Array)
                    : Object.fromEntries(Object.entries(value as Record<string, Float32Array>).map(([name, list]) => [name, Array.from(list)]))
            }
            return out
        },

        checkMesh(windowId, nodeId, symmetry, hidden) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { error: notMesh }
            const id = magerie.mesh ? meshForNode(nodeId) : null
            const read = id === null ? null : magerie.mesh!.check(id, symmetry, hidden === true)
            return read ?? { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
        },

        conformMesh(windowId, nodeId, request) {
            const refuse = (error: string): ConformAnswer => ({ success: false, error, dryRun: request.dryRun === true, template: request.template ?? "humanoid", undoSteps: 0 })
            if (!validateWindow(windowId)) return refuse(`Window not found: ${windowId}`)
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return refuse(notMesh)
            const id = magerie.mesh ? meshForNode(nodeId) : null
            if (id === null) return refuse(magerie.mesh?.lastError() || "The mesh engine is unavailable.")
            const resolved = resolveConformRequest(request)
            if ("error" in resolved) return refuse(resolved.error)
            const { template, map, writeMap } = resolved
            return conformForAgent(id, { template, map, writeMap, dryRun: request.dryRun, symmetric: request.symmetric, matchRest: request.matchRest, dropClips: request.dropClips }, op => {
                const done = context.editMesh(windowId, nodeId, [op])
                return done.success && done.conform ? { conform: done.conform, undoSteps: done.undoSteps } : { error: done.error ?? "conformSkeleton failed" }
            })
        },

        retargetMesh: (windowId, nodeId, profile, apply) =>
            retargetMesh(context, validateWindow, meshNodeError, bringUpToDate, windowId, nodeId, profile, apply),

        checkMeshPoses(windowId, nodeId, templateId, options) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notMesh = meshNodeError(windowId, nodeId)
            if (notMesh) return { error: notMesh }
            const id = magerie.mesh ? meshForNode(nodeId) : null
            if (id === null) return { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
            // A shipped template by id, or the one this skeleton carries by
            // its file's name, its own id or its name as a slug ("Game
            // humanoid" is game-humanoid: a raw op carries the name);
            // none named: the one whose poses fit this body.
            const carried = embeddedTemplate(id)
            const carriedId = carried?.id.replace(/^file:/, "").replace(/\.json$/i, "")
            const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9_.]+/g, "-").replace(/^-+|-+$/g, "")
            const isCarried = (asked: string) => carried !== undefined && carriedId !== undefined && [carriedId, slug(carriedId), slug(carried.name)].includes(asked)
            const template = templateId === undefined ? templateForBody(id) ?? listSkeletonTemplates().find((t) => t.id === "humanoid")
                : listSkeletonTemplates().find((t) => t.id === templateId) ?? (isCarried(templateId) ? carried : undefined)
            if (!template) {
                const ids = [...listSkeletonTemplates().map((t) => t.id), ...(carriedId ? [`${carriedId} (carried)`] : [])]
                return { error: `No skeleton template ${templateId ?? ""}: ${ids.join(", ")}` }
            }
            // A raw op's template may carry no poses: the shipped one whose
            // poses this skeleton can turn, said so.
            const fitting = template.poses.length > 0 ? undefined
                : listSkeletonTemplates().find((t) => t.poses.length > 0 && t.poses.every((p) => Object.keys(p.turns).every((j) => (magerie.mesh?.info(id)?.skeleton ?? []).some((k) => k.name === j))))
            let before: { mesh: string; map: Record<string, string> } | undefined
            if (options?.before !== undefined) {
                const notBefore = meshNodeError(windowId, options.before)
                if (notBefore) return { error: `before: ${notBefore}` }
                if (!options.map) return { error: "before needs &map=<the conform's report.from, as URL-encoded JSON>" }
                const beforeId = meshForNode(options.before)
                if (beforeId === null) return { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
                before = { mesh: beforeId, map: options.map }
            }
            const read = checkPoses(id, fitting ?? template, {
                ...(options?.floor !== undefined ? { floor: options.floor } : {}),
                ...(options?.hidden ? { hidden: true } : {}),
                ...(before ? { before } : {}),
            })
            if (!read) return { error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
            return fitting ? { ...read, posesFrom: fitting.id } : read
        },

        saveDocument(windowId, filePath, replace) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            if (!refs.saveDocument) return { success: false, error: "Saving is unavailable here." }
            const current = refs.getFilePath()
            const target = filePath ?? current
            if (!target) {
                return { success: false, error: "This document has never been saved, so it has no file yet. Pass filePath: an absolute path ending in .mage." }
            }
            const check = access(target, "write", { extensions: ["mage"] })
            if (!check.ok || !check.path) return { success: false, error: check.error ?? "Path not allowed." }
            // Never replace someone else's file: an existing path is written
            // only when it is this document's own.
            if (!replace && magerie.fs.exists(check.path) && !(current && magerie.fs.resolve(current) === check.path)) {
                return { success: false, error: "A file with that name exists and is not this document. Choose a new name." }
            }
            const saved = refs.saveDocument(target)
            if (!saved.ok) return { success: false, error: saved.error }
            emit("windowsChanged")
            return { success: true, filePath: target }
        },

        newDocument(windowId, discard) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            if (!refs.newDocument) return { success: false, error: "A new document is unavailable here." }
            if (refs.getIsDirty() && !discard) return { success: false, error: UNSAVED_REFUSAL }
            refs.newDocument()
            emit("graphChanged", windowId)
            emit("windowsChanged")
            return { success: true }
        },

        renameBoard(windowId, name) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            if (!refs.renameBoard) return { success: false, error: "Renaming the board is unavailable here." }
            const clean = name.replace(/[\r\n\t]+/g, " ").trim()
            if (!clean) return { success: false, error: "A board name needs at least one letter: magerie rename Foobar" }
            if (clean.length > 120) return { success: false, error: "A board name is at most 120 characters." }
            refs.renameBoard(clean)
            emit("windowsChanged")
            return { success: true, name: clean }
        },

        workingSize(windowId, size) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            const own = refs.workingSize
            if (!own) return { success: false, error: "The Working Size is unavailable here." }
            if (size !== undefined) {
                const scale = WORKING_SCALES.find(s => WORKING_SCALE_LABELS[s].toLowerCase() === size.trim().toLowerCase())
                if (scale === undefined) return { success: false, error: `The Working Size is one of ${WORKING_SCALES.map(s => WORKING_SCALE_LABELS[s]).join(", ")}, not "${size}".` }
                own.set(scale)
            }
            return { success: true, size: WORKING_SCALE_LABELS[own.get()] }
        },

        async openDocument(windowId, filePath, discard) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            if (!refs.openDocument) return { success: false, error: "Opening a document is unavailable here." }
            const check = access(filePath, "read", { extensions: ["mage"] })
            if (!check.ok || !check.path) return { success: false, error: check.error ?? "Path not allowed." }
            if (!magerie.fs.exists(check.path)) return { success: false, error: `No file at ${filePath}.` }
            if (refs.getIsDirty() && !discard) return { success: false, error: UNSAVED_REFUSAL }
            const opened = await refs.openDocument(filePath)
            if (!opened.ok) return { success: false, error: opened.error }
            emit("graphChanged", windowId)
            emit("windowsChanged")
            return { success: true, filePath }
        },

        quitApp(windowId, options) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            if (!refs.quitApp || !(refs.isHeadless?.() || refs.isAgentWindow?.())) {
                return { success: false, error: "quit_app quits a Magerie an agent started only (a headless one, or a window from `magerie start --window`), and this board is in a person's window: they quit it themselves. Start a board of your own with `magerie start`." }
            }
            let saved: string | undefined
            if (refs.getIsDirty()) {
                if (options.save) {
                    const result = context.saveDocument(windowId)
                    if (!result.success) return { success: false, error: `Not quitting: the save failed. ${result.error ?? ""}`.trim() }
                    saved = result.filePath
                } else if (!options.discard) {
                    return { success: false, error: "The board has unsaved changes. Pass save: true to save them to the document's file first (save_document with a filePath for an untitled board), or discard: true to drop them." }
                }
            }
            if (!refs.quitApp()) return { success: false, error: "The app did not take the quit." }
            return saved ? { success: true, saved } : { success: true }
        },

        async waitIdle(windowId, timeoutMs) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            const probe = () => {
                const state = refs.pipeline.getState?.()
                return [
                    ...pipelineBusy(refs.pipeline.getActivity?.(), state?.executingNodes ?? [], refs.pipeline.getRetryingNodes?.() ?? []),
                    ...longJobsBusy(refs.longJobs?.() ?? []),
                    ...(paintInFlight ? ["paint call drawing"] : []),
                ]
            }
            const result = await waitUntilIdle({ probe, timeoutMs })
            const errors: Record<string, string> = {}
            refs.pipeline.getState?.()?.errors.forEach((msg, id) => { errors[id] = msg })
            return { success: true, result: { ...result, errors, waiting: waitingOf() } }
        },

        isHeadless() {
            return refs.isHeadless?.() === true
        },

        ...agentSession(refs),
        ...boardImports(refs, { validateWindow, emit, placementView: (windowId) => context.getNodePlacementView?.(windowId) ?? null }),
        extensions() {
            return refs.extensions?.() ?? null
        },
        feedback() {
            return refs.feedback?.() ?? null
        },

        documentBoard() {
            return { graph: refs.getRootGraph?.() ?? refs.getGraph(), file: refs.getFilePath() }
        },

        getBlockingPrompt() {
            return refs.getBlockingPrompt?.() ?? null
        },

        async answerRecovery(windowId, choice) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            const prompt = refs.getBlockingPrompt?.() ?? null
            if (!prompt) return { success: false, error: "No Recover Document dialog is up: there is nothing to answer, and the board's tools run as they are." }
            if (!refs.isHeadless?.() && !refs.isAgentWindow?.()) return { success: false, error: personAnswers(prompt) }
            if (!refs.answerBlockingPrompt) return { success: false, error: "Answering the dialog is unavailable here." }
            await refs.answerBlockingPrompt(choice)
            emit("graphChanged", windowId)
            emit("windowsChanged")
            return { success: true }
        },

        pictureBoard(windowId, request) {
            if (!validateWindow(windowId)) return Promise.resolve({ ok: false, error: `Window not found: ${windowId}` })
            return takeBoardPicture(refs, request)
        },

        pictureMesh(windowId, nodeId, size, view, look) {
            if (!validateWindow(windowId)) return null
            const output = () => refs.pipeline.getNodeOutput(nodeId, "out-mesh")
            return pictureMeshNode(nodeId, size, view, look, { type: context.getNodeSnapshot(windowId, nodeId)?.type, output, bringUpToDate, textures: () => meshTextures(nodeId), encode: refs.pipeline.encodeThumbnail })
        },

        readPixels(windowId, nodeId, request) {
            if (!validateWindow(windowId)) return { ok: false, error: `Window not found: ${windowId}` }
            const node = refs.getGraph().nodes.find(n => n.id === nodeId)
            if (!node) {
                // A new board (a run with no --target lands on one of its own):
                // say so, not that the node is on another level. The launcher
                // adds which board is open and how to aim at it.
                if (rootGraph().nodes.length === 0) return { ok: false, error: `${nodeId}: this board has no nodes.` }
                return { ok: false, error: `pixels reads a node on the level the person views, and ${nodeId} is not on it.` }
            }
            const late = bringUpToDate(nodeId)
            if (late) return { ok: false, error: late }
            const name = node.label && node.label.length > 0 ? `"${node.label}"` : `Node ${nodeId} (${node.type})`
            const portId = request.portId !== undefined ? nodePortId({ id: nodeId, type: node.type }, request.portId) : node.outputs?.[0]?.id
            const empty = (refs.pipeline.getNodeOutput(nodeId, portId) as { type?: string } | null)?.type === "empty" ? whyEmpty(context, windowId, nodeId) : null
            if (empty) return { ok: false, error: empty }
            return readNodePixels(refs.pipeline, nodeId, name, { ...request, portId }, picturedAsMesh(node.type) ? meshTextures(nodeId) : null)
        },

        pictureSheet(windowId, request) {
            if (!validateWindow(windowId)) return { ok: false, error: `Window not found: ${windowId}` }
            return takeSheet(request, {
                bringUpToDate,
                mesh: nodeId => modifiedMesh(windowId, nodeId),
                meshTextures,
                // No port is the node's first output, as pixels reads it: a
                // multi-output node (Channel Split) has no output by default.
                output: (nodeId, portId) => refs.pipeline.getNodeOutput(nodeId, portId ?? refs.getGraph().nodes.find(n => n.id === nodeId)?.outputs?.[0]?.id) as Record<string, unknown> | null,
                outputPort: (nodeId, asked) => {
                    const node = refs.getGraph().nodes.find(n => n.id === nodeId)
                    // As the node names them, "out-r", whether the graph holds
                    // them bare or with the node's id in front.
                    const outputs = (node?.outputs ?? []).map(p => toLocalPortId(nodeId, p.id))
                    const id = toLocalPortId(nodeId, node ? nodePortId({ id: nodeId, type: node.type }, asked) : asked)
                    if (outputs.includes(id)) return { id, first: id === outputs[0] }
                    return { error: `Node "${nodeId}" has no output port "${asked}"; its outputs are ${outputs.length > 0 ? outputs.map(o => `"${o}"`).join(", ") : "none"}.` }
                },
                render: (renderable, metadata) => refs.pipeline.renderRecipe?.(renderable as Renderable, metadata as Renderer2DMetadata | undefined, 0) ?? null,
                release: textureId => refs.pipeline.releaseTexture?.(textureId),
                whyEmpty: nodeId => whyEmpty(context, windowId, nodeId),
                failed: nodeId => getJavaScriptRuntimeError(nodeId) ?? null,
                encode: refs.pipeline.encodeThumbnail,
            })
        },

        exportNodeOutput(windowId, nodeId, filePath, format, quality) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}` }
            const exportTexture = refs.pipeline.exportTexture
            if (!exportTexture) {
                return { success: false, error: "Image export is unavailable in this build (no GPU encoder)." }
            }

            // Jailed before any write lands.
            const check = access(filePath, "write")
            if (!check.ok) return { success: false, error: check.error ?? "Path not allowed." }
            const folder = magerie.fs.dirname(filePath)
            if (!magerie.fs.exists(folder)) return { success: false, error: `The folder ${folder} does not exist. An export makes no folders: pick one that exists, or make it first.` }

            // Written at Full size, whatever the board's Working Size.
            return atFullSize(refs.pipeline, () => {
                const late = bringUpToDate(nodeId)
                if (late) return { success: false, error: late }
                const raw = refs.pipeline.getNodeOutput(nodeId) as Record<string, unknown> | null
                if (!raw) {
                    return { success: false, error: `Node "${nodeId}" has no output to export: the board ran it and it made none. read_output or the board says why.` }
                }
                const empty = raw.type === "empty" ? whyEmpty(context, windowId, nodeId) : null
                if (empty) return { success: false, error: empty }
                if (raw.type !== "image") return { success: false, error: `Node "${nodeId}" output is "${String(raw.type)}", not an image.` }

                const handle = raw.handle as Record<string, unknown> | undefined
                const textureId = handle?.textureId as string | undefined
                if (!textureId) {
                    return { success: false, error: "Image output is not GPU-backed; nothing to export." }
                }

                const ok = exportTexture(textureId, filePath, format ?? "png", quality ?? 90)
                const size = typeof handle?.width === "number" && typeof handle?.height === "number" ? { width: handle.width, height: handle.height } : {}
                return ok
                    ? { success: true, ...size }
                    : { success: false, error: `Failed to write "${filePath}" (encode/write error or unsupported format on this platform).` }
            })
        },

        on(event: string, callback: Function) {
            if (!eventCallbacks.has(event)) {
                eventCallbacks.set(event, new Set())
            }
            eventCallbacks.get(event)!.add(callback)
            return () => {
                eventCallbacks.get(event)?.delete(callback)
            }
        },
    }

    // Push notifications for the pipeline resource, for the context's
    // lifetime.
    refs.pipeline.onStateChange?.(() => emit("pipelineChanged", WINDOW_ID))

    return context
}
