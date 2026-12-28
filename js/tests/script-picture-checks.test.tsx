// A script's picture checks: stats, picture.compare and picture.edges in
// one call each, inside a mask (a picture or a channel rule), a box, named
// regions and bands, measured natively (core/imaging/PictureMeasure.h) so no
// pixel comes into the script. Pinned: the edge measures equal a game
// judge's hfedge.py number for number on a picture built here (its numbers
// recorded from hfedge.py's own measure and measure_model, scipy 1.x); a
// rule, a box, a mask picture, regions and bands select the pixels they
// name; compare's changed share, box and bands; and refusals in words (a
// rule it cannot read quoted, a mask of another size, an unknown option).
// The checks of picture files need no GPU. picture.sheet (GPU): a file's
// crop zoomed pixel for pixel, blind keys and a Text Image title cell.

import { describeIf, test, expect, scratchFolder, repoPath } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { world, within, ok } from "./test-helpers/scriptWorld"

// The parity picture, 48 x 40, all integers: a ramp, a three-column bar, a
// small hash, a flat patch; the mask an ellipse. hfedge.py reads the same.
const PICTURE = `const W = 48, H = 40
const rgba = new Uint8Array(W * H * 4), mask = new Uint8Array(W * H * 4)
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bar = x >= 30 && x < 33 ? 80 : 0
    let r = Math.min(255, Math.max(0, 40 + 3 * x + 2 * y + bar + (x * 31 + y * 17 + x * y) % 9))
    let g = Math.min(255, Math.max(0, r - 20 - y % 5))
    let b = (x * 7 + y * 11) % 64 + 30
    if (x >= 8 && x < 16 && y >= 14 && y < 26) { r = 120; g = 100; b = 60 }
    const i = (y * W + x) * 4
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255
    const inside = (x - 24) * (x - 24) * 225 + (y - 20) * (y - 20) * 324 <= 72900 ? 255 : 0
    mask[i] = mask[i + 1] = mask[i + 2] = inside; mask[i + 3] = 255
}
exportImage({ width: W, height: H, rgba: rgba }, "pic.png")
exportImage({ width: W, height: H, rgba: mask }, "mask.png")
`

// hfedge.py measure(L, binary_erosion(mask), 31.875) and measure_model(L,
// mask, _, 31.875, 2.5); hard as a share, blotch over 255, sobel over 255.
const HFEDGE = {
    n: 747, hard: 0.13654618473895583, sharp: 1.937226022032586, streakU: -0.02725546279920601, streakV: 0.8020636080897555,
    flat: 0.0428380187416332, blotch: 0.03754071189447113, blotchLarge: 0.030465084819866133,
    sobel: { p50: 0.0312377094938989, p90: 0.22674906149381405, p99: 0.3066704665492932, max: 0.3147672198364741 },
}
const HFEDGE_MODEL = {
    n: 747, hard: 0.13654618473895583, sharp: 1.937226022032586, streakU: -0.025496643619147726, streakV: 0.8453915278688666,
    flat: 0.05184804928131417, blotch: 0.03744326411555974, blotchLarge: 0.030306541206474615,
}

function expectClose(got: Record<string, unknown>, want: Record<string, unknown>, path = ""): void {
    for (const [k, v] of Object.entries(want)) {
        const g = got[k]
        if (typeof v === "number") {
            expect(`${path}${k} ${typeof g === "number" && Math.abs(g - v) <= 2e-6 ? "matches" : `is ${String(g)}, hfedge ${v}`}`).toBe(`${path}${k} matches`)
        } else {
            expectClose(g as Record<string, unknown>, v as Record<string, unknown>, `${path}${k}.`)
        }
    }
}

// 4 x 4: the left half red, the right half grey; a mask of the top two rows.
const HALVES = `const rgba = new Uint8Array(64), top = new Uint8Array(64)
for (let i = 0; i < 16; i++) {
    const x = i % 4, red = x < 2
    rgba.set(red ? [255, 0, 0, 255] : [128, 128, 128, 255], i * 4)
    top.set(i < 8 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4)
}
exportImage({ width: 4, height: 4, rgba: rgba }, "halves.png")
exportImage({ width: 4, height: 4, rgba: top }, "top.png")
exportImage({ width: 2, height: 2, rgba: new Uint8Array(16).fill(255) }, "small.png")
`

