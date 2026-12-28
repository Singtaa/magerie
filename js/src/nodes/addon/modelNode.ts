// A generic image -> image node backed by an on-device model from an addon.
// The addon ships a declarative spec (op + label + model path); this factory
// builds the definition and the built-in executor. No executable code comes
// from the addon. See docs/archive/design/addon-nodes-design.md.
//
// The model runs ONLY when the Run button armed pendingGenerate (the
// genStatus machinery the generation nodes use). Every other execute passes
// the input through or re-emits the cached result for the same input, so
// wiring and upstream slider drags never stall on a seconds-long run.

import type { NodeType } from "../../node-types"
import type { NodeDefinition, GenerationStatus } from "../types"
import type { ExecutionContext, PortOutput } from "../../pipeline"
import { createGPUImageHandle, passThroughGPUHandle, cloneHandle } from "../imageHandles"
import { GENERATE_STATE_KEY, CANCEL_GENERATE_STATE_KEY, notifyGenerationStatus } from "../generationStatus"
import { loadModel, upscaleImageESRGAN, bgRemoveBiRefNet, inpaintImage } from "../../inference"
import { findKnownAddon, resolveAddonModel, getAddonsCacheDir, markAddonUsed } from "./knownAddons"
import type { AddonBakeRGBA, AddonModelNodeConfig, AddonModelOp } from "./types"

/** The `addon:` prefix marks dynamically-registered addon node types. */
export const ADDON_NODE_PREFIX = "addon:"

// Load + compile once per path (CoreML compile takes seconds). Shared by the
// Content-Aware Fill action and the graph node (addon/bundledInpaint.ts).
const modelCache = new Map<string, Promise<number>>()
export function getCachedModel(path: string): Promise<number> {
    let p = modelCache.get(path)
    if (!p) {
        p = loadModel(path)
        modelCache.set(path, p)
        // Don't cache a rejected load forever.
        p.catch(() => modelCache.delete(path))
    }
    return p
}

/** The Omni footer text per model. */
const OP_DESCRIPTION: Record<AddonModelOp, string> = {
    "upscale": "Enlarges the image 4x with an on-device AI model",
    "background-removal": "Cuts the subject out of its background, on-device",
    "inpaint": "Fills a masked area to match its surroundings, on-device",
}

/** Shared by the real node and its placeholder, so a saved instance keeps its
 *  connections across enable/disable. */
/** Named like every image node (port review B8); `formerIds` keeps the ids
 *  before, so a saved wire loads on and a bake hash holds. */
function portsForOp(op: AddonModelOp) {
    const image = { id: "in-image", formerIds: ["in"], name: "Image", type: "image" as const }
    const mask = { id: "in-mask", formerIds: ["mask"], name: "Mask", type: "image" as const }
    const inputs = op === "inpaint" ? [image, mask] : [image]
    return { inputs, outputs: [{ id: "out-image", formerIds: ["out"], name: "Image", type: "image" as const }] }
}

function runButtonLabel(op: AddonModelOp): string {
    if (op === "upscale") return "Upscale"
    if (op === "background-removal") return "Remove Background"
    return "Fill"
}

/** Shared by the real node and its placeholder so an enable/disable swap
 *  keeps the node's size and layout. statusParam "genStatus" opts into the
 *  generation machinery: arm/cancel, the busy / Cancel button, the persistent
 *  error. */
function paramsForOp(op: AddonModelOp) {
    const label = runButtonLabel(op)
    return {
        run: {
            type: "button" as const,
            label,
            description: "Run the on-device model on the connected image",
            buttonLabel: label,
            statusParam: "genStatus",
        },
    }
}

/** The last run's result, tagged with its input identity. Raw RGBA: a PNG
 *  round-trip would colour-shift it. Runtime-only. */
const RESULT_STATE_KEY = "lastResult"

interface CachedModelResult {
    hash: string
    data: Uint8Array
    width: number
    height: number
}

/** The source texture id (plus the mask's for inpaint). An upstream change
 *  mints a new id, which reverts the node to pass-through instead of a stale
 *  result. */
function inputIdentity(o: ReturnType<ExecutionContext["getInput"]>): string {
    if (!o || o.type !== "image") return "none"
    return o.handle.isGPU ? o.handle.textureId : "cpu"
}

/** For an addon that is NOT enabled: same type, ports and label as the real
 *  node, so a saved instance keeps its connections. Hidden from the create
 *  menu; running it says "enable it". The bridge swaps in
 *  `makeAddonModelNode` on enable, upgrading live instances in place. */
