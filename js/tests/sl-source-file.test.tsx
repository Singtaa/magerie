// Copy as .sl / Save as .sl... on a Shader node's right-click menu (SL stage
// 5b). Driven through the app's own menu wrapper (GraphContentArea's
// NodeGraphWithContextMenu): right-click the node's title, click the item. Both hand over the node's source exactly - CRLF and non-ASCII kept,
// no byte-order mark - and Save offers "<label>.sl" in the OS's folder.

import React from "react"
import { View } from "magerie-react"
import {
    describe, test, expect, mountTestHarness, flushAll, rightClick, click, getText, elementExists, expectElement, auditLayout, advanceFrames, screenshot, stubNative,
} from "./framework"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"
import { ContextMenuProvider } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { NodeGraphWithContextMenu } from "../src/app/testing"
import { shaderSourceMenuItems, shaderFileName } from "../src/app"
import { nodeRegistry } from "../src/nodes"

// CRLF line ends and a non-ASCII comment: both must survive byte for byte.
const CODE = "// warm glow, été 色\r\nuniform float warm = 0.2;\r\n\r\nfloat4 main() {\r\n    return float4(warm, 0.3, 0.6, 1);\r\n}\r\n"

function shaderGraph(label: string): Graph {
    const n = createGraphNode({ type: "sl", x: 60, y: 60, id: "shader" })
    return {
        nodes: [{ ...n, label, width: 420, height: 240, params: { ...n.params, code: CODE } }],
        connections: [],
    } as unknown as Graph
}

function mount(label = "ripple"): void {
    mountTestHarness(
        <SettingsProvider>
            <ContextMenuProvider>
                <View testID="sl-root" style={{ width: 1000, height: 700 }}>
                    <NodeGraphWithContextMenu initialGraph={shaderGraph(label)} onRequestExport={() => {}} />
                </View>
            </ContextMenuProvider>
        </SettingsProvider>,
    )
    flushAll()
}

function openNodeMenu(): void {
    rightClick("node-title-shader")
    magerie.flushLayout()
    advanceFrames(2)
}

function menuLabels(): string[] {
    const seen: string[] = []
    for (let i = 0; i < 40; i++) {
        if (elementExists(`context-menu-item-${i}-label`)) seen.push(getText(`context-menu-item-${i}-label`))
    }
    return seen
}

function clickMenuItem(label: string): void {
    for (let i = 0; i < 40; i++) {
        if (!elementExists(`context-menu-item-${i}-label`)) continue
        if (getText(`context-menu-item-${i}-label`) === label) {
            click(`context-menu-item-${i}`)
            flushAll()
            return
        }
    }
    throw new Error(`no "${label}" in the menu; it holds: ${menuLabels().join(", ")}`)
}

type SaveOptions = Parameters<typeof magerie.dialog.showSaveDialog>[0]

describe("Copy as .sl / Save as .sl... on the Shader node's menu", () => {
    test("the node's menu has both items, and the menu is laid out cleanly", () => {
        mount()
        openNodeMenu()
        expectElement("context-menu").toBeVisible()
        expectElement("context-menu").toBeInsideOf("sl-root")
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        // Right after the image export: the node's file actions together.
        const labels = menuLabels()
        const exportAt = labels.indexOf("Export Image...")
        expect(exportAt >= 0).toBe(true)
        expect(labels.slice(exportAt, exportAt + 3)).toEqual(["Export Image...", "Copy as .sl", "Save as .sl..."])
        screenshot("sl-source-menu")
    })

    test("Copy as .sl puts the source on the clipboard exactly", () => {
        // The test binary's clipboard is process-local (#590): nothing here
        // reaches the user's real clipboard.
        expect(magerie.clipboardIsProcessLocal?.() ?? false).toBe(true)
        magerie.copyToClipboard("before")
        mount()
        openNodeMenu()
        clickMenuItem("Copy as .sl")
        expect(magerie.getClipboardText()).toBe(CODE)
    })

    test("Save as .sl... offers <label>.sl and writes the source as UTF-8 with no byte-order mark", () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, `sl-save-${Date.now()}`)
        magerie.fs.mkdir(dir)
        const out = magerie.fs.join(dir, "chosen.sl")
        const offered: SaveOptions[] = []
        try {
            stubNative(magerie.dialog, "showSaveDialog", ((o: SaveOptions, cb: (p: string) => void) => { offered.push(o); cb(out) }) as typeof magerie.dialog.showSaveDialog)
            mount()
            openNodeMenu()
            clickMenuItem("Save as .sl...")
            expect(offered.length).toBe(1)
            expect(offered[0].defaultName).toBe("ripple.sl")
            expect(offered[0].filters?.[0].extensions).toEqual(["sl"])

            const text = magerie.fs.readFile(out)
            expect(text.ok && text.value).toBe(CODE)
            const bytes = magerie.fs.readFileBuffer(out)
            expect(bytes.ok).toBe(true)
            const head = new Uint8Array(bytes.ok ? bytes.value : new ArrayBuffer(0), 0, 3)
            // The comment starts the file: "//", not a BOM (EF BB BF).
            expect([head[0], head[1]]).toEqual([0x2f, 0x2f])
        } finally {
            magerie.fs.delete(out)
        }
    })

    test("a cancelled save writes nothing", () => {
        const realWrite = magerie.fs.writeFile
        let asked = 0
        let writes = 0
        stubNative(magerie.dialog, "showSaveDialog", ((_o: SaveOptions, cb: (p: string) => void) => { asked++; cb("") }) as typeof magerie.dialog.showSaveDialog)
        stubNative(magerie.fs, "writeFile", ((...a: Parameters<typeof realWrite>) => { writes++; return realWrite(...a) }) as typeof magerie.fs.writeFile)
        mount()
        openNodeMenu()
        clickMenuItem("Save as .sl...")
        // Liveness: the dialog was shown, then cancelled.
        expect(asked).toBe(1)
        expect(writes).toBe(0)
    })
})

describe("the .sl items' gate and file name", () => {
    test("no items on a node that is not a Shader node", () => {
        const image = createGraphNode({ type: "image", x: 0, y: 0 }) as GraphNode
        expect(nodeRegistry.has("image")).toBe(true)
        expect(shaderSourceMenuItems(image)).toEqual([])
    })

    test("the file name is the label, made safe, with 'shader' for a blank one", () => {
        const named = (label: string) => ({ id: "s", type: "sl", label, x: 0, y: 0 }) as unknown as GraphNode
        expect(shaderFileName(named("ripple"))).toBe("ripple.sl")
        expect(shaderFileName(named("warm/cool: v2"))).toBe("warm-cool- v2.sl")
        expect(shaderFileName(named("  "))).toBe("shader.sl")
    })
})
