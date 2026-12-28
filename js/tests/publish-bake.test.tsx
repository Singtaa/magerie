// Publish cover + bundle bake (#566 P1).
//
// The bake is where a publish turns into bytes, and every failure here reaches
// the user as a one-line status on the node. So the error PATHS matter as much
// as the happy one: "no output yet" and "no longer on the board" must not
// collapse into a generic failure, and must never produce an empty upload.
//
// Deps are injected, so these run without a GPU or a live board.

import { describe, describeIf, test, expect, beforeEach, stubNative } from "./framework"
import { bakeCover, bakeBundle, BRUSH_COVER_SIZE, type BakeDeps } from "../src/app"
import { brushThumbnailCacheKey, createGraphNode } from "../src/node-graph"
import type { BrushPreset } from "../src/brush-library"
import type { GraphNode, Connection } from "../src/graph-model"
import { setShareAuthToken } from "../src/share"
import { _allowShareLiveNetworkForTests, _requestShareForTests, _setShareHttpForTests, _setSharePausedForTests } from "../src/share/testing"
import { getGPUTextureCount, isGPUAvailable } from "../src/pipeline"

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9])

let encoded: string[] = []

function deps(over: Partial<BakeDeps> = {}): BakeDeps {
    return {
        gpu: {
            encodeTextureToPng: (id: string) => { encoded.push(id); return PNG },
        },
        nodes: [],
        connections: [],
        getPipelineOutputTextureId: () => undefined,
        ...over,
    }
}

function imageNode(id = "img-1"): GraphNode {
    return { ...createGraphNode({ type: "image", x: 0, y: 0, id }), label: "Rock Wall" }
}

function brushNode(id = "brush-1"): GraphNode {
    return { ...createGraphNode({ type: "brush", x: 0, y: 0, id }), label: "Dry Chalk" }
}

// Share as it runs once launched: the paused state is share-paused.test.
function reset() {
    encoded = []
    _setSharePausedForTests(false)
}

// QuickJS ships no TextDecoder (verified: the first cut of this file threw
// "TextDecoder is not defined"), which is exactly why publishBake carries its
// own UTF-8 encoder. Decode by hand so the round-trip is a real check.
function decodeUtf8(bytes: Uint8Array): string {
    let out = ""
    for (let i = 0; i < bytes.length;) {
        const b = bytes[i]
        let cp: number
        if (b < 0x80) { cp = b; i += 1 }
        else if ((b & 0xe0) === 0xc0) { cp = ((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f); i += 2 }
        else if ((b & 0xf0) === 0xe0) {
            cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f); i += 3
        } else {
            cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12)
                | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f); i += 4
        }
        out += String.fromCodePoint(cp)
    }
    return out
}

describe("bakeCover - image", () => {
    beforeEach(reset)

    test("encodes the node's live output texture", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({
            nodes: [node],
            getPipelineOutputTextureId: (id, port) =>
                id === node.id && port === "out-image" ? "tex-a" : undefined,
        }))

        expect(result.ok).toBe(true)
        if (result.ok) expect(result.cover.byteLength).toBe(PNG.byteLength)
        expect(encoded).toEqual(["tex-a"])
    })

    test("falls back to the node-prefixed port id the pipeline registers", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({
            nodes: [node],
            getPipelineOutputTextureId: (_id, port) =>
                port === `${node.id}-out-image` ? "tex-b" : undefined,
        }))
        expect(result.ok).toBe(true)
        expect(encoded).toEqual(["tex-b"])
    })

    test("says the image has no output rather than uploading nothing", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({ nodes: [node] }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("no output")
        // Never encode when there is no texture: an empty PNG would upload and
        // then fail the server hash check as a confusing backend error.
        expect(encoded).toEqual([])
    })

    test("reports a deleted asset instead of throwing", () => {
        const result = bakeCover("image", "gone", deps({ nodes: [] }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("no longer on the board")
    })

    test("reports a missing GPU", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({ nodes: [node], gpu: undefined }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("GPU")
    })

    test("treats an empty encode as a failure, not an empty cover", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({
            nodes: [node],
            gpu: { encodeTextureToPng: () => new Uint8Array(0) },
            getPipelineOutputTextureId: () => "tex-a",
        }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("encode")
    })

    test("accepts an ArrayBuffer from the encoder", () => {
        const node = imageNode()
        const result = bakeCover("image", node.id, deps({
            nodes: [node],
            gpu: { encodeTextureToPng: () => new Uint8Array([1, 2, 3]).buffer },
            getPipelineOutputTextureId: () => "tex-a",
        }))
        expect(result.ok).toBe(true)
        if (result.ok) expect(result.cover.byteLength).toBe(3)
    })
})

