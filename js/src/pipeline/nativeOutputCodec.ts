// NativeNodePortOutput <-> NodeOutput. Pure: the only engine coupling is the
// renderer2d stash it passes in.

import type { PortType } from "../graph-model"
import type { NativeNodePortOutput } from "../magerie"
import type { VideoCompositionDesc } from "../video"
import type { ImageArrayDesc } from "../image-array"
import type { SignalChannel } from "../signal"
import type {
    CharacterMesh,
    ImageHandle,
    MeshMaterial,
    NodeOutput,
    PathPoint,
    PortOutput,
    TableSheet,
    Renderable,
    Renderer2DMetadata,
} from "./types"

// The port's declared PortType picks the variant. Image dimensions ride a
// valueJson sidecar (0 when absent); a renderer2d closure cannot cross native,
// so it is looked up in the JS-side stash.

function buildImageHandle(textureId: string, width: number, height: number, tiles?: boolean): ImageHandle {
    const handle: ImageHandle = {
        id: textureId,
        width,
        height,
        refCount: 1,
        textureId,
        isGPU: true,
    }
    if (tiles === true) handle.tiles = true
    return handle
}

// One texture of a material bundle in its valueJson. `tiles` only when true.
type MaterialChannel = "albedo" | "normal" | "roughness" | "metallic" | "height"
    | "ao" | "emissive" | "opacity" | "preview"
interface MaterialChannelEntry { id: string; width?: number; height?: number; tiles?: true }

function encodeChannel(h: ImageHandle | undefined): MaterialChannelEntry | undefined {
    if (!h) return undefined
    const entry: MaterialChannelEntry = { id: h.isGPU ? h.textureId : h.id, width: h.width, height: h.height }
    if (h.tiles === true) entry.tiles = true
    return entry
}

function buildImageHandleFromNative(native: NativeNodePortOutput): ImageHandle {
    let width = 0
    let height = 0
    let tiles = false
    if (native.valueJson) {
        try {
            const v = JSON.parse(native.valueJson)
            if (typeof v?.width === "number") width = v.width
            if (typeof v?.height === "number") height = v.height
            tiles = v?.tiles === true
        } catch { /* sidecar dims optional */ }
    }
    return buildImageHandle(native.textureId, width, height, tiles)
}