describeIf(!!magerie.imaging?.measurePicture, "picture checks of picture files (no GPU)", () => {
    // `magerie run --help` prints magerie-run-recipe.txt, and the MCP
    // instructions point at it: its example must run as printed.
    test("the run --help recipe's check.js runs as printed: an exact crop to a file, stats in a box and a mask, compare", () => within(world(), w => {
        const dir = scratchFolder("checks-recipe")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const read = magerie.fs.readFile(repoPath("assets/terminal/bin/magerie-run-recipe.txt"))
        expect(read.ok).toBe(true)
        // A Windows checkout writes the .txt with CRLF (core.autocrlf).
        const lines = (read.ok ? read.value : "").split(/\r?\n/)
        const start = lines.findIndex(l => l.trim() === "// check.js")
        const end = lines.findIndex((l, i) => i > start && l === "  }")
        expect(start > 0 && end > start).toBe(true)
        const recipe = lines.slice(start + 1, end + 1).map(l => l.slice(2)).join("\n")
        // shot.png 128 x 200: the top half red, the bottom grey, so the crop
        // (rows 100-199) is the grey half; a.png and b.png differ in one pixel.
        const v = ok(w.run(`const W = 128, H = 200, rgba = new Uint8Array(W * H * 4)
for (let i = 0; i < W * H; i++) rgba.set(i < W * 100 ? [200, 40, 40, 255] : [90, 90, 90, 255], i * 4)
exportImage({ width: W, height: H, rgba: rgba }, "shot.png")
const one = new Uint8Array(16).fill(255)
exportImage({ width: 2, height: 2, rgba: one }, "a.png")
one.set([0, 0, 0, 255], 0)
exportImage({ width: 2, height: 2, rgba: one }, "b.png")
const answer = (() => {
${recipe}
})()
const crop = pixels({ file: "crop.png" })
return Object.assign(answer, { crop: { width: crop.width, height: crop.height, first: Array.from(crop.rgba.subarray(0, 4)), last: Array.from(crop.rgba.subarray(crop.rgba.length - 4)) } })`, { dir })) as Record<string, Record<string, unknown>>
        expect(v.crop).toEqual({ width: 128, height: 100, first: [90, 90, 90, 255], last: [90, 90, 90, 255] })
        expect(v.corner).toMatchObject({ n: 4096, mean: "#c82828" })
        expect(v.reddish).toMatchObject({ n: 12800, mean: "#c82828" })
        // The grey's value is 0.35, over 0.2: the box's 64 x 64 red.
        expect(v.both).toMatchObject({ n: 4096, mean: "#c82828" })
        expect(v.diff).toMatchObject({ n: 4, changed: 0.25 })
    }))

    test("edges inside a mask equals the judge's hfedge.py, on the picture and stretched as on the model", () => within(world(), w => {
        const dir = scratchFolder("checks-edges")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`${PICTURE}
const where = { mask: { file: "mask.png" }, erode: 1, hard: 0.125 }
return { sheet: picture.edges({ file: "pic.png" }, where), model: picture.edges({ file: "pic.png" }, Object.assign({ stretch: 2.5 }, where)) }`, { dir })) as { sheet: Record<string, unknown>; model: Record<string, unknown> }
        expectClose(v.sheet, HFEDGE)
        expectClose(v.model, HFEDGE_MODEL)
        expect(`${v.sheet.width}x${v.sheet.height}`).toBe("48x40")
    }))

    test("stats reads inside a channel rule, a box, a mask picture, named regions and bands", () => within(world(), w => {
        const dir = scratchFolder("checks-stats")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`${HALVES}
const f = { file: "halves.png" }
return {
    whole: stats(f),
    red: stats(f, { mask: "r > 1.25*g" }),
    box: stats(f, { box: { x: 2, y: 0, width: 2, height: 4 } }),
    top: stats(f, { mask: { file: "top.png" } }),
    both: stats(f, { mask: "r > 1.25 g and l < 0.5", box: { x: 0, y: 0, width: 1, height: 4 } }),
    bands: stats(f, { columns: 2, rows: 4 }),
    regions: stats(f, { regions: { red: { mask: "r > 1.25*g" }, top: { box: { x: 0, y: 0, width: 4, height: 1 } } } }),
}`, { dir })) as Record<string, Record<string, unknown>>
        expect(v.whole).toMatchObject({ width: 4, height: 4, n: 16, cover: 1, alpha: 1, mean: "#c04040", hue: 0 })
        expect(typeof v.whole.seam).toBe("number")
        expect(v.red).toMatchObject({ n: 8, mean: "#ff0000", rgb: [1, 0, 0], hue: 0, sat: { mean: 1, p10: 1, p50: 1, p90: 1 } })
        expect(v.red.seam).toBe(undefined)
        expect(v.box).toMatchObject({ n: 8, mean: "#808080", hue: null, sat: { mean: 0, p10: 0, p50: 0, p90: 0 }, value: { min: 0.502, p50: 0.502, max: 0.502 } })
        expect(v.top).toMatchObject({ n: 8, mean: "#c04040" })
        // Red's luma is 0.299: under 0.5, inside the one-column box.
        expect(v.both).toMatchObject({ n: 4, mean: "#ff0000" })
        const cols = v.bands.columns as Array<Record<string, unknown>>
        expect(cols.map(c => `${c.x}+${c.width} ${c.n} ${c.mean}`)).toEqual(["0+2 8 #ff0000", "2+2 8 #808080"])
        expect((v.bands.rows as Array<Record<string, unknown>>).map(r => `${r.y} ${r.n} ${r.mean}`)).toEqual(["0 4 #c04040", "1 4 #c04040", "2 4 #c04040", "3 4 #c04040"])
        const regions = v.regions.regions as Record<string, Record<string, unknown>>
        expect(`${regions.red.n} ${regions.red.mean} ${regions.top.n} ${regions.top.mean}`).toBe("8 #ff0000 4 #c04040")
    }))

    test("compare gives the changed share, the step, the luma shift and the box, per band", () => within(world(), w => {
        const dir = scratchFolder("checks-compare")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`${HALVES}
const after = pixels({ file: "halves.png" }).rgba
after.set([255, 255, 255, 255], (1 * 4 + 2) * 4)
after.set([140, 128, 128, 255], (3 * 4 + 3) * 4)
exportImage({ width: 4, height: 4, rgba: after }, "after.png")
const a = { file: "halves.png" }, b = { file: "after.png" }
return { all: picture.compare(a, b, { columns: 2 }), over: picture.compare(a, b, { threshold: 0.1 }), same: picture.compare(a, a) }`, { dir })) as Record<string, Record<string, unknown>>
        expect(v.all).toMatchObject({ n: 16, changed: 0.125, maxDiff: 0.498039, box: { x: 2, y: 1, width: 2, height: 3 } })
        // The steps: 127 in r, g and b (grey to white) and 12 in r. meanDiff is
        // the plain mean over R, G and B (393 / (3 x 16 x 255)); meanMaxStep
        // each pixel's largest step, averaged ((127 + 12) / (16 x 255)).
        expect(v.all).toMatchObject({ meanDiff: 0.032108, meanMaxStep: 0.034069, channels: { r: 0.034069, g: 0.031127, b: 0.031127, a: 0 } })
        expect((v.all.columns as Array<Record<string, unknown>>).map(c => `${c.x} ${c.changed}`)).toEqual(["0 0", "2 0.25"])
        // The 12 step (0.047) is under 0.1; the white pixel's 127 is over.
        expect(v.over).toMatchObject({ changed: 0.0625, box: { x: 2, y: 1, width: 1, height: 1 } })
        expect(v.same).toMatchObject({ changed: 0, maxDiff: 0, valueShift: 0, box: null })
        expect(v.all.valueShift as number).toBeGreaterThan(0)
    }))

    test("a rule it cannot read, a mask of another size, a node option on a file and an unknown option are refused in words", () => within(world(), w => {
        const dir = scratchFolder("checks-refusals")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`${HALVES}
const f = { file: "halves.png" }, out = []
for (const call of [
    () => stats(f, { mask: "r > banana" }),
    () => stats(f, { mask: "r >" }),
    () => stats(f, { mask: { file: "small.png" } }),
    () => stats(f, { size: 4 }),
    () => stats(f, { treshold: 1 }),
    () => picture.edges(f, { stretch: 40 }),
    () => picture.compare(f, { file: "small.png" }),
    () => picture.compare(f),
]) { try { call(); out.push("") } catch (e) { out.push(e.message) } }
return out`, { dir })) as string[]
        expect(v[0]).toContain(`mask rule "r > banana": `)
        expect(v[0]).toContain("channels r g b a l h s v")
        expect(v[1]).toContain(`mask rule "r >": a term is missing`)
        expect(v[2]).toContain("the mask is 2x2 and the picture 4x4")
        expect(v[3]).toContain("stats of a picture file reads it whole: size is for a node")
        expect(v[4]).toContain("stats takes no option treshold")
        expect(v[5]).toContain("stretch is 0.1 to 16")
        expect(v[6]).toContain("picture.compare: the pictures are 4x4 and 2x2")
        expect(v[7]).toContain("picture.compare takes two pictures")
    }))
})

