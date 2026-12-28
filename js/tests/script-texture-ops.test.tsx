// A texture built from a build script (the texture-speed job): magerie.ops
// and magerie.generators spelled as the JavaScript node spells them, each
// making its node on the board, wired; picture.sheet of pictures, not only
// meshes; stats(node), a picture's numbers; board.add's position, a place
// or a node's own param; and a JavaScript node a script reads from runs, or
// the refusal says why not. Driven through run_script on a real pipeline
// engine, as script-pixels is.

import { describeIf, test, expect, scratchFolder } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { world, within, ok } from "./test-helpers/scriptWorld"

/** A board port's id without its node's prefix ("<node>-in-a" is in-a). */
const port = (nodeId: string, portId: string): string => portId.startsWith(`${nodeId}-`) ? portId.slice(nodeId.length + 1) : portId

describeIf(isGPUAvailable(), "magerie.ops and magerie.generators in a build script", () => {
    test("each call makes its node with the params it names, wired from the nodes it takes, and returns it; a node logs as itself", () => within(world(), w => {
        const v = ok(w.run(`const n = magerie.generators.noise("voronoi", 3, { scale: 5, tile: true })
const b = magerie.ops.blur(n, 4)
const m = magerie.ops.mul(b, n)
console.log(n)
return { n: n, b: b, m: m, text: String(JSON.stringify(m)), px: pixels(m, { size: 8 }).rgba.length }`)) as { n: { id: string; type: string }; b: { id: string; type: string }; m: { id: string; type: string }; text: string; px: number }
        expect(`${v.n.type} ${v.b.type} ${v.m.type} ${v.px}`).toBe("noise blur blend 256")
        expect(v.text).toBe(JSON.stringify({ id: v.m.id, type: "blend" }))
        const node = (id: string) => w.graph().nodes.find(n => n.id === id)!
        // Only what the call named: the node keeps its own defaults otherwise.
        expect(node(v.n.id).params).toMatchObject({ type: "voronoi", seed: 3, scale: 5, tile: true })
        expect(node(v.b.id).params).toMatchObject({ radius: 4 })
        expect(node(v.m.id).params).toMatchObject({ mode: "multiply" })
        const wires = w.graph().connections.map(c => `${c.fromNodeId}.${port(c.fromNodeId, c.fromPortId)}>${c.toNodeId}.${port(c.toNodeId, c.toPortId)}`).sort()
        expect(wires).toEqual([
            `${v.b.id}.out-image>${v.m.id}.in-a`,
            `${v.n.id}.out-image>${v.b.id}.in-image`,
            `${v.n.id}.out-image>${v.m.id}.in-b`,
        ].sort())
    }))

    test("a multi-output op returns its outputs as [node, port]; sdfShape is the node with .image and .sdf; an option image is a wire", () => within(world(), w => {
        const v = ok(w.run(`const leaf = magerie.generators.sdfShape("ellipse", 0.9, { width: 64, height: 64 })
const dome = magerie.generators.gradient("radial")
const s = magerie.generators.scatter(leaf, "random", 40, { mask: dome })
const b = magerie.ops.blur(s.image, 2)
return { leaf: leaf, sdf: leaf.sdf[1], image: leaf.image[1], keys: Object.keys(s).sort(), scatter: s.image[0].id, b: b.id }`)) as { leaf: { id: string }; sdf: string; image: string; keys: string[]; scatter: string; b: string }
        expect(`${v.image} ${v.sdf} ${v.keys.join(",")}`).toBe("out-image out-distance id,image,random")
        expect(Object.keys(v.leaf).sort()).toEqual(["id", "type"])
        const into = (id: string) => w.graph().connections.filter(c => c.toNodeId === id).map(c => `${port(c.fromNodeId, c.fromPortId)}>${port(id, c.toPortId)}`).sort()
        expect(into(v.scatter)).toEqual(["out-image>in-image", "out-image>in-mask"])
        expect(into(v.b)).toEqual(["out-image>in-image"])
    }))

    test("a wrong call is refused in words: a key the node lacks, a number where a node goes, an unknown op", () => within(world(), w => {
        const r = w.run(`const n = magerie.generators.noise({ scael: 4 })`)
        expect(r.data.error?.message ?? "").toContain(`magerie.generators.noise: unknown option "scael" (valid: `)
        expect(r.data.error?.message ?? "").toContain("scale")
        expect(w.run(`magerie.ops.blur(4)`).data.error?.message ?? "").toContain("magerie.ops.blur: argument 1 is a node")
        expect(w.run(`magerie.ops.nothing()`).data.error?.message ?? "").toContain("magerie.ops has no nothing: its names are ")
        expect(w.graph().nodes).toHaveLength(0)
    }))
})