export function translateNativeOutputToNodeOutput(
    native: NativeNodePortOutput,
    portType: PortType,
    rendererStash?: Map<string, Renderable>,
): NodeOutput {
    if (portType === "image") {
        // A filter fed a video (#1060) carries it on its image port: the
        // descriptor, with no texture. An image's sidecar never has tracks.
        if (!native.textureId && native.valueJson.includes("\"tracks\"")) {
            return translateNativeOutputToNodeOutput(native, "video")
        }
        if (!native.textureId) return { type: "empty" }
        const handle = buildImageHandleFromNative(native)
        const preview = imagePreviewFromSidecar(native.valueJson)
        return preview ? { type: "image", handle, preview } : { type: "image", handle }
    }

    if (portType === "video") {
        // A video is a descriptor with no texture. A texture here is an image
        // wired into a video port (a Subgraph turns image when its clip goes),
        // and its size sidecar would pass for an empty composition.
        if (native.textureId) return { type: "image", handle: buildImageHandleFromNative(native) }
        if (!native.valueJson) return { type: "empty" }
        try {
            return { type: "video", descriptor: JSON.parse(native.valueJson) as VideoCompositionDesc }
        } catch {
            return { type: "error", message: "failed to parse video descriptor valueJson" }
        }
    }

    if (portType === "imageArray") {
        if (!native.valueJson) return { type: "empty" }
        try {
            return { type: "imageArray", descriptor: JSON.parse(native.valueJson) as ImageArrayDesc }
        } catch {
            return { type: "error", message: "failed to parse imageArray descriptor valueJson" }
        }
    }

    if (portType === "signal") {
        if (!native.valueJson) return { type: "empty" }
        try {
            return { type: "signal", channel: JSON.parse(native.valueJson) as SignalChannel }
        } catch {
            return { type: "error", message: "failed to parse signal channel valueJson" }
        }
    }

    if (portType === "path") {
        if (!native.valueJson) return { type: "empty" }
        try {
            const v = JSON.parse(native.valueJson) as { points?: unknown }
            return Array.isArray(v.points) ? { type: "path", points: v.points as PathPoint[] } : { type: "empty" }
        } catch {
            return { type: "error", message: "failed to parse a path's valueJson" }
        }
    }

    if (portType === "table") {
        if (!native.valueJson) return { type: "empty" }
        try {
            const v = JSON.parse(native.valueJson) as { sheets?: unknown }
            return Array.isArray(v.sheets) ? { type: "table", sheets: v.sheets as TableSheet[] } : { type: "empty" }
        } catch {
            return { type: "error", message: "failed to parse a table's valueJson" }
        }
    }

    if (portType === "skeleton") {
        if (native.handleKind !== "mesh" || !native.handleId) return { type: "empty" }
        const skeleton: NodeOutput = { type: "skeleton", handle: native.handleId, bytes: native.byteSize }
        if (!native.valueJson) return skeleton
        try {
            const parsed = JSON.parse(native.valueJson) as { meshes?: Array<{ handle: string; albedos: Array<MaterialChannelEntry | null>; glows?: Array<MaterialChannelEntry | null> }> }
            const meshes = (parsed.meshes ?? []).map(m => ({
                handle: m.handle,
                albedos: decodeSlots(m.albedos),
                ...(m.glows ? { glows: decodeSlots(m.glows) } : {}),
            }))
            return { ...skeleton, meshes }
        } catch {
            return { type: "error", message: "failed to parse a Character's meshes valueJson" }
        }
    }

    if (portType === "effect") {
        if (!native.valueJson) return { type: "empty" }
        try {
            const v = JSON.parse(native.valueJson) as { effect?: unknown; revision?: unknown; textures?: Array<MaterialChannelEntry | null> }
            if (typeof v.effect !== "string" || typeof v.revision !== "number") return { type: "empty" }
            const effect: NodeOutput = { type: "effect", handle: v.effect, revision: v.revision }
            if (!Array.isArray(v.textures)) return effect
            return { ...effect, textures: decodeSlots(v.textures) }
        } catch {
            return { type: "error", message: "failed to parse an effect's valueJson" }
        }
    }

    if (portType === "mesh") {
        if (native.handleKind !== "mesh" || !native.handleId) return { type: "empty" }
        const mesh: NodeOutput = { type: "mesh", handle: native.handleId, bytes: native.byteSize }
        if (!native.valueJson) return mesh
        try {
            const parsed = JSON.parse(native.valueJson) as Partial<Record<MaterialChannel, MaterialChannelEntry>> & { slots?: Array<MaterialChannelEntry | null>; glows?: Array<MaterialChannelEntry | null> }
            const channel = (e: MaterialChannelEntry | undefined | null): ImageHandle | undefined =>
                e ? buildImageHandle(e.id, e.width ?? 0, e.height ?? 0, e.tiles) : undefined
            const withSlots: NodeOutput = {
                ...mesh,
                ...(parsed.slots ? { slotAlbedos: decodeSlots(parsed.slots) } : {}),
                ...(parsed.glows ? { slotGlows: decodeSlots(parsed.glows) } : {}),
            }
            const albedo = native.textureId ? channel(parsed.albedo) : undefined
            if (!albedo) return withSlots
            return {
                ...withSlots,
                material: {
                    albedo, normal: channel(parsed.normal), roughness: channel(parsed.roughness), metallic: channel(parsed.metallic),
                    height: channel(parsed.height), ao: channel(parsed.ao), emissive: channel(parsed.emissive), opacity: channel(parsed.opacity),
                },
            }
        } catch {
            return mesh
        }
    }

    if (portType === "material") {
        if (!native.textureId) return { type: "empty" }
        try {
            const parsed = native.valueJson
                ? JSON.parse(native.valueJson) as Partial<Record<MaterialChannel, MaterialChannelEntry>>
                : null
            const channel = (e: MaterialChannelEntry | undefined): ImageHandle | undefined =>
                e ? buildImageHandle(e.id, e.width ?? 0, e.height ?? 0, e.tiles) : undefined
            const albedo = channel(parsed?.albedo) ?? buildImageHandleFromNative(native)
            const normal = channel(parsed?.normal)
            const roughness = channel(parsed?.roughness)
            const metallic = channel(parsed?.metallic)
            // Absent on an older bundle: undefined shades with the shader defaults.
            const height = channel(parsed?.height)
            const ao = channel(parsed?.ao)
            const emissive = channel(parsed?.emissive)
            const opacity = channel(parsed?.opacity)
            const preview = channel(parsed?.preview)
            return { type: "material", albedo, normal, roughness, metallic, height, ao, emissive, opacity, preview }
        } catch {
            return { type: "material", albedo: buildImageHandleFromNative(native) }
        }
    }

    if (!native.valueJson) {
        if (portType === "any" && native.textureId) {
            return { type: "image", handle: buildImageHandleFromNative(native) }
        }
        return { type: "empty" }
    }

    try {
        const v = JSON.parse(native.valueJson) as unknown
        switch (portType) {
            case "number":
                return { type: "number", value: typeof v === "number" ? v : Number(v) || 0 }
            case "vector2": {
                const o = v as { x?: number; y?: number }
                return { type: "vector2", x: o?.x ?? 0, y: o?.y ?? 0 }
            }
            case "vector3": {
                const o = v as { x?: number; y?: number; z?: number }
                return { type: "vector3", x: o?.x ?? 0, y: o?.y ?? 0, z: o?.z ?? 0 }
            }
            case "vector4": {
                const o = v as { x?: number; y?: number; z?: number; w?: number }
                return { type: "vector4", x: o?.x ?? 0, y: o?.y ?? 0, z: o?.z ?? 0, w: o?.w ?? 0 }
            }
            case "color": {
                const o = v as { r?: number; g?: number; b?: number; a?: number }
                return { type: "color", r: o?.r ?? 0, g: o?.g ?? 0, b: o?.b ?? 0, a: o?.a ?? 1 }
            }
            case "text": {
                if (typeof v === "string") return { type: "text", value: v }
                const o = v as { value?: string; language?: string; bindings?: Record<string, NodeOutput> }
                return { type: "text", value: o?.value ?? "", language: o?.language, bindings: o?.bindings }
            }
            case "any": {
                if (native.textureId) return { type: "image", handle: buildImageHandleFromNative(native) }
                if (typeof v === "number") return { type: "number", value: v }
                if (typeof v === "string") return { type: "text", value: v }
                return { type: "empty" }
            }
            case "renderer2d": {
                const sentinel = v as { __renderer2d?: boolean; stashKey?: string; metadata?: Renderer2DMetadata }
                if (sentinel?.__renderer2d && sentinel.stashKey && rendererStash) {
                    const renderable = rendererStash.get(sentinel.stashKey)
                    if (renderable) return { type: "renderer2d", renderable, metadata: sentinel.metadata }
                }
                return {
                    type: "error",
                    message: "renderer2d closure not in stash (entry not yet populated, or stash unavailable)",
                }
            }
        }
    } catch {
        return { type: "error", message: `failed to parse valueJson for port type "${portType}"` }
    }
    return { type: "empty" }
}

