// The bytes /share needs for a publish: a cover PNG, and a NodePackage
// bundle when "Allow fork" is on.
//
// In app/, not share/: node-graph imports share/, so share -> node-graph (for
// the brush cover) would be a cycle check-module-dag.mjs rejects.

import type { Connection, GraphNode } from "../graph-model"
import type { BrushNodeParams } from "../node-types"
import { hydrateBrushNodeFromConnections } from "../brush-library"
import { renderBrushCover } from "../node-graph"
import { packageFromNodes } from "../document"
import type { PackagedAssetRef, NodePackage } from "../document"
import type { PublicationKind } from "../share"
import { uploadBlob } from "../share"
import type { BakeDeps, BakeResult } from "./types"

/**
 * px. The /share item page shows the cover in a ~552 CSS px square (~1104
 * device px on retina), so the picker's 128 arrived blurry. A white stroke on
 * flat black compresses well, so 1024 is cheap. Image covers come from the
 * node's output at full resolution instead.
 */
export const BRUSH_COVER_SIZE = 1024

function toBytes(encoded: Uint8Array | ArrayBuffer | null | undefined): Uint8Array | null {
    if (!encoded) return null
    const bytes = encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded)
    return bytes.byteLength > 0 ? bytes : null
}

/**
 * Only DOCUMENT assets publish, which always take the live render path. MAL's
 * baked thumbnails are ink-on-paper and would need normalizing if library
 * brushes ever become publishable.
 */
export function bakeCover(
    kind: PublicationKind,
    nodeId: string,
    deps: BakeDeps,
): BakeResult {
    if (!deps.gpu) return { ok: false, error: "GPU unavailable" }

    const node = deps.nodes.find(n => n.id === nodeId)
    if (!node) return { ok: false, error: "Asset is no longer on the board" }

    let textureId: string | undefined
    // Rendered here, so released once encoded.
    let owned: string | undefined

    if (kind === "brush") {
        if (deps.resolveBrushThumbnailTexture) {
            textureId = deps.resolveBrushThumbnailTexture(nodeId, node)
        } else {
            textureId = owned = defaultBrushThumbnail(node, deps)
        }
        if (!textureId) {
            return { ok: false, error: "Could not render a preview stroke for this brush" }
        }
    } else if (kind === "image") {
        // Board nodes register the port id unprefixed or prefixed with the node id.
        textureId = deps.getPipelineOutputTextureId(nodeId, "out-image")
            ?? deps.getPipelineOutputTextureId(nodeId, `${nodeId}-out-image`)
        if (!textureId) {
            return { ok: false, error: "This image has no output yet" }
        }
    } else {
        return { ok: false, error: `Cannot publish a ${kind} yet` }
    }

    const bytes = toBytes(deps.gpu.encodeTextureToPng(textureId))
    if (owned) magerie.gpu?.releaseTexture(owned)
    if (!bytes) return { ok: false, error: "Could not encode the cover image" }
    return { ok: true, cover: bytes }
}

/**
 * As the Brush node renders its preview: the brush's REAL colour on white
 * paper. NOT the picker's renderer, whose white-on-black stroke is a
 * luminanceAsAlpha mask, not a picture.
 */
function defaultBrushThumbnail(node: GraphNode, deps: BakeDeps): string | undefined {
    const gpu = typeof magerie !== "undefined" ? magerie.gpu : undefined
    if (!gpu) return undefined

    const params = node.params as unknown as BrushNodeParams
    if (!params) return undefined

    // Shape AND grain from the wired Image nodes, as the live brush does.
    const settings = hydrateBrushNodeFromConnections(
        node.id,
        params,
        deps.connections,
        (fromNodeId) => deps.getPipelineOutputTextureId(fromNodeId, "out-image"),
    )

    // The author's recorded stroke, the one the node replays.
    const stroke = params?.previewStroke
    const recorded = stroke && stroke.points && stroke.points.length >= 2
        ? {
            points: stroke.points,
            sizeRatio: stroke.sizeRatio,
            opacity: stroke.opacity ?? 1,
            strokeId: stroke.strokeId,
        }
        : undefined

    return renderBrushCover(gpu as never, settings, BRUSH_COVER_SIZE, recorded) ?? undefined
}

