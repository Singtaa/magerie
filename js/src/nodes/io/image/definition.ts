// Mutable canvas node: one image, modified by upstream input OR painting.
// The canvas IS the output.
// - Upstream connected (not locked) → pass through; at connection time all
//   layers are replaced with a single blank one (postApply in index.tsx)
// - No upstream + layers            → composite all visible layers
// - No upstream + no layers (legacy) → single paint canvas / snapshot / assetRef
// - Disconnect                       → keeps the current state (via snapshot)
//
// The snapshot is the picture the node SHOWED when its feed went (#885):
// written by each run with a feed, and refreshed from the node's shown
// output on the first run without one, since a cache hit runs nothing and an
// A/B toggle upstream (A runs, B runs, A hits) leaves the last run's B in it.

import type { NodeDefinition } from "../../types"
import { isEmbeddedAssetRef, parseAssetRefString } from "../../../graph-model"
import { TransientError } from "../../../pipeline-core"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { ImageParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle, passThroughGPUHandle, retainAndWrapGPUTexture } from "../../imageHandles"
import { loadAssetImage } from "../../assetImage"
import { subgraphHasTimeDependentNodes } from "../../registry"
import { composeLayers, initializeLayers, LAYER_BLEND_MODE_MAP } from "./layers"
import type { CompositingGPU, Layer } from "./layers"

export const imageNode: NodeDefinition<"image"> = {
    type: "image",
    displayName: "Image",
    searchAliases: ["paint", "painting", "canvas", "layer", "layers", "draw", "drawing", "sketch", "photo", "picture"],
    description: "A canvas to paint on, or an image file to paint over",
    category: "INPUT",
    capabilities: {
        // Not a follower: an image input is pasted onto its canvas, once.
        followsInput: false,
        sizing: { kind: "floor" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        rotates: true,
    },
    isPassThrough: true,
    width: 240,
    height: 240,
    minWidth: 64,
    minHeight: 64,
    // The pixels are the canvas, not params.width/height; Auto-sized nodes
    // downstream inherit this (resolveExplicitSizeFromGraph).
    outputSize(params) {
        const w = params.canvasWidth
        const h = params.canvasHeight
        return typeof w === "number" && typeof h === "number" && w > 0 && h > 0 ? { width: w, height: h } : null
    },
    paramsVersion: 3,

    migrateParams(fromVersion: number, params: Record<string, unknown>) {
        if (fromVersion < 2) {
            params.locked = false
        }
        // Additive fields with a default (layers, historyEpoch) need no version
        // bump: the { ...defaults, ...saved } merge handles them
        // (js/src/nodes/README.md).
        return params
    },

    // For an agent: how the layer stack reads and changes (search_nodes).
    agentSurface: {
        params: {
            layers: {
                type: "array",
                label: "Layers",
                description: "The layer stack, bottom first: { id, name, visible, opacity (0 to 1), blendMode, locked, alphaLock, " +
                    "clippingMask, filterNodeId? }. Read it here; change it with graph_action layerAction { nodeId, op } (in a run, " +
                    "node.layer(op)), the board's own layer actions, so each edit is one step in the node's History: select, add, " +
                    "duplicate, delete, reorder, rename, toggleVisible, toggleLocked, toggleAlphaLock, toggleClippingMask, setOpacity, " +
                    "setBlendMode, setFilter, mergeDown. setParams takes layers only as they are. Blend modes: " +
                    Object.keys(LAYER_BLEND_MODE_MAP).join(", ") + ".",
            },
        },
    },

    ports: {
        inputs: [
            { id: "in-image", name: "Image", type: "image" },
        ],
        outputs: [
            { id: "out-image", name: "Image", type: "image" },
        ],
    },

    parameters: {
        assetRef: {
            type: "image",
            label: "Image",
            description: "Image asset or file path",
            default: "",
            accept: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".tiff", ".bmp"],
        },
        canvasWidth: {
            type: "number",
            label: "Width",
            description: "Canvas width (when no image loaded)",
            default: 1024,
            min: 1,
            max: 8192,
        },
        canvasHeight: {
            type: "number",
            label: "Height",
            description: "Canvas height (when no image loaded)",
            default: 1024,
            min: 1,
            max: 8192,
        },
    },

    getDefaultParams(): ImageParams {
        const init = initializeLayers()
        return {
            assetRef: "",
            canvasWidth: 1024,
            canvasHeight: 1024,
            layers: init.layers,
            activeLayerId: init.activeLayerId,
            historyEpoch: 0,
        }
    },

    getExportablePortInfo() {
        return { inputPortId: "in-image", outputPortId: "out-image", portType: "image" }
    },

    async execute(
        params: ImageParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        if (!params.locked) {
            const upstream = context.getInput("in-image")
            if (upstream && upstream.type === "image") {
                return executeWithUpstream(params, context, upstream)
            }
        }

        // No upstream (or locked).
        keepShownPicture(context)
        if (params.layers && params.layers.length > 0 && context.gpu) {
            return await executeWithLayers(params, context)
        }

        return executeLegacySingleLayer(params, context)
    },

    getInstanceSharedState(sourceNode, getSourceState) {
        const shared: Record<string, unknown> = {}

        // `snapshotTextureId` and `lastUpstreamTextureId` are deliberately NOT
        // propagated: the instance's own `executeWithUpstream` owns their refcounts.
        // This path writes a plain `setNodeInstanceState` with no retain, so the
        // later release (there, or in `releaseNonPreservableTextures`) drains the
        // source texture one extra ref per instance and frees its output
        // mid-display.
        const coreKeys = [
            "paintCanvasTextureId",
            "canvasDataAssetId",
        ]
        for (const key of coreKeys) {
            const val = getSourceState(key)
            if (val !== undefined) shared[key] = val
        }

        const params = sourceNode.params as ImageParams | undefined
        if (params?.layers) {
            for (const layer of params.layers) {
                const layerKeys = [
                    `paintCanvasTextureId:${layer.id}`,
                    `canvasDataAssetId:${layer.id}`,
                    `filteredTextureId:${layer.id}`,
                    `filterGraph:${layer.id}`,
                ]
                for (const key of layerKeys) {
                    const val = getSourceState(key)
                    if (val !== undefined) shared[key] = val
                }
            }
        }

        return shared
    },
}

