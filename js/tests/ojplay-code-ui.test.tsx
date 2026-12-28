// "Copy as OJPlay Code": on a node's right-click menu (the selection, or the
// node) and the board's (the whole board), through the app's own menu
// wrapper; and the Image Exporter's Code option, "Picture" | "Picture +
// OJPlay code", through the real useImageExport hook on the production
// engine: the code lands beside the picture as <name>.ts.

import React, { useEffect } from "react"
import { View } from "magerie-react"
import {
    describe, describeIf, test, expect, mountTestHarness, flushAll, rightClick, rightClickAt, click, getText,
    elementExists, expectElement, auditLayout, advanceFrames, screenshot, stubNative, getRect,
} from "./framework"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { ContextMenuProvider } from "../src/components"
import { SettingsProvider } from "../src/settings"
import { NodeGraphWithContextMenu } from "../src/app/testing"
import { useImageExport, confirmExportPath } from "../src/app"
import type { UseImageExportResult } from "../src/app"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"

/** Noise -> Blur -> Image Exporter, with ids n, b, ex. */
function board(exportParams: Record<string, unknown> = {}): Graph {
    const at = (type: string, id: string, x: number, params: Record<string, unknown>) => {
        const n = createGraphNode({ type: type as never, x, y: 60, id })
        return { ...n, label: id === "n" ? "Height" : id === "b" ? "Soft" : "Export", params: { ...n.params, ...params } }
    }
    return {
        nodes: [
            at("noise", "n", 40, { scale: 4, seed: 7, tile: true, width: 64, height: 64 }),
            at("blur", "b", 340, { radius: 3 }),
            at("export", "ex", 640, exportParams),
        ],
        connections: [
            { id: "c1", fromNodeId: "n", fromPortId: "n-out-image", toNodeId: "b", toPortId: "b-in-image" },
            { id: "c2", fromNodeId: "b", fromPortId: "b-out-image", toNodeId: "ex", toPortId: "ex-in-image" },
        ],
    } as unknown as Graph
}

function mountMenus(onCopy: (selection: readonly string[] | null) => void): void {
    mountTestHarness(
        <SettingsProvider>
            <ContextMenuProvider>
                <View testID="oj-root" style={{ width: 1280, height: 800 }}>
                    <NodeGraphWithContextMenu initialGraph={board()} onRequestExport={() => {}} onRequestCopyOJPlayCode={onCopy} />
                </View>
            </ContextMenuProvider>
        </SettingsProvider>,
    )
    flushAll()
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

describe("Copy as OJPlay Code on the board's menus", () => {
    test("a node's menu has it, laid out cleanly; it copies that node and what feeds it", () => {
        const copies: (readonly string[] | null)[] = []
        mountMenus(s => copies.push(s))
        rightClick("node-title-b")
        magerie.flushLayout()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        expectElement("context-menu").toBeInsideOf("oj-root")
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        expect(menuLabels().includes("Copy as OJPlay Code")).toBe(true)
        screenshot("ojplay-code-node-menu")
        clickMenuItem("Copy as OJPlay Code")
        expect(copies).toEqual([["b"]])
    })

    test("the board's menu has it, for the whole board", () => {
        const copies: (readonly string[] | null)[] = []
        mountMenus(s => copies.push(s))
        const root = getRect("oj-root")
        // Below the nodes: empty board.
        rightClickAt(root.x + 500, root.y + 700)
        magerie.flushLayout()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()
        expect(auditLayout("context-menu").filter(i => i.severity === "error")).toHaveLength(0)
        clickMenuItem("Copy as OJPlay Code")
        expect(copies).toEqual([null])
    })

    test("the Image Exporter shows its Code option, Picture by default", () => {
        mountMenus(() => {})
        expectElement("select-control-ex-code-toggle").toBeVisible()
        expectElement("select-control-ex-code-toggle").toBeInsideOf("oj-root")
        expect(auditLayout("oj-root").filter(i => i.severity === "error")).toHaveLength(0)
        const def = getNodeRegistry().get("export")!
        expect((def.getDefaultParams() as { code?: string }).code).toBe("picture")
        const schema = def.parameters.code as { options: { label: string; value: string }[] }
        expect(schema.options.map(o => o.label)).toEqual(["Picture", "Picture + OJPlay code"])
        screenshot("ojplay-code-exporter-option")
    })
})

interface Ran { engine: NativePipelineEngine; graph: Graph; exportTex: string }

async function run(exportParams: Record<string, unknown>): Promise<Ran> {
    const graph = board(exportParams)
    const registry = getNodeRegistry()
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, { getDefinition: t => registry.get(t) })
    engine.setGraph(graph.nodes as unknown as ExecutableNode[], graph.connections)
    // The person's own earlier pick (export-path-confirm.test.tsx).
    if (typeof exportParams.filePath === "string") confirmExportPath({ documentPath: null, nodeId: "ex" }, exportParams.filePath)
    let exportTex: string | undefined
    engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
        if (r.nodeId === "ex") exportTex = r.outputs.find(o => o.output.type === "image")?.output.handle?.textureId
    })
    await engine.execute()
    if (!exportTex) throw new Error("no export output")
    return { engine, graph, exportTex }
}