describe("bakeCover - brush", () => {
    beforeEach(reset)

    test("encodes the resolved stroke thumbnail", () => {
        const node = brushNode()
        const result = bakeCover("brush", node.id, deps({
            nodes: [node],
            resolveBrushThumbnailTexture: () => "brush-thumb",
        }))
        expect(result.ok).toBe(true)
        expect(encoded).toEqual(["brush-thumb"])
    })

    test("says the preview could not render rather than uploading nothing", () => {
        const node = brushNode()
        const result = bakeCover("brush", node.id, deps({
            nodes: [node],
            resolveBrushThumbnailTexture: () => undefined,
        }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("preview stroke")
        expect(encoded).toEqual([])
    })
})

describe("bakeCover - unsupported kinds", () => {
    beforeEach(reset)

    test("refuses kinds the API cannot accept yet", () => {
        const node = imageNode()
        const result = bakeCover("subgraph", node.id, deps({ nodes: [node] }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("subgraph")
    })
})

describe("bakeBundle", () => {
    beforeEach(reset)

    test("includes the asset's upstream dependencies", async () => {
        const brush = brushNode()
        const shape = imageNode("shape-1")
        const unrelated = imageNode("other-1")
        const connections: Connection[] = [{
            id: "c1",
            fromNodeId: shape.id, fromPortId: "out-image",
            toNodeId: brush.id, toPortId: "in-shape",
        }]

        const result = await bakeBundle(brush.id, deps({
            nodes: [brush, shape, unrelated],
            connections,
        }))
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const pkg = JSON.parse(decodeUtf8(result.bundle))
        const ids = pkg.nodes.map((n: { id: string }) => n.id).sort()
        // The shape Image rides along: a brush without its texture downloads
        // as a broken brush, which reads as a bug rather than an omission.
        expect(ids).toEqual([brush.id, shape.id].sort())
        // ...and unrelated board nodes stay out of the package.
        expect(ids.includes("other-1")).toBe(false)
    })

    test("packages a lone asset with no upstream", async () => {
        const image = imageNode()
        const result = await bakeBundle(image.id, deps({ nodes: [image], connections: [] }))
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const pkg = JSON.parse(decodeUtf8(result.bundle))
        expect(pkg.nodes.length).toBe(1)
    })

    test("reports a deleted asset instead of throwing", async () => {
        const result = await bakeBundle("gone", deps({ nodes: [] }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toContain("no longer on the board")
    })

    test("survives non-ASCII labels without mangling the JSON", async () => {
        const image = { ...imageNode(), label: "Pinceau Épais 墨" }
        const result = await bakeBundle(image.id, deps({ nodes: [image], connections: [] }))
        expect(result.ok).toBe(true)
        if (!result.ok) return
        // A charCodeAt-into-bytes encoder would corrupt these and the upload
        // hash would still "succeed", producing a broken package server-side.
        const text = decodeUtf8(result.bundle)
        expect(text).toContain("Pinceau Épais 墨")
    })
})

// Cover resolution. The first published brush arrived blurry: the cover was
// baked at the brush PICKER's 128px, then displayed in a ~552 CSS px square
// (~1104 device px on retina). 128 is right for a picker tile and wrong by
// roughly 8x for a gallery cover.
describe("brush cover resolution", () => {
    test("covers bake far larger than a picker tile", () => {
        // Pinned as a value because the failure mode is silent: a 128 cover
        // uploads fine, publishes fine, and only looks wrong to a human.
        expect(BRUSH_COVER_SIZE).toBe(1024)
        expect(BRUSH_COVER_SIZE >= 512).toBe(true)
    })

    test("size is part of the thumbnail cache key", () => {
        // Without this a cover render and a picker tile share a cache entry,
        // so whichever ran first wins and the other silently gets the wrong
        // resolution - a 128 cover, or a 1024 texture in a 24px picker chip.
        const preset = { id: "node:brush-1", definition: {} } as unknown as BrushPreset
        const picker = brushThumbnailCacheKey(preset, undefined, 128)
        const cover = brushThumbnailCacheKey(preset, undefined, BRUSH_COVER_SIZE)
        expect(picker === cover).toBe(false)
    })

    test("the default key still matches the picker's size", () => {
        // Existing callers pass no size; they must keep hitting their old entry.
        const preset = { id: "node:brush-1", definition: {} } as unknown as BrushPreset
        expect(brushThumbnailCacheKey(preset)).toBe(brushThumbnailCacheKey(preset, undefined, 128))
    })
})

// Textures actually travel (#566)
//
// Measured failure this pins: a brush with shape AND grain wired produced a
// 3413-byte bundle with `assets: []`. The image NODES rode along, but their
// params were `assetRef` strings - handles into the author's own document
// BlobStore - so a recipient got a correctly wired brush with blank textures.
// That reads as working, which is worse than failing.
//
// The uploads go to the SHARE bucket, never /v1/assets: api/src/types.ts calls
// that one "Sweepable transport - do NOT put published content here", so
// reusing the chat capture path would have published textures into storage
// designed to be deleted.

describe("bakeBundle assets", () => {
    let uploaded: string[] = []

    beforeEach(() => {
        reset()
        uploaded = []
        setShareAuthToken("test-token")
        // Stub the share HTTP so this needs no network. Without it the bake
        // would talk to whatever backend the bundle was built against - which
        // for a default test build is PRODUCTION.
        _setShareHttpForTests((opts, cb) => {
            const url = String((opts as { url: string }).url)
            if (url.includes("/blobs/check")) {
                // Claim everything needs uploading so the PUT path runs.
                const body = JSON.parse(String((opts as { body?: string }).body ?? "{}"))
                cb({ ok: true, status: 200, body: JSON.stringify({ needsUpload: body.hashes ?? [] }) })
                return
            }
            if (url.includes("/share/blobs/")) {
                uploaded.push(url.slice(url.lastIndexOf("/") + 1))
                cb({ ok: true, status: 201, body: JSON.stringify({ hash: url.slice(url.lastIndexOf("/") + 1) }) })
                return
            }
            cb({ ok: true, status: 200, body: "{}" })
        })
    })

    function texturedBrush() {
        const brush = brushNode()
        const shape = imageNode("img-shape")
        shape.params = { ...shape.params, assetRef: "asset:local-shape" }
        const grain = imageNode("img-grain")
        grain.params = { ...grain.params, assetRef: "asset:local-grain" }
        const connections: Connection[] = [
            { id: "c1", fromNodeId: "img-shape", fromPortId: "out-image", toNodeId: brush.id, toPortId: "in-shape" },
            { id: "c2", fromNodeId: "img-grain", fromPortId: "out-image", toNodeId: brush.id, toPortId: "in-grain" },
        ] as Connection[]
        return { brush, nodes: [brush, shape, grain], connections }
    }

    test("uploads both textures and rewrites the params to markers", async () => {
        const { brush, nodes, connections } = texturedBrush()
        const result = await bakeBundle(brush.id, deps({
            nodes,
            connections,
            // DISTINCT bytes per texture. The shared `PNG` fixture makes both
            // maps hash identically, which correctly dedups to one asset - the
            // first draft of this test asserted 2 and got 1 for exactly that
            // reason. Dedup gets its own test below; this one needs two.
            gpu: {
                encodeTextureToPng: (id: string) => {
                    encoded.push(id)
                    return new Uint8Array([137, 80, 78, 71, id === "tex-shape" ? 1 : 2])
                },
            },
            // Both image nodes have a live output texture.
            getPipelineOutputTextureId: (nodeId) =>
                nodeId === "img-shape" ? "tex-shape" : nodeId === "img-grain" ? "tex-grain" : undefined,
        }))
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const pkg = JSON.parse(decodeUtf8(result.bundle))
        // The whole point: assets is no longer empty.
        expect(pkg.assets.length).toBe(2)
        expect(uploaded.length).toBe(2)

        const images = pkg.nodes.filter((n: { type: string }) => n.type === "image")
        for (const img of images) {
            // A marker, not a document-local string.
            expect(typeof img.params.assetRef).toBe("object")
            expect(typeof img.params.assetRef.$asset).toBe("string")
        }
        // Both textures were exported, not one of them twice.
        expect(encoded.includes("tex-shape")).toBe(true)
        expect(encoded.includes("tex-grain")).toBe(true)
    })

    test("leaves the assetRef alone when the texture cannot be resolved", async () => {
        // No GPU (the unit-test case) must not ship a marker pointing at a
        // hash nothing ever uploaded: a dangling marker is harder to diagnose
        // than a dangling ref, and it would also mean publishing a broken
        // bundle rather than a degraded one.
        const { brush, nodes, connections } = texturedBrush()
        const result = await bakeBundle(brush.id, deps({ gpu: undefined, nodes, connections }))
        expect(result.ok).toBe(true)
        if (!result.ok) return

        const pkg = JSON.parse(decodeUtf8(result.bundle))
        expect(pkg.assets.length).toBe(0)
        expect(uploaded.length).toBe(0)
        const images = pkg.nodes.filter((n: { type: string }) => n.type === "image")
        for (const img of images) {
            expect(typeof img.params.assetRef).toBe("string")
        }
    })

    test("a failed upload fails the bake instead of publishing a broken bundle", async () => {
        _setShareHttpForTests((opts, cb) => {
            const url = String((opts as { url: string }).url)
            if (url.includes("/blobs/check")) {
                const body = JSON.parse(String((opts as { body?: string }).body ?? "{}"))
                cb({ ok: true, status: 200, body: JSON.stringify({ needsUpload: body.hashes ?? [] }) })
                return
            }
            cb({ ok: false, status: 500, body: "" })
        })
        const { brush, nodes, connections } = texturedBrush()
        const result = await bakeBundle(brush.id, deps({
            nodes,
            connections,
            getPipelineOutputTextureId: () => "tex-shape",
        }))
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error.includes("texture")).toBe(true)
    })

    test("one texture shared by shape and grain uploads once", async () => {
        // Content addressing: the same bytes hash the same, so a brush using
        // one map for both should not pay twice.
        const { brush, nodes, connections } = texturedBrush()
        const result = await bakeBundle(brush.id, deps({
            nodes,
            connections,
            getPipelineOutputTextureId: () => "tex-same",
        }))
        expect(result.ok).toBe(true)
        if (!result.ok) return
        const pkg = JSON.parse(decodeUtf8(result.bundle))
        expect(pkg.assets.length).toBe(1)
    })
})

describe("share network guard", () => {
    // Exercise the real guard with explicit URLs and intercept native HTTP.
    // The test bundle's configured backend can be loopback.
    const nonLocal = "https://share-guard.invalid/v1/share/blobs/check"
    const loopback = "http://localhost:8788/v1/share/blobs/check"
    const nativeUrls: string[] = []

    beforeEach(() => {
        _setShareHttpForTests(null)
        _allowShareLiveNetworkForTests(false)
        nativeUrls.length = 0
        stubNative(magerie.http, "request", (opts, cb) => {
            nativeUrls.push(opts.url)
            cb({ ok: true, status: 200, body: "{}" })
        })
    })

    test("a test bundle blocks a non-local request before native HTTP", async () => {
        expect(__TEST_BUNDLE__).toBe(true)
        const result = await _requestShareForTests({ url: nonLocal, method: "POST" })
        expect(nativeUrls).toEqual([])
        expect(result.ok).toBe(false)
        expect(result.error ?? "").toContain("test build")
        expect(result.error ?? "").toContain("_setShareHttpForTests")
    })

    test("a test bundle allows loopback through to native HTTP", async () => {
        const result = await _requestShareForTests({ url: loopback, method: "POST" })
        expect(result.ok).toBe(true)
        expect(nativeUrls).toEqual([loopback])
    })

    test("a stubbed non-local request is handled by the share stub", async () => {
        _setShareHttpForTests((opts, cb) => cb({ ok: true, status: 200, body: opts.url }))
        const result = await _requestShareForTests({ url: nonLocal, method: "POST" })
        expect(result.ok).toBe(true)
        expect(result.body).toBe(nonLocal)
        expect(nativeUrls).toEqual([])
    })
})

// The cover carries the brush's textures
//
// Field report (a brush with shape AND grain wired): "the preview on the
// site don't look right at all. It looks like the brush but with no textures
// attached."
//
// Cause: bakeCover took a shape texture from an OPTIONAL dep,
// `getBrushShapeTextureId`, that index.tsx never passed - so in production it
// was always undefined - and it had no grain path at all. Every published
// brush's cover was rendered from bare params. The plumbing existed; nobody
// connected it.
//
// The fix routes through hydrateBrushNodeFromConnections, the same helper the
// live brush selection uses, so the cover cannot drift from what the app shows.

describe("bakeCover textures", () => {
    beforeEach(reset)

    function wiredBrush() {
        const brush = brushNode()
        const shape = imageNode("img-shape")
        const grain = imageNode("img-grain")
        const connections: Connection[] = [
            { id: "c1", fromNodeId: "img-shape", fromPortId: "out-image", toNodeId: brush.id, toPortId: "in-shape" },
            { id: "c2", fromNodeId: "img-grain", fromPortId: "out-image", toNodeId: brush.id, toPortId: "in-grain" },
        ] as Connection[]
        return { brush, nodes: [brush, shape, grain], connections }
    }

    test("resolves BOTH the shape and the grain texture from the wires", () => {
        const { brush, nodes, connections } = wiredBrush()
        const asked: string[] = []
        bakeCover("brush", brush.id, deps({
            nodes,
            connections,
            getPipelineOutputTextureId: (nodeId, portId) => {
                asked.push(`${nodeId}:${portId}`)
                return nodeId === "img-shape" ? "tex-shape"
                    : nodeId === "img-grain" ? "tex-grain"
                    : undefined
            },
        }))

        // The bake must ASK for both upstream textures. Before the fix it asked
        // for neither: the shape came from a dep nobody passed, and grain was
        // not considered at all.
        expect(asked.includes("img-shape:out-image")).toBe(true)
        expect(asked.includes("img-grain:out-image")).toBe(true)
    })

    test("asks for nothing upstream when the brush has no textures wired", () => {
        // Liveness for the test above: a bare brush must NOT produce those
        // lookups, or the assertion would pass on any graph.
        const brush = brushNode()
        const asked: string[] = []
        bakeCover("brush", brush.id, deps({
            nodes: [brush],
            connections: [],
            getPipelineOutputTextureId: (nodeId, portId) => {
                asked.push(`${nodeId}:${portId}`)
                return undefined
            },
        }))
        expect(asked.includes("img-shape:out-image")).toBe(false)
        expect(asked.includes("img-grain:out-image")).toBe(false)
    })
})

// A brush cover is rendered on the real GPU even with these injected deps:
// defaultBrushThumbnail reads magerie.gpu. Every Publish press of a brush ran
// it, and it left a 1024-square preview canvas and the cover texture behind
// until the app quit, about 12 MiB a press (#806).
describeIf(isGPUAvailable(), "bakeCover - brush, on the GPU (#806)", () => {
    beforeEach(reset)

    test("a brush cover bake leaves no texture or canvas behind", () => {
        const brush = brushNode()
        const bake = () => bakeCover("brush", brush.id, deps({
            nodes: [brush],
            gpu: {
                encodeTextureToPng: (id: string) => {
                    // Liveness: the cover is a real texture when it is encoded.
                    expect(magerie.gpu!.hasTexture(id)).toBe(true)
                    encoded.push(id)
                    return PNG
                },
            },
        }))
        bake()   // first-use allocations (shaders, pools) out of the count
        const textures = getGPUTextureCount()
        const canvases = magerie.canvas!.list().length
        for (let i = 0; i < 3; i++) expect(bake().ok).toBe(true)
        expect(encoded.length).toBe(4)
        expect(getGPUTextureCount() - textures).toBe(0)
        expect(magerie.canvas!.list().length - canvases).toBe(0)
    })
})
