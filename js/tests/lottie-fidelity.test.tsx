// Lottie fidelity (Frame Keyframes, 2026-09-11): the importer + evaluator +
// raster against the REFERENCE player. lottie-web (headless, scripts/
// lottie-ref/svgframes.js) wrote the SVG it paints for demo-gatin at eight
// frames; those go through our SVG importer and the Frame raster, our
// Lottie import renders the same frame at playhead f / fps, and the two
// textures are compared pixel by pixel. gatin is the small lottie-web demo
// (15 layers, parenting, spatial paths, an animated shape, no masks or
// merge paths), so a mismatch here is a real importer or evaluator bug, not
// a known gap. Field history: this harness found the v4 `closed` flag, the
// layer clock and the curved-parent sub-keys (scripts/lottie-ref/README.md).

import { describeIf, test, expect, repoPath, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import { importSvg, vectorPathBounds } from "../src/vector"
import { importLottie, parseLottieSource, scaleKeyTracks } from "../src/lottie"
import type { VectorPath } from "../src/graph-model"

const FIXTURES_REL = "js/tests/fixtures/lottie/gatin"
const FRAMES = [0, 10, 20, 30, 40, 50, 60, 70]
/** Render at half size: 400 x 400 keeps the readbacks quick. */
const K = 0.5

function members(paths: VectorPath[]) {
    return paths.map(p => {
        const a = p.anchors.map(x => ({ ...x, x: x.x * K, y: x.y * K, inDx: x.inDx * K, inDy: x.inDy * K, outDx: x.outDx * K, outDy: x.outDy * K }))
        const b = vectorPathBounds({ ...p, anchors: a })
        return { id: p.id, anchors: a, closed: p.closed, pivot: b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 }, style: { ...p.style, strokeWidth: p.style.strokeWidth * K, ...(p.style.strokeDasharray ? { strokeDasharray: p.style.strokeDasharray.map(n => n * K) } : {}) } }
    })
}

describeIf(isGPUAvailable(), "lottie fidelity - demo-gatin against lottie-web", () => {
    test("every sampled frame matches the reference render within 1 percent of pixels", async () => {
        const gpu = createGPUContext()!
        const dir = repoPath(FIXTURES_REL)
        const src = magerie.fs.readFile(`${dir}/demo-gatin.json`)
        expect(src.ok).toBe(true)
        if (!src.ok) return
        let n = 0
        const lot = importLottie(parseLottieSource(src.value), { newId: () => `l${++n}`, frameId: "vf" })
        expect(Object.keys(lot.stats.skipped)).toEqual([])
        scaleKeyTracks(lot.tracks, K)
        const W = Math.round(lot.width * K), H = Math.round(lot.height * K)
        const lotMembers = members(lot.paths)
        const base = { width: W, height: H, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [] }
        const report: string[] = []
        for (const f of FRAMES) {
            const svgText = magerie.fs.readFile(`${dir}/f${f}.svg`)
            expect(svgText.ok).toBe(true)
            if (!svgText.ok) return
            let m = 0
            const ref = importSvg(svgText.value, { newId: () => `s${++m}` })
            expect(Object.keys(ref.stats.skipped)).toEqual([])
            const refRes = await vectorFrameNode.execute({ ...base, _members: members(ref.paths) } as never, createMockContext({ gpu }))
            const ourRes = await vectorFrameNode.execute({ ...base, keyframes: { fps: lot.fps, duration: lot.duration, playhead: f / lot.fps, tracks: lot.tracks }, _members: lotMembers } as never, createMockContext({ gpu }))
            const rt = refRes[0].output.type === "image" && refRes[0].output.handle.isGPU ? refRes[0].output.handle.textureId : null
            const ot = ourRes[0].output.type === "image" && ourRes[0].output.handle.isGPU ? ourRes[0].output.handle.textureId : null
            expect(rt !== null && ot !== null).toBe(true)
            if (!rt || !ot) return
            const A = readTexture(rt), B = readTexture(ot)
            let bad = 0, painted = 0
            for (let i = 0; i < W * H * 4; i += 4) {
                if (A.data[i + 3] > 0) painted++
                const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) + Math.abs(A.data[i + 3] - B.data[i + 3])
                if (d > 60) bad++
            }
            gpu.releaseTexture(rt); gpu.releaseTexture(ot)
            // Liveness: the reference frame painted something.
            expect(painted > W * H * 0.5).toBe(true)
            const pct = (100 * bad) / (W * H)
            report.push(`f${f}=${pct.toFixed(2)}%`)
            expect(pct < 1).toBe(true)
        }
        console.log("lottie-fidelity gatin " + report.join(" "))
    })
})