function mountHook(ran: Ran): UseImageExportResult {
    let hook: UseImageExportResult | null = null
    function Harness() {
        const result = useImageExport({
            documentName: "rock",
            graphRef: { current: ran.graph },
            dispatchGraphActionRef: { current: (_a: NodeGraphAction) => {} },
            getNodeOutput: (id, port) => ran.engine.getNodeOutput(id, port),
            documentPathRef: { current: null },
            pipeline: ran.engine,
        })
        useEffect(() => { hook = result })
        return null
    }
    mountTestHarness(<Harness />)
    if (!hook) throw new Error("hook not mounted")
    return hook
}

function freshDir(tag: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `ojplay-code-${tag}-${Date.now()}`)
    magerie.fs.mkdir(dir, true)
    return dir
}

describeIf(isGPUAvailable(), "Image Exporter: Picture + OJPlay code", () => {
    test("writes <name>.ts beside the picture: the chain behind the exporter, Edges resolved", async () => {
        const dir = freshDir("with")
        const png = magerie.fs.join(dir, "rock.png")
        const ran = await run({ filePath: png, code: "pictureCode" })
        try {
            stubNative(magerie.dialog, "showAlert", (() => {}) as typeof magerie.dialog.showAlert)
            mountHook(ran).handleExportFromNode("ex")
            expect(magerie.fs.exists(png)).toBe(true)
            const ts = magerie.fs.readFile(magerie.fs.join(dir, "rock.ts"))
            expect(ts.ok).toBe(true)
            const lines = (ts.ok ? ts.value : "").split("\n")
            expect(lines[0]).toBe("// Written by Magerie from rock.mage. Edits here are replaced on the next export.")
            expect(lines.includes("const { blur, noise } = tex.canvas(64)")).toBe(true)
            expect(lines.includes(`const height = noise({ scale: 4, tile: true, seed: 7 })`)).toBe(true)
            // Height tiles, so Auto wraps.
            expect(lines.includes(`const soft = blur(height, { radius: 3, edges: "wrap" })`)).toBe(true)
            expect(lines.includes("export const rock = soft")).toBe(true)
        } finally {
            for (const name of ["rock.png", "rock.ts"]) if (magerie.fs.exists(magerie.fs.join(dir, name))) magerie.fs.delete(magerie.fs.join(dir, name))
            magerie.fs.delete(dir)
            ran.engine.dispose()
        }
    })

    test("Picture writes the picture only", async () => {
        const dir = freshDir("without")
        const png = magerie.fs.join(dir, "rock.png")
        const ran = await run({ filePath: png, code: "picture" })
        try {
            stubNative(magerie.dialog, "showAlert", (() => {}) as typeof magerie.dialog.showAlert)
            mountHook(ran).handleExportFromNode("ex")
            // Liveness: the export ran.
            expect(magerie.fs.exists(png)).toBe(true)
            expect(magerie.fs.exists(magerie.fs.join(dir, "rock.ts"))).toBe(false)
        } finally {
            for (const name of ["rock.png", "rock.ts"]) if (magerie.fs.exists(magerie.fs.join(dir, name))) magerie.fs.delete(magerie.fs.join(dir, name))
            magerie.fs.delete(dir)
            ran.engine.dispose()
        }
    })

    test("Copy as OJPlay Code puts the board's code on the clipboard", async () => {
        // The test binary's clipboard is process-local (#590).
        expect(magerie.clipboardIsProcessLocal?.() ?? false).toBe(true)
        magerie.copyToClipboard("before")
        const ran = await run({ filePath: "rock.png" })
        try {
            const hook = mountHook(ran)
            hook.handleRequestCopyOJPlayCode(["b"])
            const selected = magerie.getClipboardText()
            expect(selected.includes("export { soft }")).toBe(true)
            hook.handleRequestCopyOJPlayCode(null)
            const whole = magerie.getClipboardText()
            expect(whole.includes("export const rock = soft")).toBe(true)
        } finally {
            ran.engine.dispose()
        }
    })
})