export function makeAddonPlaceholderNode(cfg: Pick<AddonModelNodeConfig, "addonId" | "op" | "displayName" | "icon">): NodeDefinition {
    const message = `${cfg.displayName} addon is not enabled. Enable it in Settings > Addons.`
    return {
        type: `${ADDON_NODE_PREFIX}${cfg.addonId}` as unknown as NodeType,
        displayName: cfg.displayName,
        description: `${cfg.displayName} - enable this addon in Settings > Addons to use it.`,
        category: "FILTERS",
        icon: cfg.icon,
        // One picture per run: a model does not follow a video (port review B4).
        capabilities: { followsInput: false },
        placeholder: true,
        ports: portsForOp(cfg.op),
        parameters: paramsForOp(cfg.op),
        getDefaultParams: () => ({}) as never,
        // Wiring stays a free pass-through; the "enable it" message surfaces on Run,
        // as a terminal error status so the button never sticks on busy.
        execute: async (_params, context) => {
            const pending = context.getState<boolean>(GENERATE_STATE_KEY) ?? false
            if (pending) {
                context.setState(GENERATE_STATE_KEY, false)
                notifyGenerationStatus(context.nodeId, "error", message)
                return [{ portId: "out-image", output: { type: "error", message } }]
            }
            const src = context.getInput("in-image")
            if (src && src.type === "image" && context.gpu) {
                const handle = src.handle.isGPU
                    ? passThroughGPUHandle("addon-placeholder", src.handle, context.gpu)
                    : cloneHandle("addon-placeholder", src.handle)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            return [{ portId: "out-image", output: { type: "empty" } }]
        },
        // Stays chain-droppable so a saved baker chain survives disable/enable; a
        // bake fails with the same message.
        imageOp: {
            apply: async () => { throw new Error(message) },
            estimate: () => ({}),
        },
    }
}

export function makeAddonModelNode(cfg: AddonModelNodeConfig): NodeDefinition {
    const prefix = `addon-${cfg.addonId}`
    // Inpaint is the one image+mask op.
    const needsMask = cfg.op === "inpaint"

    async function execute(_params: unknown, context: ExecutionContext): Promise<PortOutput[]> {
        const gpu = context.gpu
        const src = context.getInput("in-image")
        const empty = (): PortOutput[] => [{ portId: "out-image", output: { type: "empty" } }]
        const fail = (m: string): PortOutput[] => [{ portId: "out-image", output: { type: "error", message: m } }]

        if (!src || src.type !== "image" || !gpu) return empty()
        const handle = src.handle

        const maskInput = needsMask ? context.getInput("in-mask") : null
        const hash = needsMask
            ? `${inputIdentity(src)}|${inputIdentity(maskInput)}`
            : inputIdentity(src)

        const passThrough = (): PortOutput[] => [{
            portId: "out-image",
            output: {
                type: "image",
                handle: handle.isGPU
                    ? passThroughGPUHandle(prefix, handle, gpu)
                    : cloneHandle(prefix, handle),
            },
        }]

        // Only a Run press runs the model. Other re-executes (wiring, upstream
        // drags, reopen) re-emit the cached result for these exact inputs or pass
        // through. A changed input invalidates the tag, so a stale result never
        // shows.
        const pending = context.getState<boolean>(GENERATE_STATE_KEY) ?? false
        if (!pending) {
            const cached = context.getState<CachedModelResult>(RESULT_STATE_KEY)
            if (cached && cached.hash === hash) {
                const texId = gpu.createTextureFromRGBA(cached.data, cached.width, cached.height)
                return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle(prefix, texId, cached.width, cached.height) } }]
            }
            return passThrough()
        }

        // Consume the trigger first so a failure never loops the model, and report
        // a terminal status on every exit below so Run never sticks on busy.
        context.setState(GENERATE_STATE_KEY, false)
        const done = (status: GenerationStatus, message?: string): void =>
            notifyGenerationStatus(context.nodeId, status, message)
        const failDone = (m: string): PortOutput[] => { done("error", m); return fail(m) }

        if (!handle.isGPU) return failDone("On-device model needs a GPU image")

        // Resolve the model live so a later download re-points here. A known
        // first-party addon with no model gets an actionable install message
        // instead of a cryptic load failure. Synthetic ids (tests) skip this.
        let modelPath = cfg.modelPath
        let usedInstalledModel = false
        const known = findKnownAddon(cfg.addonId)
        if (known) {
            const resolved = resolveAddonModel(known, getAddonsCacheDir())
            if (!resolved.present || !resolved.path) {
                return failDone(`${known.displayName} model not installed. Get it in Settings > Addons.`)
            }
            modelPath = resolved.path
            usedInstalledModel = resolved.source === "installed"
        }

        // Fill with no mask connected passes the image through, not an error.
        let fillMask: Uint8Array | undefined
        if (needsMask) {
            const m = maskInput
            if (!m || m.type !== "image") { done("idle"); return passThrough() }
            if (!m.handle.isGPU) return failDone("Mask must be a GPU image")
            const mrb = gpu.readbackTexture(m.handle.textureId)
            if (!mrb) return failDone("could not read mask pixels")
            fillMask = toFillMask(mrb, handle.width, handle.height)
        }

        try {
            const modelId = await getCachedModel(modelPath)
            const rb = gpu.readbackTexture(handle.textureId)
            if (!rb) return failDone("could not read input pixels")
            const result = await runOp(cfg.op, modelId, rb, fillMask)
            // Soft cancel: Cancel was pressed mid-run; drop the result.
            if (context.getState<boolean>(CANCEL_GENERATE_STATE_KEY) === true) {
                context.setState(CANCEL_GENERATE_STATE_KEY, false)
                done("idle")
                return passThrough()
            }
            const texId = gpu.createTextureFromRGBA(result.data, result.width, result.height)
            // Bump LRU so a downloaded model in use is not GC-evicted.
            if (usedInstalledModel && known) markAddonUsed(known.id)
            // Raw bytes (already in CPU memory, zero copy) tagged with the input
            // identity; raw RGBA because a PNG round-trip colour-shifts. Runtime-only.
            context.setState(RESULT_STATE_KEY, { hash, data: result.data, width: result.width, height: result.height } satisfies CachedModelResult)
            done("idle")
            return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle(prefix, texId, result.width, result.height) } }]
        } catch (e) {
            return failDone((e as Error).message)
        }
    }

    return {
        type: `${ADDON_NODE_PREFIX}${cfg.addonId}` as unknown as NodeType,
        displayName: cfg.displayName,
        description: OP_DESCRIPTION[cfg.op],
        category: "FILTERS",
        icon: cfg.icon,
        // One picture per run: a model does not follow a video (port review B4).
        capabilities: { followsInput: false },
        // Upscale outputs x4; the returned handle carries the true dims. Ports MUST
        // match makeAddonPlaceholderNode so an enable/disable swap keeps connections.
        ports: portsForOp(cfg.op),
        parameters: paramsForOp(cfg.op),
        getDefaultParams: () => ({}) as never,
        execute,
        // Makes the node Frame-Baker-droppable and per-frame runnable. Inference
        // wants CPU RGBA, so read back here.
        imageOp: {
            apply: async (node, input, ctx) => {
                const rb = ctx.gpu.readbackTexture?.(input.textureId)
                if (!rb) throw new Error(`could not read pixels for ${cfg.displayName}`)
                const result = await runAddonOpForBake(String(node.type), rb)
                if (!result) return null
                const texId = ctx.gpu.createTextureFromRGBA?.(result.data, result.width, result.height)
                return texId ? { textureId: texId } : null
            },
            estimate: () => ({ secondsPerRun: [0.5, 5] }),
        },
    }
}