describeIf(isGPUAvailable(), "picture.sheet and stats of pictures", () => {
    test("a sheet takes texture nodes: each fitted into its square, its label under it; a Mesh-only key on one is refused", () => within(world(), w => {
        const v = ok(w.run(`const a = board.add("solidColor", { color: "#ff0000", width: 64, height: 32 })
const b = board.add("solidColor", { color: "#0000ff", width: 32, height: 32 })
const s = picture.sheet({ nodes: [a, b], labels: ["red", "blue"], size: 32, gap: 4, background: "#000000" })
let refused = ""
try { picture.sheet({ cells: [[{ node: a, view: "front" }]] }) } catch (e) { refused = e.message }
return { width: s.width, height: s.height, cells: s.cells, refused: refused }`)) as { width: number; height: number; cells: Array<Array<{ x: number; y: number; size: number; camera?: unknown }>>; refused: string }
        // Two 32 px rows, each with its 24 px label strip, and 4 px round and between.
        expect(`${v.width}x${v.height}`).toBe("40x124")
        expect(v.cells.map(r => `${r[0].x},${r[0].y},${r[0].size},${r[0].camera === undefined}`)).toEqual(["4,4,32,true", "4,64,32,true"])
        expect(v.refused).toContain("view is for a Mesh node's cell")
    }))

    test("a sheet's cell, picture, pixels and stats take one output of a multi-output node: a port, or the op's member", () => within(world(), w => {
        const dir = scratchFolder("sheet-ports")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        // Orange split: R 255, G 128, B 0, each a grey picture. The fourth
        // cell names no port, so it is the first output, R.
        const v = ok(w.run(`const c = board.add("solidColor", { color: "#ff8000", width: 16, height: 16 })
const split = board.add("channelSplit")
board.connect(c, split)
const s = picture.sheet({ cells: [[{ node: split, port: "out-r" }, { node: split, port: "out-g" }, { node: [split, "out-b"] }, { node: split }]], size: 16, gap: 2, background: "#0000ff", file: "sheet.png" })
const px = pixels({ file: "sheet.png" })
const centre = s.cells[0].map(cell => px.rgba[((cell.y + 8) * px.width + cell.x + 8) * 4 + 1])
const refusals = []
try { picture.sheet({ cells: [[{ node: split, port: "out-x" }]] }) } catch (e) { refusals.push(e.message) }
try { stats([split, "out-g"], { port: "out-b" }) } catch (e) { refusals.push(e.message) }
return { centre: centre, ports: s.cells[0].map(cell => cell.portId ?? null), g: stats([split, "out-g"]).mean, b: stats(split, { port: "out-b" }).mean, picture: picture([split, "out-g"], { size: 16 }).nodeId === split.id, refusals: refusals }`, { dir })) as { centre: number[]; ports: Array<string | null>; g: string; b: string; picture: boolean; refusals: string[] }
        expect(v.ports).toEqual(["out-r", "out-g", "out-b", null])
        for (const [got, want] of v.centre.map((g, k) => [g, [255, 128, 0, 255][k]])) expect(Math.abs(got - want)).toBeLessThanOrEqual(1)
        expect(`${v.g} ${v.b} ${v.picture}`).toBe("#808080 #000000 true")
        expect(v.refusals[0]).toContain(`has no output port "out-x"; its outputs are "out-r", "out-g", "out-b", "out-a"`)
        expect(v.refusals[1]).toContain("the member is port out-g and port says out-b")
    }))

    test("stats gives a picture's numbers: cover, the mean colour, alpha, the value spread and the seam", () => within(world(), w => {
        // Two columns, opaque black then opaque white, and two clear: each row's
        // ends differ by a whole alpha, so a seam of 4 rows in 8 edges' worth.
        const v = ok(w.run(`const rgba = new Uint8Array(4 * 4 * 4)
for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const i = (y * 4 + x) * 4, on = x < 2, white = x === 1
    rgba[i] = rgba[i + 1] = rgba[i + 2] = white ? 255 : 0
    rgba[i + 3] = on ? 255 : 0
}
const p = board.addPicture({ size: 4, rgba: rgba })
const flat = board.addPicture({ size: 4, rgba: new Uint8Array(64).map((_, i) => i % 4 === 3 ? 255 : 200) })
const green = board.addPicture({ size: 4, rgba: new Uint8Array(64).map((_, i) => i % 4 === 1 || i % 4 === 3 ? 255 : 0) })
return { half: stats(p), flat: stats(flat), green: stats(green).value.p50 }`)) as { half: Record<string, unknown>; flat: Record<string, unknown>; green: number }
        expect(v.half).toEqual({ width: 4, height: 4, n: 16, cover: 0.5, alpha: 0.5, mean: "#808080", rgb: [0.5, 0.5, 0.5], value: { min: 0, p10: 0, p50: 1, p90: 1, max: 1 }, hue: null, sat: { mean: 0, p10: 0, p50: 0, p90: 0 }, seam: 0.125 })
        expect(v.flat).toEqual({ width: 4, height: 4, n: 16, cover: 1, alpha: 1, mean: "#c8c8c8", rgb: [0.784, 0.784, 0.784], value: { min: 0.784, p10: 0.784, p50: 0.784, p90: 0.784, max: 0.784 }, hue: null, sat: { mean: 0, p10: 0, p50: 0, p90: 0 }, seam: 0 })
        // Value is Rec. 601 luma, as the nodes read it: pure green 0.587
        // (Rec. 709 would read 0.715).
        expect(v.green).toBe(0.587)
    }))

    test("stats({ file }) reads a reference picture whole, by the same numbers as a node's", () => within(world(), w => {
        const dir = scratchFolder("stats-file")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`const rgba = new Uint8Array(8 * 2 * 4).map((_, i) => i % 4 === 3 ? 255 : (i >> 2) % 8 < 4 ? 40 : 220)
exportImage({ width: 8, height: 2, rgba: rgba }, "ref.png")
let refused = ""
try { stats({ file: "ref.png" }, { size: 4 }) } catch (e) { refused = e.message }
return { file: stats({ file: "ref.png" }), node: stats(board.addPicture({ width: 8, height: 2, rgba: rgba })), refused: refused }`, { dir })) as { file: Record<string, unknown>; node: Record<string, unknown>; refused: string }
        expect(v.file).toEqual(v.node)
        expect(v.file).toMatchObject({ width: 8, height: 2, cover: 1, mean: "#828282" })
        expect(v.refused).toContain("stats of a picture file reads it whole: size is for a node")
    }))
})