/** On the first run without a feed: what the node showed becomes the kept
 *  picture. `lastUpstreamTextureId` marks a node that ran with a feed. */
function keepShownPicture(context: ExecutionContext): void {
    if (context.getState<string>("lastUpstreamTextureId") === undefined) return
    context.setState("lastUpstreamTextureId", undefined)
    const shown = context.getShownOutput?.("out-image")
    if (!context.gpu || shown?.type !== "image" || !shown.handle.isGPU) return
    keepImagePicture({ get: k => context.getState(k), set: (k, v) => context.setState(k, v) }, context.gpu, shown.handle.textureId)
}

/** A Subgraph's input proxy on entry (#885): `textureId` (what the board's
 *  pass fed it) becomes its kept picture. Its bottom layer bootstraps from
 *  the kept picture once, so an earlier visit's bootstrap goes too, but only
 *  while it is untouched (still the picture that visit was seeded with):
 *  paint, or a layer loaded from the file, stays. */
export function seedFedImagePicture(
    params: Pick<ImageParams, "layers"> | undefined,
    state: { get: (key: string) => unknown; set: (key: string, value: unknown) => void },
    gpu: Pick<NonNullable<ExecutionContext["gpu"]>, "hasTexture" | "retainTexture" | "releaseTexture">,
    textureId: string,
): void {
    if (!gpu.hasTexture(textureId)) return
    const seeded = state.get("enteredFeedTextureId") as string | undefined
    keepImagePicture(state, gpu, textureId)
    const bottom = params?.layers?.[0]?.id
    if (bottom && seeded && seeded !== textureId && state.get(`paintCanvasTextureId:${bottom}`) === seeded) {
        state.set(`paintCanvasTextureId:${bottom}`, undefined)
    }
    state.set("enteredFeedTextureId", textureId)
    // The seed is the shown picture now: no refresh from a bare-id entry.
    state.set("lastUpstreamTextureId", undefined)
}

/** Makes `textureId` the picture an Image node keeps once its feed is gone
 *  (its snapshot), with its own retain. */
function keepImagePicture(
    state: { get: (key: string) => unknown; set: (key: string, value: unknown) => void },
    gpu: Pick<NonNullable<ExecutionContext["gpu"]>, "hasTexture" | "retainTexture" | "releaseTexture">,
    textureId: string,
): void {
    if (!gpu.hasTexture(textureId)) return
    const old = state.get("snapshotTextureId") as string | undefined
    if (old === textureId) return
    gpu.retainTexture(textureId)
    if (old) gpu.releaseTexture(old)
    state.set("snapshotTextureId", textureId)
}