describeIf(isGPUAvailable(), "picture checks of nodes", () => {
    test("a node reads at size 256 unless given, a mask node lands on its pixels, and compare reads both at one size", () => within(world(), w => {
        const v = ok(w.run(`const red = board.add("solidColor", { color: "#ff0000", width: 64, height: 64 })
const left = new Uint8Array(64 * 64 * 4).map((_, i) => i % 4 === 3 || ((i >> 2) % 64) < 32 ? 255 : 0)
const half = board.addPicture({ width: 64, height: 64, rgba: left })
const s = stats(red, { mask: half, size: 32 })
const plain = stats(red)
const c = picture.compare(red, board.add("solidColor", { color: "#ff0000", width: 64, height: 64 }), { size: 16 })
return { s: s, plain: plain, c: c }`)) as Record<string, Record<string, unknown>>
        expect(`${v.s.width}x${v.s.height}`).toBe("32x32")
        // The mask's left half, read at the source's 32.
        expect(v.s.n).toBe(512)
        expect(v.s.mean).toBe("#ff0000")
        expect(`${v.plain.width} ${v.plain.n}`).toBe("64 4096")
        expect(v.c).toMatchObject({ width: 16, n: 256, changed: 0 })
    }))

    test("picture.sheet: a picture file's crop zoomed pixel for pixel, centred in its cell", () => within(world(), w => {
        const dir = scratchFolder("checks-sheet-zoom")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`const rgba = new Uint8Array(8 * 8 * 4)
for (let i = 0; i < 64; i++) rgba.set([(i % 8) * 30, Math.floor(i / 8) * 30, 100, 255], i * 4)
exportImage({ width: 8, height: 8, rgba: rgba }, "grid.png")
const sheet = picture.sheet({ cells: [[{ file: "grid.png", crop: { x: 2, y: 3, width: 2, height: 2 }, zoom: 4 }]], size: 16, gap: 0, file: "sheet.png" })
const p = pixels({ file: "sheet.png" })
const at = (x, y) => Array.from(p.rgba.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)).join(" ")
return { size: p.width + "x" + p.height, cell: sheet.cells[0][0].file, px: [at(4, 4), at(7, 7), at(8, 4), at(11, 7), at(4, 8), at(3, 4), at(12, 12)] }`, { dir })) as { size: string; cell: string; px: string[] }
        expect(v.size).toBe("16x16")
        expect(v.cell.endsWith("grid.png")).toBe(true)
        // The crop's four pixels, each a 4 x 4 block from (4, 4); the ground round it.
        expect(v.px).toEqual(["60 90 100", "60 90 100", "90 90 100", "90 90 100", "60 120 100", "38 38 38", "38 38 38"])
    }))

    test("picture.sheet blind: the cells shuffled and lettered, the key answered, a seed repeating it; a Text Image node is a title cell", () => within(world(), w => {
        const dir = scratchFolder("checks-sheet-blind")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`const one = (rgb) => { const a = new Uint8Array(16 * 16 * 4); for (let i = 0; i < 256; i++) a.set([rgb[0], rgb[1], rgb[2], 255], i * 4); return a }
exportImage({ width: 16, height: 16, rgba: one([255, 0, 0]) }, "red.png")
exportImage({ width: 16, height: 16, rgba: one([0, 255, 0]) }, "green.png")
exportImage({ width: 16, height: 16, rgba: one([0, 0, 255]) }, "blue.png")
const files = [{ file: "red.png" }, { file: "green.png" }, { file: "blue.png" }]
const ask = { nodes: files, labels: ["red", "green", "blue"], size: 32, blind: true, seed: 7 }
const first = picture.sheet(Object.assign({ file: "blind.png" }, ask)), again = picture.sheet(ask)
// Each lettered cell's colour, read off the sheet the judge sees.
const seen = first.cells.map(row => row[0]).map(c => stats({ file: "blind.png" }, { box: { x: c.x, y: c.y, width: c.size, height: c.size } }).mean)
const title = board.add("textImage", { content: "Run 7", fontSize: 24 })
const titled = picture.sheet({ cells: [[{ node: title }], [{ file: "red.png", label: "red" }]], size: 64, file: "titled.png" })
const t = titled.cells[0][0]
return { key: first.key, again: again.key, seen: seen, title: stats({ file: "titled.png" }, { box: { x: t.x, y: t.y, width: t.size, height: t.size } }).value.max }`, { dir })) as { key: Record<string, string>; again: Record<string, string>; seen: string[]; title: number }
        expect(Object.keys(v.key)).toEqual(["A", "B", "C"])
        expect(Object.values(v.key).sort()).toEqual(["blue", "green", "red"])
        expect(v.again).toEqual(v.key)
        // A is the first cell, B the second: each shows the colour its key names.
        const colour: Record<string, string> = { red: "#ff0000", green: "#00ff00", blue: "#0000ff" }
        expect(v.seen).toEqual(["A", "B", "C"].map(l => colour[v.key[l]]))
        // White text on the dark ground.
        expect(v.title).toBeGreaterThan(0.9)
    }))

    test("picture.sheet refuses a zoom its cell cannot hold, a crop past the picture, a node and a file in one cell, and a file outside the folder", () => within(world(), w => {
        const dir = scratchFolder("checks-sheet-refusals")
        expect(magerie.fs.mkdir(dir, true).ok).toBe(true)
        const v = ok(w.run(`exportImage({ width: 8, height: 8, rgba: new Uint8Array(256).fill(255) }, "white.png")
const red = board.add("solidColor", { color: "#ff0000", width: 8, height: 8 }), out = []
for (const call of [
    () => picture.sheet({ cells: [[{ file: "white.png", zoom: 4 }]], size: 16 }),
    () => picture.sheet({ cells: [[{ file: "white.png", crop: { x: 4, y: 4, width: 8, height: 2 } }]] }),
    () => picture.sheet({ cells: [[{ node: red, file: "white.png" }]] }),
    () => picture.sheet({ cells: [[{ file: "/etc/hosts.png" }]] }),
    () => picture.sheet({ cells: [[{ file: "white.png", zoom: 1.5 }]] }),
]) { try { call(); out.push("") } catch (e) { out.push(e.message) } }
return out`, { dir })) as string[]
        expect(v[0]).toContain("8x8 at zoom 4 is 32x32 px, past the cell's 16: ask size 32 or a crop")
        expect(v[1]).toContain("its crop 8x2 at 4, 4 runs past the picture, 8x8")
        expect(v[2]).toContain("has nodeId and file: a cell is one picture")
        expect(v[3]).toContain("is an absolute path")
        expect(v[4]).toContain("zoom is a whole number 1-16")
    }))
})