describeIf(isGPUAvailable(), "board.add's position and a JavaScript node a script reads", () => {
    test("position { x, y } is the node's place; a number is the node's own param (Histogram Scan's)", () => within(world(), w => {
        const v = ok(w.run(`const h = board.add("histogramScan", { position: 0.3 })
const n = board.add("noise", { position: { x: 900, y: 40 } })
return { h: h.id, n: n.id }`)) as { h: string; n: string }
        const node = (id: string) => w.graph().nodes.find(n => n.id === id)!
        expect(node(v.h).params?.position).toBe(0.3)
        expect(`${node(v.n).x},${node(v.n).y}`).toBe("900,40")
    }))

    test("a wire to a Shader node whose code does not compile names the compile error, not only the missing port", () => within(world(), w => {
        const r = w.run(`const n = board.add("noise")
const s = board.add("sl", { code: "[Wrap(Repeat)] texture2D height;\\nfloat4 main() { float a = 1, b = 2; return float4(a, b, 0, 1); }" })
board.connect(n, [s, "in-height"])`)
        const message = r.data.error?.message ?? ""
        expect(message).toContain(`has no input "in-height"`)
        expect(message).toContain("Its code does not compile, and a port comes from a declaration in it: Line 2")
    }))

    test("a JavaScript node a script reads from runs first, and a picture of one that has not run says why and how", () => within(world(), w => {
        const code = "//@output renderer2d out 16x16\nout.draw((ctx) => { ctx.fillStyle = \"#ff0000\"; ctx.fillRect(0, 0, 16, 16) })"
        const v = ok(w.run(`const js = board.add("javascript", { code: ${JSON.stringify(code)}, name: "Painter" })
const r = board.add("renderer2d")
board.connect([js, "out-out"], r)
const px = pixels(r, { size: 4 }).rgba
return { js: js.id, r: r.id, first: [px[0], px[1], px[2], px[3]] }`)) as { js: string; r: string; first: number[] }
        expect(v.first).toEqual([255, 0, 0, 255])
        // An agent's picture of one a script made but never read: refused,
        // naming the node and the press that runs it.
        const made = ok(w.run(`const js = board.add("javascript", { code: ${JSON.stringify(code)}, name: "Idle" })
const r = board.add("renderer2d")
board.connect([js, "out-out"], r)
return { js: js.id, r: r.id }`)) as { js: string; r: string }
        const refused = w.tool("picture", { nodeId: made.r })
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain(`waits on JavaScript node "Idle" (${made.js}), which has not run yet`)
        expect(refused.text).toContain(`"buttonKey":"run"`)
    }))
})