// Texture dimensions go in a valueJson sidecar so the decode can rebuild the
// ImageHandle without a texture-metadata query.

function encodeImageHandleSidecar(h: ImageHandle, preview?: ImageHandle): string {
    const sidecar: { width: number; height: number; tiles?: true; preview?: MaterialChannelEntry } = { width: h.width, height: h.height }
    if (h.tiles === true) sidecar.tiles = true
    if (preview?.isGPU) sidecar.preview = encodeChannel(preview)
    return JSON.stringify(sidecar)
}

/** An image output's board preview, from its sidecar: undefined when none. */
function imagePreviewFromSidecar(valueJson: string): ImageHandle | undefined {
    if (!valueJson.includes("\"preview\"")) return undefined
    try {
        const e = (JSON.parse(valueJson) as { preview?: MaterialChannelEntry }).preview
        return e?.id ? buildImageHandle(e.id, e.width ?? 0, e.height ?? 0, e.tiles) : undefined
    } catch {
        return undefined
    }
}

export function encodeNodeOutputToNative(
    portOutput: PortOutput,
    sourceNodeId?: string,
): NativeNodePortOutput[] {
    const entries = encodeEntries(portOutput, sourceNodeId)
    // The mark rides every entry of the port (#936): the native cache refuses
    // to reuse an entry when any output in it is transient.
    if (portOutput.transient) for (const e of entries) e.transient = true
    return entries
}

