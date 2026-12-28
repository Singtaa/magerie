// The laser's Alt capture through the SYSTEM clipboard, read back the way
// another app reads it. Every other clipboard test runs on the process-local
// buffer (#590), which has a PNG writer on both platforms, so the Windows gap
// (WindowsClipboard had no SetImagePNG: Alt up copied nothing) passed the
// whole suite. This file is the one place the real writer runs.
//
// Opt-in: it writes the machine's clipboard, and the suite runs on a PC
// someone is using. It keeps what was there and puts it back, pass or fail,
// and checks it did: a picture left behind reads as a laser copy that
// worked. One filtered run by hand:
//   $env:MAGERIE_TEST_SYSTEM_CLIPBOARD = "1"; .\test.ps1 -Filter laser-capture-system-clipboard.test.tsx
// (./test.sh --filter ... with the same variable on the Mac).

import React from "react"
import {
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    pointerSequence,
    describe,
    skip,
    optIn,
    runState,
    readTexture,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { TooltipProvider } from "../src/tooltip"

const systemClipboard = magerie.clipboardIsProcessLocal?.() === false
// The switch is read once per process, so the gate is too.
const OFF = optIn("MAGERIE_TEST_SYSTEM_CLIPBOARD", "1, in one filtered run: it writes the machine's clipboard, then puts it back")

/** What the person had on the clipboard: the image (as a file) or the text
 *  with its HTML and tab-separated flavours, the parts the bindings can
 *  write back. */
interface KeptClipboard {
    imagePath: string
    imageSize: { width: number; height: number } | null
    text: string
    html: string
    tsv: string
}

function imageSize(path: string): { width: number; height: number } | null {
    const img = magerie.gpu?.loadImageFromFile(path)
    if (!img) return null
    magerie.gpu!.releaseTexture(img.textureId)
    return { width: img.width, height: img.height }
}

/** Keeps the clipboard, or says why it cannot be put back as it is. */
function keepClipboard(): KeptClipboard | string {
    if (magerie.getClipboardFilePaths().length > 0) return "the clipboard holds files, which a test cannot put back"
    const flavors = magerie.getClipboardFlavors()
    if (flavors.truncated) return "the clipboard holds a flavour over 50 MB"
    const kept: KeptClipboard = { imagePath: "", imageSize: null, text: "", html: "", tsv: "" }
    if (magerie.hasClipboardImage()) {
        const dest = magerie.fs.join(magerie.fs.tempDir, `laser-sys-kept-${Date.now()}`)
        kept.imagePath = magerie.getClipboardImagePath(dest)
        kept.imageSize = kept.imagePath === "" ? null : imageSize(kept.imagePath)
        if (!kept.imageSize) return "the clipboard holds an image that does not read back"
    } else {
        kept.text = magerie.getClipboardText()
        kept.html = flavors.html
        kept.tsv = flavors.tsv
    }
    return kept
}

/** Puts the kept clipboard back; "" when it reads back as kept, else what differs. */
function putBack(kept: KeptClipboard): string {
    if (kept.imagePath !== "") {
        const wrote = magerie.copyImageToClipboard(kept.imagePath)
        const dest = magerie.fs.join(magerie.fs.tempDir, `laser-sys-back-${Date.now()}`)
        const back = magerie.hasClipboardImage() ? magerie.getClipboardImagePath(dest) : ""
        const size = back === "" ? null : imageSize(back)
        if (back !== "") magerie.fs.delete(back)
        magerie.fs.delete(kept.imagePath)
        if (!wrote || !size) return "the kept image is not on the clipboard"
        if (size.width !== kept.imageSize!.width || size.height !== kept.imageSize!.height) {
            return `the image came back ${size.width}x${size.height}, kept ${kept.imageSize!.width}x${kept.imageSize!.height}`
        }
        return ""
    }
    const wrote = kept.html !== "" || kept.tsv !== ""
        ? magerie.copyToClipboardFlavors({ text: kept.text, html: kept.html || undefined, tsv: kept.tsv || undefined })
        : magerie.copyToClipboard(kept.text)
    if (!wrote) return "the kept text was not written"
    if (magerie.hasClipboardImage()) return "the test's picture is still on the clipboard"
    const text = magerie.getClipboardText()
    return text === kept.text ? "" : `the text came back ${JSON.stringify(text.slice(0, 40))}`
}

function Board() {
    return (
        <SettingsProvider>
            <ThemeProvider>
                <TooltipProvider>
                    <View testID="laser-sys-root" style={{ width: 800, height: 600 }}>
                        <NodeGraph initialGraph={{ nodes: [], connections: [] }} activeDesignTool="laser-pointer" />
                    </View>
                </TooltipProvider>
            </ThemeProvider>
        </SettingsProvider>
    )
}

function drawStroke(points: Array<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }], { flush: "none" })
    for (let i = 1; i < points.length; i++) {
        // The overlay keeps a point at most every 16 ms of WALL clock
        // (LIVE_RENDER_INTERVAL_MS), which the test clock does not move: wait
        // it out per move, as a person's moves arrive.
        const t0 = Date.now()
        while (Date.now() - t0 < 18) { /* spin: the gate reads Date.now() */ }
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
}