// White/bright -> fill (255), black/transparent -> keep (0), at the target
// size. Nearest resample keeps the hole edge crisp.
function toFillMask(mask: RGBA, W: number, H: number): Uint8Array {
    const out = new Uint8Array(W * H)
    const mw = mask.width, mh = mask.height
    for (let y = 0; y < H; y++) {
        const sy = mh === H ? y : Math.min(mh - 1, Math.floor((y / H) * mh))
        for (let x = 0; x < W; x++) {
            const sx = mw === W ? x : Math.min(mw - 1, Math.floor((x / W) * mw))
            const i = (sy * mw + sx) * 4
            const lum = 0.299 * mask.data[i] + 0.587 * mask.data[i + 1] + 0.114 * mask.data[i + 2]
            out[y * W + x] = lum >= 128 ? 255 : 0
        }
    }
    return out
}

interface RGBA {
    data: Uint8Array
    width: number
    height: number
}

async function runOp(op: AddonModelOp, modelId: number, src: RGBA, fillMask?: Uint8Array): Promise<RGBA> {
    if (op === "upscale") return upscaleImageESRGAN(modelId, src)
    if (op === "background-removal") return bgRemoveBiRefNet(modelId, src)
    if (op === "inpaint") {
        if (!fillMask) throw new Error("inpaint needs a mask")
        return inpaintImage(modelId, src, fillMask)
    }
    throw new Error(`addon op "${op}" not implemented yet`)
}

/**
 * For an App-side BAKE loop (Frame Baker chains), which may await real
 * inference, unlike a runFilterGraph interior, which cannot park on async I/O.
 *
 * Null when `nodeType` is not an addon model node. Throws an actionable
 * message when the model is not installed. Inpaint has no mask in a chain and
 * passes pixels through.
 */
async function runAddonOpForBake(nodeType: string, src: AddonBakeRGBA): Promise<AddonBakeRGBA | null> {
    if (!nodeType.startsWith(ADDON_NODE_PREFIX)) return null
    const addonId = nodeType.slice(ADDON_NODE_PREFIX.length)
    const known = findKnownAddon(addonId)
    if (!known) throw new Error(`Unknown addon "${addonId}"`)
    if (known.op === "inpaint") return src   // needs a mask; chain context has none
    const resolved = resolveAddonModel(known, getAddonsCacheDir())
    if (!resolved.present || !resolved.path) {
        throw new Error(`${known.displayName} model not installed. Get it in Settings > Addons.`)
    }
    const modelId = await getCachedModel(resolved.path)
    const result = await runOp(known.op, modelId, src)
    if (resolved.source === "installed") markAddonUsed(known.id)
    return result
}