function encodeEntries(
    portOutput: PortOutput,
    sourceNodeId?: string,
): NativeNodePortOutput[] {
    const out = portOutput.output
    const primary = encodePrimaryOutput(portOutput, sourceNodeId)
    // A mesh that carries a material holds its textures the same way.
    const bundle: (MeshMaterial & { preview?: ImageHandle }) | undefined =
        out.type === "material" ? out : out.type === "mesh" ? out.material : undefined
    // A further material slot's picture and glow count in sibling entries too.
    const slots: NativeNodePortOutput[] = []
    if (out.type === "mesh") {
        pushPictures(slots, `${portOutput.portId}#slot`, out.slotAlbedos)
        pushPictures(slots, `${portOutput.portId}#glow`, out.slotGlows)
    }
    // An image's board preview holds its texture in a sibling entry, as a material's does.
    if (out.type === "image" && out.preview?.isGPU) {
        const p = out.preview
        slots.push({ portId: `${portOutput.portId}#preview`, textureId: p.textureId, valueJson: "", byteSize: p.width * p.height * 4 })
    }
    // An effect's Texture inputs: each picture holds its reference in a sibling entry.
    if (out.type === "effect") {
        (out.textures ?? []).forEach((h, k) => {
            if (h && h.isGPU) slots.push({ portId: `${portOutput.portId}#texture${k + 1}`, textureId: h.textureId, valueJson: "", byteSize: h.width * h.height * 4 })
        })
    }
    if (out.type === "skeleton") return [primary, ...characterEntries(portOutput.portId, out.meshes ?? [])]
    if (!bundle) return [primary, ...slots]
    return [primary, ...siblingEntries(portOutput.portId, bundle), ...slots]
}

/** A sibling entry for each slot's picture, named `prefix` and the slot. */
function pushPictures(entries: NativeNodePortOutput[], prefix: string, pictures: ReadonlyArray<ImageHandle | undefined> | undefined): void {
    pictures?.forEach((h, slot) => {
        if (h && h.isGPU) entries.push({ portId: `${prefix}${slot}`, textureId: h.textureId, valueJson: "", byteSize: h.width * h.height * 4 })
    })
}

/** The slots' pictures for the JSON, null for a slot with none; undefined when no slot has one. */
function encodeSlots(pictures: ReadonlyArray<ImageHandle | undefined> | undefined): Array<MaterialChannelEntry | null> | undefined {
    return pictures?.some(h => h) ? Array.from(pictures, h => encodeChannel(h) ?? null) : undefined
}

function decodeSlots(entries: ReadonlyArray<MaterialChannelEntry | null>): Array<ImageHandle | undefined> {
    return entries.map(e => (e ? buildImageHandle(e.id, e.width ?? 0, e.height ?? 0, e.tiles) : undefined))
}

/** A Character's meshes, each a sibling entry holding its snapshot reference,
 *  and each slot picture one holding its texture: native eviction releases
 *  exactly what each entry holds. Nothing connects to the #-suffixed ids. */