function strokeCount(): number {
    return (magerie.getRegisteredTestIds?.() ?? []).filter((id: string) => id.startsWith("laser-stroke-core-")).length
}

/** Pixels of the clipboard's picture in the laser's red glow (#ff1f1f),
 *  read back through the platform reader as a paste would. */
function clipboardRedPixels(): { width: number; height: number; red: number } | null {
    const dest = magerie.fs.join(magerie.fs.tempDir, `laser-sys-${Date.now()}.png`)
    if (magerie.getClipboardImagePath(dest) === "") return null
    const gpu = magerie.gpu!
    const img = gpu.loadImageFromFile(dest)
    magerie.fs.delete(dest)
    if (!img) return null
    const px = readTexture(img.textureId)
    gpu.releaseTexture(img.textureId)
    let red = 0
    for (let y = 0; y < px.height; y++) {
        for (let x = 0; x < px.width; x++) {
            const p = px.at(x, y)
            if (p.r > 200 && p.g < 110 && p.b < 110) red++
        }
    }
    return { width: px.width, height: px.height, red }
}

function altCaptureReachesTheClipboard(): void {
    mountTestHarness(<Board />)
    advanceFrames(2)
    magerie.injectModifierState(magerie.Modifier.Alt)
    advanceFrames(1)
    drawStroke([[150, 200], [200, 230], [260, 260], [320, 300], [380, 330]])
    advanceFrames(60)
    // Liveness: the stroke is held on screen when Alt comes up.
    expect(strokeCount()).toBe(1)

    const before = magerie.getClipboardChangeCount()
    magerie.injectModifierState(0)
    advanceFrames(1)
    expect(magerie.getClipboardChangeCount(), "Alt up wrote the system clipboard").toBeGreaterThan(before)
    expect(magerie.hasClipboardImage()).toBe(true)
    const shot = clipboardRedPixels()
    expect(shot, "the clipboard's image decodes").not.toBe(null)
    expect(Math.min(shot!.width, shot!.height)).toBeGreaterThan(100)
    // The stroke runs about 260 px at the glow's width: hundreds of red
    // pixels, where the board alone has none.
    expect(shot!.red, "the laser's red is in the picture").toBeGreaterThan(200)
}

describe("Laser Alt capture reaches the system clipboard", () => {
    test("Alt up puts the window, strokes included, on the system clipboard", () => {
        if (!systemClipboard) return skip(OFF)
        const kept = keepClipboard()
        if (typeof kept === "string") return skip(runState("shared machine", kept))
        let back = "not put back"
        try {
            altCaptureReachesTheClipboard()
        } finally {
            back = putBack(kept)
            if (back !== "") console.warn(`laser-capture-system-clipboard: the person's clipboard was not put back: ${back}`)
        }
        expect(back, "the person's clipboard is back as it was").toBe("")
    })
})
