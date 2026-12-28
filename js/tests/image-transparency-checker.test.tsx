// The transparency checker behind a preview, drawn by the Image element under
// its texture with no texture of its own (#1274).
//
// Until #1274 each preview stacked a second Image under its own, holding a
// checkerboard texture generated at the texture's resolution (64 MB behind a
// 4096 x 4096 preview) and generated again on every execution, since each run
// makes a new texture id. Cells are a whole number of texture pixels, chosen
// to show about 12 pt at the contain-fitted size, so they scale with the
// image and the board.
//
// The reference below rebuilds that stack exactly: a checkerboard texture at
// the texture's resolution under the image, both `contain`, in NodePreview's
// own box. The production NodePreview sits beside it, both under one zoom, and
// the two are read back and compared pixel by pixel at zoom 1 and 2.
//
// Tolerance: every pixel more than one device pixel (or one texture pixel,
// whichever is wider) from a cell edge or the image's edge matches within
// 1/255 per channel. The old checker was a texture sampled bilinearly, so a
// pixel whose centre falls within half a texture pixel of a cell edge blends
// the two cells; the new one draws exact cells. Edge pixels may differ by at
// most the light-dark step seen through the image (51/255 under the image's
// half alpha: 26/255). Measured on Metal at 2x: interiors exact at zoom 1 and
// 2; 2.1% of pixels differ, all on edges, by at most 13/255.

import React from "react"
import { View, Image, CHECKER_LIGHT_RGBA, CHECKER_DARK_RGBA } from "../src/components"
import { NodePreview, containCheckerCellSize } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { useColors } from "../src/theme"
import {
    describe, test, expect, mountTestHarness, settle, skip, missing, readRegion, elementExists,
} from "./framework"
import type { Area } from "./framework/pixels"

const BOX = 200
const TEX_W = 1024
const TEX_H = 768
// Half-transparent red over the checker, so both cells show through.
const IMAGE_RGBA = [255, 0, 0, 128] as const
// The light-dark step (255 - 204) as the image lets it through.
const EDGE_STEP = Math.ceil(51 * (1 - IMAGE_RGBA[3] / 255))

const abs = { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0 }

function checkerBytes(w: number, h: number, cell: number): Uint8Array {
    const light = [CHECKER_LIGHT_RGBA, CHECKER_DARK_RGBA].map(c => [c.r, c.g, c.b, c.a].map(v => Math.round(v * 255)))
    const rows = [0, 1].map(phase => {
        const row = new Uint8Array(w * 4)
        for (let x = 0; x < w; x++) row.set(light[(Math.floor(x / cell) + phase) % 2], x * 4)
        return row
    })
    const out = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) out.set(rows[Math.floor(y / cell) % 2], y * w * 4)
    return out
}

function solidBytes(w: number, h: number, rgba: readonly number[]): Uint8Array {
    const row = new Uint8Array(w * 4)
    for (let x = 0; x < w; x++) row.set(rgba, x * 4)
    const out = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) out.set(row, y * w * 4)
    return out
}

// Today's NodePreview tree before #1274: its box, a checkerboard Image at the
// texture's resolution, then the image.
function OldStack({ checker, image }: { checker: string; image: string }) {
    const colors = useColors()
    return (
        <View style={{
            width: BOX, height: BOX, alignSelf: "center", backgroundColor: colors.imageNodeBackground,
            borderRadius: 6, overflow: "hidden", alignItems: "center", justifyContent: "center",
        }}>
            <Image textureId={checker} resizeMode="contain" style={abs} />
            <Image textureId={image} resizeMode="contain" style={abs} />
        </View>
    )
}

const OLD_AT = { x: 40, y: 40 }
const NEW_AT = { x: 40 + 2 * BOX + 40, y: 40 }

function Side({ at, zoom, children }: { at: { x: number; y: number }; zoom: number; children: React.ReactNode }) {
    return (
        <View style={{ position: "absolute", left: at.x, top: at.y, width: BOX, height: BOX, transformOrigin: [0, 0], transform: [{ scale: zoom }] }}>
            {children}
        </View>
    )
}

function Pair({ zoom, checker, image, store }: { zoom: number; checker: string; image: string; store: PlaybackStore }) {
    return (
        <View testID="checker-pair" style={{ width: 1200, height: 800 }}>
            <Side at={OLD_AT} zoom={zoom}><OldStack checker={checker} image={image} /></Side>
            <Side at={NEW_AT} zoom={zoom}><NodePreview nodeId="cmp" playbackStore={store} size={BOX} /></Side>
        </View>
    )
}

interface Compared {
    zoom: number
    dpr: number
    pixels: number
    edgePixels: number
    interiorMax: number
    interiorOver: number
    edgeMax: number
    differing: number
    /** Distinct colours the new side shows inside the image, off the edges. */
    interiorColours: number
}