function executeWithUpstream(
    params: ImageParams,
    context: ExecutionContext,
    upstream: { type: "image"; handle: import("../../../pipeline").ImageHandle },
): PortOutput[] {
    const paintCanvasId = context.getState<string>("paintCanvasTextureId")
    const upstreamHandle = upstream.handle

    if (upstreamHandle.isGPU) {
        const upstreamTextureId = upstreamHandle.textureId
        const lastUpstreamId = context.getState<string>("lastUpstreamTextureId")

        if (paintCanvasId && lastUpstreamId === upstreamTextureId) {
            if (context.gpu?.hasTexture(paintCanvasId)) {
                const size = context.gpu.getTextureSize(paintCanvasId)
                if (size) {
                    const handle = retainAndWrapGPUTexture("imgIn", paintCanvasId, size.width, size.height, context.gpu)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
        }

        if (paintCanvasId) {
            context.setState("paintCanvasTextureId", undefined)
        }
        context.setState("lastUpstreamTextureId", upstreamTextureId)

        if (context.gpu?.hasTexture(upstreamTextureId)) {
            // A refcounted reference survives upstream disconnect; no producer mutates
            // upstream textures in place, so it is as good as a content copy.
            const oldSnapshot = context.getState<string>("snapshotTextureId")
            if (oldSnapshot) context.gpu.releaseTexture(oldSnapshot)
            context.gpu.retainTexture(upstreamTextureId)
            context.setState("snapshotTextureId", upstreamTextureId)

            // Our cache entry owns its own refcount, so eviction on either side is safe.
            const handle = passThroughGPUHandle("imgIn", upstreamHandle, context.gpu)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    } else {
        // CPU upstream: clone rather than share ownership of the upstream handle.
        const handle = cloneHandle("imgIn", upstreamHandle)
        return [{ portId: "out-image", output: { type: "image", handle } }]
    }

    return [{ portId: "out-image", output: { type: "error", message: "Failed to create owned copy of upstream image" } }]
}

/** Why pixels a node starts from are missing (#935): the node's error, and a
 *  refused stroke's. Nothing replaces them; a reopen, or any re-run, reads again. */
export function unreadMessage(what: string, inDocument = true): string {
    return `Could not read ${what}.${inDocument ? " It is still in the document." : ""} Reopen to try again.`
}

/** `saved layer "A"`, or `saved layers "A", "B"`. */
export function savedLayersPhrase(names: readonly string[]): string {
    return names.length === 1 ? `saved layer "${names[0]}"` : `saved layers ${names.map(n => `"${n}"`).join(", ")}`
}

/** A staged saved layer, read: its texture is the layer, stamped clean (it IS
 *  the stored pixels, so a save skips it until painted; the bake's
 *  isStampedClean reads the bare id), and the stash goes. Only a read that
 *  worked consumes the stash (#935). */
export function adoptSavedLayer(set: (key: string, value: unknown) => void, layerId: string, textureId: string): void {
    set(`paintCanvasTextureId:${layerId}`, textureId)
    set(`cleanCanvasTextureId:${layerId}`, textureId)
    set(`canvasDataAssetId:${layerId}`, undefined)
}

async function executeWithLayers(
    params: ImageParams,
    context: ExecutionContext,
): Promise<PortOutput[]> {
    const gpu = context.gpu!
    const layers = params.layers!
    const w = params.canvasWidth || 1024
    const h = params.canvasHeight || 1024

    // After a doc load the layer textures don't exist yet (restoreCanvasData
    // stashed the asset refs). Decode them all up front, off the frame budget,
    // and stash the ids in instance state so getTexture / composeLayers below hit
    // the cache. Awaiting parks the node on the pipeline's pending-promise path.
    const unread: string[] = []
    for (const layer of layers) {
        const existing = context.getState<string>(`paintCanvasTextureId:${layer.id}`)
        if (existing && gpu.hasTexture(existing)) continue
        const assetId = context.getState<string>(`canvasDataAssetId:${layer.id}`)
        if (!assetId) continue
        const loaded = await loadAssetImage(gpu, context, assetId)
        if (!loaded) {
            // Keep the stash (#935): without it the bottom layer bootstraps
            // white below, and the next save writes that over the saved art.
            unread.push(layer.name)
            continue
        }
        adoptSavedLayer((k, v) => context.setState(k, v), layer.id, loaded.textureId)
    }
    // Thrown: the node shows why, nothing is cached, and the engine asks
    // again on the read-retry waits (#947), so the art comes back on its own.
    if (unread.length > 0) throw new TransientError(unreadMessage(savedLayersPhrase(unread)))

    // A pure cache read: the pre-pass above already decoded every saved layer.
    const getTexture = (layerId: string): string | undefined => {
        const existing = context.getState<string>(`paintCanvasTextureId:${layerId}`)
        if (existing && gpu.hasTexture(existing)) return existing
        return undefined
    }

    // Bottom-layer bootstrap: initialize Layer 1 with white (or `assetRef`) on
    // first execute, so an unpainted node reads white AND lowering Layer 1's
    // opacity fades white-plus-strokes together rather than strokes against an
    // immortal background. The texture becomes the layer's
    // `paintCanvasTextureId`, which the native paint canvas takes as its initial
    // pixels on first paint.
    if (layers.length > 0) {
        const bottomLayer = layers[0]
        const existingTex = context.getState<string>(`paintCanvasTextureId:${bottomLayer.id}`)
        const existingAssetId = context.getState<string>(`canvasDataAssetId:${bottomLayer.id}`)
        const isCached = (existingTex && gpu.hasTexture(existingTex)) || !!existingAssetId
        if (!isCached) {
            let bootstrap: { textureId: string; width: number; height: number } | null | undefined
            let fromEmbeddedRef = false
            // Snapshot-on-disconnect: promote the last upstream texture
            // (`snapshotTextureId`, stashed by `executeWithUpstream`) to the bottom
            // layer, so pulling the wire keeps the content instead of a blank layer. Both
            // the pipeline composite and the native session read this key.
            const snapshotId = context.getState<string>("snapshotTextureId")
            if (snapshotId && gpu.hasTexture(snapshotId)) {
                const size = gpu.getTextureSize(snapshotId)
                if (size) {
                    bootstrap = { textureId: snapshotId, width: size.width, height: size.height }
                }
            }
            if (!bootstrap && params.assetRef) {
                if (isEmbeddedAssetRef(params.assetRef)) {
                    // Deduped against any layer/control decode of the same asset.
                    bootstrap = await loadAssetImage(gpu, context, params.assetRef)
                    fromEmbeddedRef = !!bootstrap
                    // Not white in its place: the save would keep that as the layer (#935).
                    if (!bootstrap) throw new TransientError(unreadMessage("the imported picture"))
                } else if (params.assetRef.startsWith("msl:")) {
                    // MAL refs (cross-doc): no sync resolver here. The user paints or imports
                    // via the image control.
                } else {
                    const pathToLoad = context.resolveAssetPath?.(params.assetRef) ?? params.assetRef
                    bootstrap = gpu.loadImageFromFile(pathToLoad)
                    if (!bootstrap) throw new TransientError(unreadMessage("the imported picture", false))
                }
            }
            if (!bootstrap) {
                const whiteTex = gpu.createBlankTexture(w, h, 1, 1, 1, 1)
                if (whiteTex) bootstrap = { textureId: whiteTex, width: w, height: h }
            }
            if (bootstrap) {
                // The layer takes over the reference it is handed: a load's or the
                // blank's own. The snapshot's belongs to `snapshotTextureId`, so the
                // layer gets a second one.
                if (bootstrap.textureId === snapshotId) gpu.retainTexture(snapshotId)
                context.setState(`paintCanvasTextureId:${bottomLayer.id}`, bootstrap.textureId)
                // While the layer still shows this decode, its pixels ARE the
                // import's: the save stores the layer as that blob, not a
                // re-encode of the same picture (paintPersistence, bakeLayer).
                context.setState(`layerSource:${bottomLayer.id}`,
                    fromEmbeddedRef ? { textureId: bootstrap.textureId, assetRef: params.assetRef } : undefined)
            }
        }
    }

    // Filters run async (a subgraph pipeline), so precompute them before the
    // synchronous composeLayers.
    //
    // Cache: skip when input and filter graph are unchanged, so a filter under a
    // time-dependent upstream does not re-run every tick. Compare the graph BY
    // VALUE: native holds instance state as JSON and re-parses it per read, so
    // identity never matches.
    const filteredTextures = new Map<string, string>()
    for (const layer of layers) {
        if (!layer.filterNodeId) continue
        const filterGraph = context.getState<{
            nodes: Array<{ id: string; type: string; label: string; params: Record<string, unknown> }>
            connections: Array<{ fromNodeId: string; fromPortId: string; toNodeId: string; toPortId: string }>
        }>(`filterGraph:${layer.id}`)
        const rawTex = getTexture(layer.id)
        if (!filterGraph) continue
        // An unpainted layer gets a blank canvas: generative filters still show,
        // and blur produces blank from blank.
        let rawTexToUse = rawTex
        let createdBlank = false
        if (!rawTexToUse) {
            rawTexToUse = gpu.createBlankTexture(w, h, 0, 0, 0, 0)
            createdBlank = true
        }

        // Blank layers key on "<blank WxH>" so a freshly allocated blank does not
        // miss every tick (the size, because a resize changes the blank without a new
        // id or paintVersion).
        //
        // paintVersion is in the key because native strokes mutate the layer texture
        // IN PLACE (stable id), so `rawTex` alone would freeze the filtered result.
        // It bumps once per committed stroke, so playback still hits.
        //
        // Animated filters change output every tick from a stable input, so during
        // playback `time` joins the key, or the filter freezes.
        const animated = context.isPlaying
            && subgraphHasTimeDependentNodes(filterGraph.nodes)
        const inputKey = `${rawTex ?? `<blank ${w}x${h}>`}#${params.paintVersion ?? 0}`
            + (animated ? `#t${context.time ?? 0}` : "")
        // `graph` is the sidecar the filter runs from (layerFilterSync reads it to
        // tell a filter change from a catch-up); `filterGraphId` is the native child
        // graph runChildImageGraph runs.
        const graph = JSON.stringify(filterGraph)
        const graphId = context.getState<string>(`filterGraphId:${layer.id}`) ?? ""
        const cachedMeta = context.getState<{ inputKey: string; graph: string; graphId: string }>(
            `filterCacheMeta:${layer.id}`
        )
        const cachedTexId = context.getState<string>(`filteredTextureId:${layer.id}`)
        if (cachedMeta &&
            cachedTexId &&
            cachedMeta.inputKey === inputKey &&
            cachedMeta.graph === graph &&
            cachedMeta.graphId === graphId &&
            gpu.hasTexture(cachedTexId)) {
            // The state-held creation ref (filteredTextureId:<id>, below) keeps the
            // texture alive and composeLayers does not consume inputs, so a hit takes NO
            // extra ref. A retain here would leak one ref per execute.
            filteredTextures.set(layer.id, cachedTexId)
            if (createdBlank) gpu.releaseTexture(rawTexToUse)
            continue
        }

        try {
            const filtered = executeFilterSubgraph(layer.id, rawTexToUse, w, h, context)
            if (filtered) {
                // Resize/crop inside a filter can change the size.
                const filteredSize = gpu.getTextureSize(filtered)
                if (filteredSize && (filteredSize.width !== w || filteredSize.height !== h)
                    && gpu.resizeTexture) {
                    const resized = gpu.resizeTexture(filtered, w, h)
                    if (resized) {
                        gpu.releaseTexture(filtered)
                        filteredTextures.set(layer.id, resized)
                    } else {
                        filteredTextures.set(layer.id, filtered)
                    }
                } else {
                    filteredTextures.set(layer.id, filtered)
                }
                context.setState(`filterCacheMeta:${layer.id}`, { inputKey, graph, graphId })
            }
        } catch (e) {
            console.warn(`[Image] filter execution failed for layer "${layer.id}":`, e)
        }
        if (createdBlank) gpu.releaseTexture(rawTexToUse)
    }

    const getTextureWithFilter = (layerId: string): string | undefined => {
        return filteredTextures.get(layerId) ?? getTexture(layerId)
    }

    const compositingGpu: CompositingGPU = {
        createBlankTexture: (tw, th, r, g, b, a) => gpu.createBlankTexture(tw, th, r, g, b, a),
        blendTextures: (baseId, topId, blendMode, opacity) => gpu.blendTextures(baseId, topId, blendMode, opacity),
        blendTexturesMasked: (baseId, topId, maskId, blendMode, opacity, maskMode) => {
            return gpu.blendTexturesMasked(baseId, topId, maskId, blendMode, opacity, maskMode)
        },
        blendTexturesRegion: (destId, baseId, topId, blendMode, opacity, x, y, w, h) => {
            gpu.blendTexturesRegion(destId, baseId, topId, blendMode, opacity, x, y, w, h)
        },
        releaseTexture: (texId) => gpu.releaseTexture(texId),
        retainTexture: (texId) => gpu.retainTexture(texId),
        hasTexture: (texId) => gpu.hasTexture(texId),
        getTextureSize: (texId) => gpu.getTextureSize(texId),
        compositeLayers: (entries, w, h) => gpu.compositeLayers(entries, w, h),
    }

    // A guide layer (the UV Layout) shows on the board, from the paint
    // canvas's own composite, and stays out of the output as if hidden.
    const outputLayers = layers.map(l => l.guide ? { ...l, visible: false } : l)
    const compositedId = composeLayers(outputLayers, getTextureWithFilter, compositingGpu, w, h)

    // Cached in instance state so painting can read them synchronously
    // mid-stroke. Release the previous entry first.
    for (const [layerId, texId] of filteredTextures) {
        const prev = context.getState<string>(`filteredTextureId:${layerId}`)
        if (prev && prev !== texId) gpu.releaseTexture(prev)
        context.setState(`filteredTextureId:${layerId}`, texId)
    }
    for (const layer of layers) {
        if (!layer.filterNodeId && !filteredTextures.has(layer.id)) {
            const stale = context.getState<string>(`filteredTextureId:${layer.id}`)
            if (stale) {
                gpu.releaseTexture(stale)
                context.setState(`filteredTextureId:${layer.id}`, undefined)
            }
            // So a re-added filter starts with a fresh cache.
            context.setState(`filterCacheMeta:${layer.id}`, undefined)
        }
    }

    if (compositedId) {
        const size = gpu.getTextureSize(compositedId)
        if (size) {
            const handle = createGPUImageHandle("imgIn", compositedId, size.width, size.height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    }

    const texId = gpu.createBlankTexture(w, h, 1, 1, 1, 1)
    const handle = createGPUImageHandle("imgIn", texId, w, h)
    return [{ portId: "out-image", output: { type: "image", handle } }]
}

async function executeLegacySingleLayer(
    params: ImageParams,
    context: ExecutionContext,
): Promise<PortOutput[]> {
    const paintCanvasId = context.getState<string>("paintCanvasTextureId")

    if (paintCanvasId && context.gpu?.hasTexture(paintCanvasId)) {
        const size = context.gpu.getTextureSize(paintCanvasId)
        if (size) {
            const handle = retainAndWrapGPUTexture("imgIn", paintCanvasId, size.width, size.height, context.gpu)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    }

    const snapshotId = context.getState<string>("snapshotTextureId")
    if (snapshotId && context.gpu?.hasTexture(snapshotId)) {
        const size = context.gpu.getTextureSize(snapshotId)
        if (size) {
            const handle = retainAndWrapGPUTexture("imgIn", snapshotId, size.width, size.height, context.gpu)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    }

    // Restore the saved canvas: restoreCanvasData stashed the asset ref
    // ("assets/canvas-<nodeId>.png"); upload its bytes straight to a texture.
    const canvasDataAssetId = context.getState<string>("canvasDataAssetId")
    if (canvasDataAssetId && context.gpu) {
        const loaded = await loadAssetImage(context.gpu, context, canvasDataAssetId)
        // Stash kept and thrown, as for layers (#935, #947).
        if (!loaded) throw new TransientError(unreadMessage("the saved canvas"))
        context.setState("paintCanvasTextureId", loaded.textureId)
        // Clean baseline for idempotent save, as for layers above.
        context.setState("cleanCanvasTextureId", loaded.textureId)
        context.setState("canvasDataAssetId", undefined)
        const handle = retainAndWrapGPUTexture("imgIn", loaded.textureId, loaded.width, loaded.height, context.gpu)
        return [{ portId: "out-image", output: { type: "image", handle } }]
    }

    const { assetRef } = params

    if (!assetRef) {
        const w = params.canvasWidth || 1024
        const h = params.canvasHeight || 1024
        if (context.gpu) {
            const texId = context.gpu.createBlankTexture(w, h, 1, 1, 1, 1)
            if (texId) {
                const handle = createGPUImageHandle("imgIn", texId, w, h)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
        }
        const handle = createCPUImageHandle("imgIn", w, h)
        if (handle.data) {
            handle.data.fill(255)
        }
        return [{ portId: "out-image", output: { type: "image", handle } }]
    }

    // `assetRef` flavours:
    //   - "assets/<id>": embedded; read and decoded on a worker
    //     (loadAssetImage), no temp-file round-trip.
    //   - "mal:<id>" / raw path: context.resolveAssetPath gives a disk path,
    //     then loadImageFromFile.
    if (context.gpu) {
        let result: { textureId: string; width: number; height: number } | null | undefined
        let path: string | null = null
        if (isEmbeddedAssetRef(assetRef)) {
            result = await loadAssetImage(context.gpu, context, assetRef)
        } else {
            path = diskPathOf(context, assetRef)
            result = context.gpu.loadImageFromFile(path ?? assetRef)
        }
        if (result) {
            const handle = createGPUImageHandle("imgIn", result.textureId, result.width, result.height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
        // Nothing at the path: the failure names it, where "Failed to load
        // image" sent the reader to stderr (#1364). Still a failure for now:
        // a drive mounted or a sync landing brings the file (#936).
        if (path !== null && !magerie.fs.exists(path)) {
            return [{ portId: "out-image", output: { type: "error", message: `No file at ${path}` }, transient: true }]
        }
    }

    // CPU fallback. With a GPU, reaching here means the load failed: a failure
    // for now (#936) when the ref names something, so the error is asked again.
    const data = context.readAsset(assetRef)
    if (!data) {
        const out: PortOutput = {
            portId: "out-image",
            output: { type: "error", message: `Failed to load image: ${assetRef}` },
        }
        if (context.gpu && namesSomething(context, assetRef)) out.transient = true
        return [out]
    }

    const { width, height } = context.outputSize
    const handle = createCPUImageHandle("imgIn", width, height)
    if (handle.data) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4
                const isLight = ((x >> 4) + (y >> 4)) % 2 === 0
                const gray = isLight ? 200 : 150
                handle.data[i] = gray
                handle.data[i + 1] = gray
                handle.data[i + 2] = gray
                handle.data[i + 3] = 255
            }
        }
    }

    // The checkerboard stands in for bytes the GPU would not decode (#936).
    const out: PortOutput = { portId: "out-image", output: { type: "image", handle } }
    if (context.gpu) out.transient = true
    return [out]
}

/** The disk path a raw path or a library ref reads from; null for an
 *  embedded asset or a library item the resolver cannot place. */
function diskPathOf(context: ExecutionContext, assetRef: string): string | null {
    const resolved = context.resolveAssetPath?.(assetRef)
    if (resolved) return resolved
    return parseAssetRefString(assetRef)?.kind === "external" ? assetRef : null
}

/** A failed read of `assetRef` is a failure for now, not an answer (#936), when
 *  the ref names something: an embedded asset the document lists, a path, or a
 *  library item the resolver can place. */
function namesSomething(context: ExecutionContext, assetRef: string): boolean {
    const ref = parseAssetRefString(assetRef)
    if (!ref) return false
    if (ref.kind === "embedded") return !!context.locateAsset?.(assetRef)
    if (ref.kind === "external") return true
    return !!context.resolveAssetPath?.(assetRef)
}

/**
 * Runs a layer's filter graph (1 image in, 1 out) on the native scheduler.
 * The graph is the child GraphCore the shadow already mirrors;
 * `useGraphPipelineSync` pushes its native id as `filterGraphId:<layerId>`.
 * The input lands on the filter's exported image input (a pure generator
 * ignores it).
 *
 * Returns the texture RETAINED once for this caller (the bookkeeping in
 * `executeWithLayers` owns and releases it), or undefined when the graph is
 * not mirrored or produced nothing.
 */
function executeFilterSubgraph(
    layerId: string,
    inputTextureId: string,
    width: number,
    height: number,
    parentContext: ExecutionContext,
): string | undefined {
    if (!parentContext.gpu || !parentContext.runChildImageGraph) return undefined
    const childGraphId = parentContext.getState<string>(`filterGraphId:${layerId}`)
    if (!childGraphId) return undefined
    return parentContext.runChildImageGraph(childGraphId, inputTextureId, width, height)
}
