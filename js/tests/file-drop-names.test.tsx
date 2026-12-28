// A dropped file's node is named for the file (not for the kind of node it
// made).
//
// Only the .svg, .lottie and .sl drops ever named their node (each importer
// set it); an image, a video, an animated GIF and an audio file kept the
// type's name ("Image", "Video Proxy", "Audio Source") in every version of
// the drop path. The drop now names every node it makes for its file, in one
// place (useGraphFileDrop), so a new file kind cannot forget. A .mage keeps
// the document's own name (wrapDocumentAsSubgraph).
//
// Real document, real files, magerie.injectFileDrop on the board, one drop each.

import React from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, fileDrop, advanceFrames, getText, repoPath, missing } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { DocumentProvider } from "../src/context"
import { createDocument } from "../src/document"
import type { DocumentHandle } from "../src/document"
import type { NodeGraphAction } from "../src/node-graph"
import { fileName, fileStem } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"

const DIR = () => {
    const d = magerie.fs.join(magerie.fs.tempDir, `file-drop-names-${Date.now()}`)
    magerie.fs.mkdir(d, true)
    return d
}

function writePng(path: string, w = 40, h = 24): boolean {
    const gpu = magerie.gpu
    if (!gpu) return false
    const tex = gpu.createTextureFromRGBA(new Uint8Array(w * h * 4).fill(200), w, h)
    const ok = gpu.exportTexture(tex, path, "png", 100)
    gpu.releaseTexture(tex)
    return ok
}

function writeWav(path: string, seconds: number): boolean {
    const rate = 44100, n = Math.round(seconds * rate)
    const bytes = new Uint8Array(44 + n * 2), view = new DataView(bytes.buffer)
    const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i) }
    ascii(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE"); ascii(12, "fmt ")
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true)
    view.setUint16(34, 16, true); ascii(36, "data"); view.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 20) * 16000), true)
    return magerie.fs.writeFileBuffer(path, bytes.buffer as ArrayBuffer).ok === true
}

/** A 1x1 two-frame GIF (as flipbook-node.test.tsx builds it). */
function twoFrameGif(): ArrayBuffer {
    return new Uint8Array([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
        0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
        0x21, 0xFF, 0x0B, 0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2E, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00,
        0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
        0x21, 0xF9, 0x04, 0x00, 0x14, 0x00, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4C, 0x01, 0x00,
        0x3B,
    ]).buffer
}

/** The undo label of the last drop (dropOne): it names the kind, so a video
 *  or a sound never reads "Import image". */
let lastLabel = ""

/** Drop one file on a fresh board in a real document; the node the drop
 *  added. `inspect` runs while the board and its document are still up. */
async function dropOne(path: string, inspect?: (node: GraphNode) => Promise<void>): Promise<GraphNode | undefined> {
    return (await dropFiles([path], inspect))[0]
}

/** Drop these files together, in one drop; the nodes it added. */
async function dropFiles(paths: string[], inspect?: (node: GraphNode) => Promise<void>): Promise<GraphNode[]> {
    const created = createDocument(magerie.fs.join(DIR(), "board.mage"), "board")
    if (!created.ok) return []
    const doc: DocumentHandle = created.value
    try {
        const added: GraphNode[] = []
        mountTestHarness(
            <DocumentProvider handle={doc}>
                <NodeGraphWithProviders
                    initialGraph={{ nodes: [], connections: [] }}
                    onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") { added.push(...(a as { nodes: GraphNode[] }).nodes); lastLabel = (a as { label?: string }).label ?? "" } }}
                />
            </DocumentProvider>,
        )
        advanceFrames(3)
        expect(fileDrop("node-graph", paths)).toBe(true)
        const start = Date.now()
        while (added.length === 0 && Date.now() - start < 8000) { await new Promise(r => setTimeout(r, 5)); flushAll() }
        flushAll()
        if (added[0] && inspect) await inspect(added[0])
        return added
    } finally { doc.close() }
}