function characterEntries(portId: string, meshes: ReadonlyArray<CharacterMesh>): NativeNodePortOutput[] {
    const entries: NativeNodePortOutput[] = []
    meshes.forEach((m, i) => {
        entries.push({ portId: `${portId}#mesh${i + 1}`, textureId: "", valueJson: "", handleKind: "mesh", handleId: m.handle, byteSize: 64 })
        pushPictures(entries, `${portId}#mesh${i + 1}slot`, m.albedos)
        pushPictures(entries, `${portId}#mesh${i + 1}glow`, m.glows)
    })
    return entries
}

function siblingEntries(portId: string, out: MeshMaterial & { preview?: ImageHandle }): NativeNodePortOutput[] {
    const portOutput = { portId }

    // Sibling entries for the bundle's OTHER textures: native eviction emits
    // OutputEvicted per entry and the shim releases exactly that textureId, so
    // without them every eviction of a material entry leaked the preview and
    // pinned the normal. Nothing connects to the #-suffixed ids, so only the
    // eviction loop sees them.
    const entries: NativeNodePortOutput[] = []
    if (out.normal && out.normal.isGPU) {
        entries.push({
            portId: `${portOutput.portId}#normal`,
            textureId: out.normal.textureId,
            valueJson: "",
            byteSize: out.normal.width * out.normal.height * 4,
        })
    }
    if (out.roughness && out.roughness.isGPU) {
        entries.push({
            portId: `${portOutput.portId}#roughness`,
            textureId: out.roughness.textureId,
            valueJson: "",
            byteSize: out.roughness.width * out.roughness.height * 4,
        })
    }
    if (out.metallic && out.metallic.isGPU) {
        entries.push({
            portId: `${portOutput.portId}#metallic`,
            textureId: out.metallic.textureId,
            valueJson: "",
            byteSize: out.metallic.width * out.metallic.height * 4,
        })
    }
    for (const [name, h] of [
        ["height", out.height], ["ao", out.ao],
        ["emissive", out.emissive], ["opacity", out.opacity],
    ] as const) {
        if (h && h.isGPU) {
            entries.push({
                portId: `${portOutput.portId}#${name}`,
                textureId: h.textureId,
                valueJson: "",
                byteSize: h.width * h.height * 4,
            })
        }
    }
    if (out.preview && out.preview.isGPU) {
        entries.push({
            portId: `${portOutput.portId}#preview`,
            textureId: out.preview.textureId,
            valueJson: "",
            byteSize: out.preview.width * out.preview.height * 4,
        })
    }
    return entries
}