/**
 * One hop upstream: a brush without the Image nodes feeding in-shape /
 * in-grain looks like a broken download.
 */
export async function bakeBundle(
    nodeId: string,
    deps: BakeDeps,
): Promise<{ ok: true; bundle: Uint8Array } | { ok: false; error: string }> {
    const node = deps.nodes.find(n => n.id === nodeId)
    if (!node) return { ok: false, error: "Asset is no longer on the board" }

    const ids = new Set<string>([nodeId])
    for (const c of deps.connections) {
        if (c.toNodeId === nodeId) ids.add(c.fromNodeId)
    }

    try {
        const pkg = packageFromNodes({
            nodes: deps.nodes as GraphNode[],
            connections: deps.connections as Connection[],
            selectedNodeIds: ids,
            label: node.label,
        })
        const withAssets = await attachAssets(pkg, deps)
        if (!withAssets.ok) return withAssets
        return { ok: true, bundle: encodeUtf8(JSON.stringify(withAssets.pkg)) }
    } catch (err) {
        return { ok: false, error: `Could not package the asset: ${String(err)}` }
    }
}

/**
 * Uploads every texture the package references and points the params at them:
 * an `assetRef` is a handle into the author's own BlobStore and resolves to
 * nothing elsewhere, so the recipient got a wired brush with blank textures.
 *
 * Not /v1/assets: that is the EPHEMERAL bucket, "do NOT put published content
 * here". This goes to the SHARE bucket. Awaited: the api
 * rejects a publication whose blobs are not stored yet (MISSING_BLOBS).
 */
async function attachAssets(
    pkg: NodePackage,
    deps: BakeDeps,
): Promise<{ ok: true; pkg: NodePackage } | { ok: false; error: string }> {
    const assets = new Map<string, PackagedAssetRef>()
    for (const a of pkg.assets) assets.set(a.hash, a)

    const nodes = pkg.nodes.map(n => ({ ...n, params: { ...n.params } }))
    for (const packaged of nodes) {
        if (packaged.type !== "image") continue
        const params = packaged.params as Record<string, unknown>
        if (typeof params.assetRef !== "string" || params.assetRef.length === 0) continue

        const bytes = exportNodeTexture(packaged.id, deps)
        if (!bytes) {
            // Unresolvable (no GPU, never executed): a marker naming a hash
            // never uploaded is harder to diagnose than a dangling ref.
            continue
        }

        const uploaded = await uploadBlob(bytes, "image/png")
        if (!uploaded.ok) {
            return { ok: false, error: `Could not upload a texture: ${uploaded.error}` }
        }
        const hash = uploaded.data.hash
        params.assetRef = { $asset: hash }
        if (!assets.has(hash)) {
            assets.set(hash, { hash, mimeType: "image/png", size: bytes.byteLength })
        }
    }

    return { ok: true, pkg: { ...pkg, nodes, assets: [...assets.values()] } }
}

function exportNodeTexture(nodeId: string, deps: BakeDeps): Uint8Array | null {
    if (!deps.gpu) return null
    const texId = deps.getPipelineOutputTextureId(nodeId, "out-image")
    if (!texId) return null
    const encoded = deps.gpu.encodeTextureToPng(texId)
    if (!encoded) return null
    return encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded)
}

function encodeUtf8(text: string): Uint8Array {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text)
    // QuickJS has no TextEncoder. charCodeAt into bytes mangles non-Latin-1.
    const out: number[] = []
    for (const ch of text) {
        let cp = ch.codePointAt(0) ?? 0
        if (cp < 0x80) out.push(cp)
        else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
        else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
        else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    }
    return new Uint8Array(out)
}