// Two pictures dropped together land side by side, not stacked.
describe("pictures dropped together", () => {
    test("two land side by side on one line, apart, the drop point between them", async () => {
        const dir = DIR()
        const wide = magerie.fs.join(dir, "Front.png"), tall = magerie.fs.join(dir, "Side.png")
        if (!writePng(wide, 80, 40) || !writePng(tall, 30, 60)) return skip(missing("gpu-png-export"))
        const nodes = await dropFiles([wide, tall])
        expect(nodes.map(n => n.label)).toEqual(["Front", "Side"])
        const [a, b] = nodes.map(n => ({ x: n.x, y: n.y, w: n.width!, h: n.height! }))
        // Left to right, a gap between, none overlapping.
        expect(b.x).toBeGreaterThan(a.x + a.w)
        expect(b.x - (a.x + a.w)).toBeLessThan(100)
        // Centred on one line.
        expect(Math.abs(a.y + a.h / 2 - (b.y + b.h / 2))).toBeLessThan(1)
    })

    test("five wrap into rows; no two overlap", async () => {
        const dir = DIR()
        const paths = [1, 2, 3, 4, 5].map(i => magerie.fs.join(dir, `Ref ${i}.png`))
        for (const p of paths) if (!writePng(p)) return skip(missing("gpu-png-export"))
        const nodes = await dropFiles(paths)
        expect(nodes.length).toBe(5)
        for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
            const p = nodes[i], q = nodes[j]
            const apart = p.x + p.width! <= q.x || q.x + q.width! <= p.x || p.y + p.height! <= q.y || q.y + q.height! <= p.y
            expect(apart).toBe(true)
        }
        expect(new Set(nodes.map(n => Math.round(n.y))).size).toBe(2)
    })
})

describe("a dropped file's node is named for the file", () => {
    test("an image", async () => {
        const path = magerie.fs.join(DIR(), "Sunset Beach.png")
        if (!writePng(path)) return skip(missing("gpu-png-export"))
        const node = await dropOne(path)
        expect([node?.type, node?.label, lastLabel]).toEqual(["image", "Sunset Beach", "Import image"])
    })

    test("a video", async () => {
        if (!magerie.video?.isAvailable()) return skip(missing("video"))
        const src = repoPath("js/tests/fixtures/video/tiny.mp4")
        const path = magerie.fs.join(DIR(), "Drone Shot.mp4")
        const bytes = magerie.fs.readFileBuffer(src)
        if (!bytes.ok) throw new Error(`${src}: ${bytes.error.message}`)
        const wrote = magerie.fs.writeFileBuffer(path, bytes.value)
        if (!wrote.ok) throw new Error(`${path}: ${wrote.error.message}`)
        const node = await dropOne(path)
        expect([node?.type, node?.label, lastLabel]).toEqual(["videoProxy", "Drone Shot", "Import video"])
    })

    test("an animated GIF (a Flipbook where the platform decodes frames, else an Image)", async () => {
        const path = magerie.fs.join(DIR(), "Spinner Loop.gif")
        const wrote = magerie.fs.writeFileBuffer(path, twoFrameGif())
        if (!wrote.ok) throw new Error(`${path}: ${wrote.error.message}`)
        const node = await dropOne(path)
        expect(["flipbook", "image"].includes(node?.type ?? "")).toBe(true)
        expect(node?.label).toBe("Spinner Loop")
    })

    test("a .csv: a Spreadsheet holding the table, BOM dropped; a semicolon CSV splits on semicolons", async () => {
        const path = magerie.fs.join(DIR(), "Print Run.csv")
        expect(magerie.fs.writeFile(path, "\ufeffSize,Copies\nA3,40\n\"A4, folded\",120\n").ok).toBe(true)
        try {
            const node = await dropOne(path)
            expect([node?.type, node?.label]).toEqual(["spreadsheet", "Print Run"])
            const sheet = peekSheetForNode(node!.id)!
            expect([1, 2, 3].map(r => magerie.sheet!.content(sheet, 0, r, 1))).toEqual(["Size", "A3", "A4, folded"])
            expect(magerie.sheet!.formattedValue(sheet, 0, 3, 2)).toBe("120")

            const semi = magerie.fs.join(DIR(), "Prix.csv")
            expect(magerie.fs.writeFile(semi, "Article;Prix\nThe;3,5\n").ok).toBe(true)
            const fr = await dropOne(semi)
            expect(magerie.sheet!.content(peekSheetForNode(fr!.id)!, 0, 2, 2)).toBe("3,5")
        } finally {
            releaseAllSheets()
        }
    })

    test("an .xlsx: a Spreadsheet holding the workbook, its formulas recalculated", async () => {
        const src = repoPath("js/tests/fixtures/spreadsheet/openpyxl-example.xlsx")
        const bytes = magerie.fs.readFileBuffer(src)
        if (!bytes.ok) throw new Error(`${src}: ${bytes.error.message}`)
        const path = magerie.fs.join(DIR(), "Quarter Plan.xlsx")
        const wrote = magerie.fs.writeFileBuffer(path, bytes.value)
        if (!wrote.ok) throw new Error(`${path}: ${wrote.error.message}`)
        try {
            const node = await dropOne(path)
            expect([node?.type, node?.label, lastLabel]).toEqual(["spreadsheet", "Quarter Plan", "Import table"])
            const sheet = peekSheetForNode(node!.id)!
            expect([magerie.sheet!.formattedValue(sheet, 0, 1, 1), magerie.sheet!.formattedValue(sheet, 0, 2, 1)]).toEqual(["Hello, World!", "2"])
        } finally {
            releaseAllSheets()
        }
    })

    test("a .wav", async () => {
        if (!magerie.video?.isAvailable()) return skip(missing("video"))
        const path = magerie.fs.join(DIR(), "Rain Loop.wav")
        if (!writeWav(path, 1)) throw new Error("wav write failed")
        const node = await dropOne(path)
        expect([node?.type, node?.label, lastLabel]).toEqual(["audioSource", "Rain Loop", "Import audio"])
    })
})