function compare(zoom: number, cell: number): Compared {
    const area = (at: { x: number; y: number }): Area => ({ x: at.x, y: at.y, width: BOX * zoom, height: BOX * zoom })
    const oldPx = readRegion(area(OLD_AT), { device: true })
    const newPx = readRegion(area(NEW_AT), { device: true })
    const dpr = oldPx.scale
    // The image's contain rect inside the box, in device pixels of the read.
    const fit = Math.min(1, BOX / TEX_W, BOX / TEX_H)
    const dw = TEX_W * fit * zoom * dpr, dh = TEX_H * fit * zoom * dpr
    const dx = (BOX * zoom * dpr - dw) / 2, dy = (BOX * zoom * dpr - dh) / 2
    const devPerTexel = dw / TEX_W
    const band = Math.max(1, devPerTexel)
    const nearLine = (p: number, origin: number) => {
        const t = (p - origin) / devPerTexel
        const m = ((t % cell) + cell) % cell
        return Math.min(m, cell - m) * devPerTexel < band
    }
    const out: Compared = { zoom, dpr, pixels: 0, edgePixels: 0, interiorMax: 0, interiorOver: 0, edgeMax: 0, differing: 0, interiorColours: 0 }
    const colours = new Set<number>()
    for (let y = 0; y < oldPx.height; y++) {
        for (let x = 0; x < oldPx.width; x++) {
            const cx = x + 0.5, cy = y + 0.5
            const i = (y * oldPx.width + x) * 4
            let d = 0
            for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(oldPx.data[i + k] - newPx.data[i + k]))
            out.pixels++
            if (d > 0) out.differing++
            const nearImageEdge = Math.abs(cx - dx) < band || Math.abs(cx - dx - dw) < band
                || Math.abs(cy - dy) < band || Math.abs(cy - dy - dh) < band
            const inside = cx > dx && cx < dx + dw && cy > dy && cy < dy + dh
            const edge = nearImageEdge || (inside && (nearLine(cx, dx) || nearLine(cy, dy)))
            if (edge) {
                out.edgePixels++
                out.edgeMax = Math.max(out.edgeMax, d)
            } else {
                out.interiorMax = Math.max(out.interiorMax, d)
                if (d > 1) out.interiorOver++
                if (inside) colours.add(((newPx.data[i] << 16) | (newPx.data[i + 1] << 8) | newPx.data[i + 2]) >>> 0)
            }
        }
    }
    out.interiorColours = colours.size
    return out
}

describe("The transparency checker behind a preview (#1274)", () => {
    test("matches the old checkerboard texture's pixels at zoom 1 and 2", async () => {
        const gpu = magerie.gpu
        if (!gpu?.createTextureFromRGBA) return skip(missing("gpu"))
        const cell = containCheckerCellSize({ width: TEX_W, height: TEX_H }, { width: BOX, height: BOX })
        const checker = gpu.createTextureFromRGBA(checkerBytes(TEX_W, TEX_H, cell), TEX_W, TEX_H)
        const image = gpu.createTextureFromRGBA(solidBytes(TEX_W, TEX_H, IMAGE_RGBA), TEX_W, TEX_H)
        const results: Compared[] = []
        try {
            for (const zoom of [1, 2]) {
                const store = new PlaybackStore()
                mountTestHarness(<Pair zoom={zoom} checker={checker} image={image} store={store} />)
                store.update({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([["cmp", image]]) })
                await settle("the preview shows the image", () => {
                    magerie.flushLayout()
                    return elementExists("node-preview-image-cmp")
                }, { pump: "frames" })
                results.push(compare(zoom, cell))
            }
        } finally {
            mountTestHarness(<View testID="checker-pair-done" />)
            gpu.releaseTexture(checker)
            gpu.releaseTexture(image)
        }
        const why = JSON.stringify({ cell, results })
        for (const r of results) {
            // Liveness: the new side shows the image over both cells, not a blank box.
            expect(r.interiorColours >= 2 ? "both cells seen" : why).toBe("both cells seen")
            expect(r.interiorOver === 0 ? "interior within 1/255" : why).toBe("interior within 1/255")
            expect(r.edgeMax <= EDGE_STEP ? "edges within the light-dark step" : why).toBe("edges within the light-dark step")
        }
    })

    test("a preview's checker is the Image's own: no texture made, run after run", async () => {
        const counts = magerie._imageElementCountsForTests
        const gpu = magerie.gpu
        if (!counts || !gpu?.createTextureFromRGBA) return skip(missing("gpu"))
        mountTestHarness(<View testID="checker-runs-probe-a" />)
        mountTestHarness(<View testID="checker-runs-probe-b" />)
        const start = counts()
        const store = new PlaybackStore()
        mountTestHarness(<NodePreview nodeId="runs" playbackStore={store} size={BOX} />)
        const made: string[] = []
        try {
            // Ten executions, each a new texture id, as a slider drag makes.
            for (let run = 0; run < 10; run++) {
                const tex = gpu.createTextureFromRGBA(solidBytes(64, 48, IMAGE_RGBA), 64, 48)
                made.push(tex)
                store.update({ ...createEmptyPlaybackSnapshot(), nodeOutputTextures: new Map([["runs", tex]]) })
                await settle(`run ${run} reaches the preview`, () => {
                    magerie.flushLayout()
                    const el = magerie.findElementByTestId("node-preview-image-runs") as unknown as
                        { getTransparencyCheckerCellSize(): number } | null
                    return !!el && el.getTransparencyCheckerCellSize() > 0
                }, { pump: "frames" })
                // Each run made a checkerboard texture the Image owned, until #1274.
                const now = counts()
                expect(now.ownedTextures <= start.ownedTextures ? "no texture owned" : JSON.stringify({ run, start, now }))
                    .toBe("no texture owned")
            }
        } finally {
            mountTestHarness(<View testID="checker-runs-done" />)
            for (const t of made) gpu.releaseTexture(t)
        }
    })
})