function encodePrimaryOutput(
    portOutput: PortOutput,
    sourceNodeId?: string,
): NativeNodePortOutput {
    const out = portOutput.output
    switch (out.type) {
        case "image": {
            return {
                portId: portOutput.portId,
                textureId: out.handle.isGPU ? out.handle.textureId : "",
                valueJson: encodeImageHandleSidecar(out.handle, out.preview),
                byteSize: out.handle.width * out.handle.height * 4,
            }
        }
        case "video": {
            const json = JSON.stringify(out.descriptor)
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "imageArray": {
            const json = JSON.stringify(out.descriptor)
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "signal": {
            const json = JSON.stringify(out.channel)
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "path": {
            const json = JSON.stringify({ points: out.points })
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "table": {
            const json = JSON.stringify({ sheets: out.sheets })
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "skeleton": {
            // A Character's meshes ride the JSON; each holds its reference in a sibling entry.
            const meshes = out.meshes?.length ? out.meshes.map(m => ({ handle: m.handle, albedos: encodeSlots(m.albedos) ?? [], glows: encodeSlots(m.glows) })) : undefined
            return { portId: portOutput.portId, textureId: "", valueJson: meshes ? JSON.stringify({ meshes }) : "", handleKind: "mesh", handleId: out.handle, byteSize: out.bytes ?? 1024 }
        }
        case "effect": {
            // The effect is the Effect node's, by id: nothing for the cache to
            // hold; its pictures ride the JSON, each held by a sibling entry.
            const textures = encodeSlots(out.textures)
            const json = JSON.stringify({ effect: out.handle, revision: out.revision, ...(textures ? { textures } : {}) })
            return { portId: portOutput.portId, textureId: "", valueJson: json, byteSize: json.length * 2 }
        }
        case "mesh": {
            // Undefined ones stay out of the JSON.
            const bySlot = { slots: encodeSlots(out.slotAlbedos), glows: encodeSlots(out.slotGlows) }
            const mesh = { portId: portOutput.portId, textureId: "", valueJson: bySlot.slots || bySlot.glows ? JSON.stringify(bySlot) : "", handleKind: "mesh", handleId: out.handle, byteSize: out.bytes ?? 1024 }
            const m = out.material
            if (!m) return mesh
            // The albedo rides the mesh's own entry, as a material's does;
            // each other channel counts in its sibling entry.
            return {
                ...mesh,
                textureId: m.albedo.isGPU ? m.albedo.textureId : "",
                valueJson: JSON.stringify({
                    albedo: encodeChannel(m.albedo), normal: encodeChannel(m.normal), roughness: encodeChannel(m.roughness),
                    metallic: encodeChannel(m.metallic), height: encodeChannel(m.height), ao: encodeChannel(m.ao),
                    emissive: encodeChannel(m.emissive), opacity: encodeChannel(m.opacity), ...bySlot,
                }),
                byteSize: mesh.byteSize + m.albedo.width * m.albedo.height * 4,
            }
        }
        case "material": {
            const bundle: Partial<Record<MaterialChannel, MaterialChannelEntry>> = {
                albedo: encodeChannel(out.albedo),
                normal: encodeChannel(out.normal),
                roughness: encodeChannel(out.roughness),
                metallic: encodeChannel(out.metallic),
                height: encodeChannel(out.height),
                ao: encodeChannel(out.ao),
                emissive: encodeChannel(out.emissive),
                opacity: encodeChannel(out.opacity),
                preview: encodeChannel(out.preview),
            }
            // Albedo only: each other channel counts in its sibling entry.
            return {
                portId: portOutput.portId,
                textureId: out.albedo.isGPU ? out.albedo.textureId : "",
                valueJson: JSON.stringify(bundle),
                byteSize: out.albedo.width * out.albedo.height * 4,
            }
        }
        case "number":
            return { portId: portOutput.portId, textureId: "", valueJson: String(out.value), byteSize: 8 }
        case "vector2":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ x: out.x, y: out.y }), byteSize: 16,
            }
        case "vector3":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ x: out.x, y: out.y, z: out.z }), byteSize: 24,
            }
        case "vector4":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ x: out.x, y: out.y, z: out.z, w: out.w }), byteSize: 32,
            }
        case "color":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ r: out.r, g: out.g, b: out.b, a: out.a }), byteSize: 32,
            }
        case "text":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ value: out.value, language: out.language, bindings: out.bindings }),
                byteSize: out.value.length * 2,
            }
        case "renderer2d": {
            // dispatchExecutor stashes the closure before encoding; only the
            // key crosses native.
            const stashKey = sourceNodeId
                ? `${sourceNodeId}|${portOutput.portId}`
                : portOutput.portId
            return {
                portId: portOutput.portId,
                textureId: "",
                // The metadata is plain JSON, so it crosses here; downstream
                // Renderer2D needs it to honour //@resolution.
                valueJson: JSON.stringify({ __renderer2d: true, stashKey, metadata: out.metadata }),
                byteSize: 64,
            }
        }
        case "empty":
            // A node waiting for an input says which (#1402): native reads the
            // note off the cached answer (Pipeline::GetNodeWaiting).
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: out.waitingFor && out.waitingFor.length > 0 ? JSON.stringify({ waiting: out.waitingFor }) : "",
                byteSize: 0,
            }
        case "error":
            return {
                portId: portOutput.portId, textureId: "",
                valueJson: JSON.stringify({ error: out.message }), byteSize: 0,
            }
    }
}