// The Audio Source body named its file from `assetRef`, which since audio is
// embedded (July) is "assets/<id>": the body showed the asset id. It reads the
// document's record of the file the asset came from instead (Image and
// Flipbook bodies show no file name, so only this body had it).
describe("the Audio Source body shows the dropped file's name", () => {
    test("a .wav dropped as Rain Loop.wav shows Rain Loop.wav, not its asset id", async () => {
        if (!magerie.video?.isAvailable()) return skip(missing("video"))
        const path = magerie.fs.join(DIR(), "Rain Loop.wav")
        if (!writeWav(path, 1)) throw new Error("wav write failed")
        let shown: string | undefined
        const node = await dropOne(path, async (n) => {
            for (let i = 0; i < 40 && shown === undefined; i++) {
                flushAll()
                try { shown = getText(`audio-source-name-${n.id}`) } catch { await new Promise(r => setTimeout(r, 5)) }
            }
        })
        const ref = (node?.params as { assetRef?: string } | undefined)?.assetRef ?? ""
        expect(ref.startsWith("assets/")).toBe(true)
        expect(shown).toBe("Rain Loop.wav")
    })
})

describe("a file's name from its path", () => {
    test("either separator, so a Windows path reads like a Mac one", () => {
        expect(fileName("/Users/me/Music/Rain Loop.wav")).toBe("Rain Loop.wav")
        expect(fileName("C:\\Users\\me\\Videos\\Drone Shot.mp4")).toBe("Drone Shot.mp4")
        expect(fileStem("C:\\Users\\me\\Videos\\Drone Shot.mp4")).toBe("Drone Shot")
        // Only the last extension goes; a dotfile keeps its name.
        expect([fileStem("/a/b/scene.v2.png"), fileStem("/a/.hidden")]).toEqual(["scene.v2", ".hidden"])
    })
})
