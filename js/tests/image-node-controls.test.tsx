// Image Node Context Menu Tests
// Verifies that image-specific context menu items are correctly structured
// and that the ImageAction type covers all operations.

import React, { useRef, useState } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, expectElement, auditLayout, getText } from "./framework"
import { click, elementExists, type as typeText, pressKey, clearInput } from "./framework/utils"
import { useNodeGraphContextMenu } from "../src/node-graph/hooks"
import { CropDialog } from "../src/node-graph/ResizeCropDialog"
import { ResizeDialog } from "../src/node-graph/ResizeDialog"
import { parseDimensions } from "../src/node-graph/parseDimensions"
import { regroupImageNodeMenu, imageNodeMenuItems } from "../src/node-graph/nodeContextMenuExtras"
import type { ContextMenuItem, GraphNode } from "../src/node-graph/types"

// useNodeGraphContextMenu — node menu items

describe("useNodeGraphContextMenu node items", () => {
    function MenuTester({ nodeType, nodeId = "n1" }: { nodeType: string; nodeId?: string }) {
        const nodes: GraphNode[] = [{ id: nodeId, type: nodeType, x: 0, y: 0, params: {} } as GraphNode]
        const nodesRef = useRef(nodes)
        nodesRef.current = nodes
        const connectionsRef = useRef([])
        const selectedNodeIdsRef = useRef(new Set([nodeId]))
        const selectedConnectionIdsRef = useRef(new Set<string>())

        const contextMenu = useNodeGraphContextMenu({
            nodesRef: nodesRef as any,
            connectionsRef: connectionsRef as any,
            selectedNodeIdsRef: selectedNodeIdsRef as any,
            selectedConnectionIdsRef: selectedConnectionIdsRef as any,
            copySelectedNodes: () => {},
            deleteSelectedNodes: () => {},
            zoomToFit: () => {},
            resetZoom: () => {},
            reorderNodes: () => {},
            emitAction: () => {},
        })

        const items = contextMenu.getNodeMenuItems(nodeId)
        const ids = items
            .filter((item): item is Exclude<ContextMenuItem, { separator: true }> => !("separator" in item))
            .map(item => item.id)

        return (
            <View>
                <Text testID="menu-ids">{JSON.stringify(ids)}</Text>
                <Text testID="item-count">{String(items.length)}</Text>
            </View>
        )
    }

    test("node menu includes standard items (cut, copy, frame, bring/send)", () => {
        mountTestHarness(<MenuTester nodeType="image" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).toContain("cut")
        expect(ids).toContain("copy")
        expect(ids).toContain("frame")
        expect(ids).toContain("bring-front")
        expect(ids).toContain("send-back")
    })

    test("standard menu items are the same for any node type", () => {
        mountTestHarness(<MenuTester nodeType="blur" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).toContain("cut")
        expect(ids).toContain("copy")
        expect(ids).toContain("frame")
        expect(ids).toContain("bring-front")
        expect(ids).toContain("send-back")
    })
})

// ImageAction type coverage

describe("ImageAction type coverage", () => {
    test("all image action types are defined", () => {
        const actions: import("../src/node-graph/types").ImageAction[] = [
            { type: "flipH" },
            { type: "flipV" },
            { type: "rotate90" },
            { type: "fill", color: { r: 255, g: 0, b: 0 } },
            { type: "contentAwareFill" },
            { type: "resize", width: 512, height: 512 },
            { type: "crop", width: 256, height: 256, anchorX: 0, anchorY: 0 },
            { type: "toggleLock" },
            { type: "toggleLayers" },
            { type: "openCrop" },
        ]
        expect(actions.length).toBe(10)
    })

    test("crop action anchor values cover all 9 positions", () => {
        const anchors: Array<{ x: -1 | 0 | 1; y: -1 | 0 | 1 }> = []
        for (const y of [-1, 0, 1] as const) {
            for (const x of [-1, 0, 1] as const) {
                anchors.push({ x, y })
            }
        }
        expect(anchors.length).toBe(9)
        for (const anchor of anchors) {
            const action: import("../src/node-graph/types").ImageAction = {
                type: "crop",
                width: 512,
                height: 512,
                anchorX: anchor.x,
                anchorY: anchor.y,
            }
            expect(action.type).toBe("crop")
        }
    })
})

// CropDialog

describe("CropDialog", () => {
    test("renders with current dimensions", () => {
        mountTestHarness(
            <CropDialog
                currentWidth={1024}
                currentHeight={768}
                onConfirm={() => {}}
                onCancel={() => {}}
            />
        )
        expect(getText("resize-crop-current")).toContain("1024")
        expect(getText("resize-crop-current")).toContain("768")
    })

    test("anchor picker is always visible", () => {
        mountTestHarness(
            <CropDialog
                currentWidth={1024}
                currentHeight={768}
                onConfirm={() => {}}
                onCancel={() => {}}
            />
        )
        expect(elementExists("anchor-picker")).toBe(true)
    })
})

// parseDimensions — smart dimension parser

describe("parseDimensions", () => {
    test("single number → square", () => {
        const r = parseDimensions("1024")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(1024)
    })

    test("WxH format", () => {
        const r = parseDimensions("1024x768")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(768)
    })

    test("space-separated", () => {
        const r = parseDimensions("1024 768")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(768)
    })

    test("comma-separated", () => {
        const r = parseDimensions("1024,768")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(768)
    })

    test("k suffix", () => {
        const r = parseDimensions("1k")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(1024)
    })

    test("mixed k suffix", () => {
        const r = parseDimensions("512x1k")
        expect(r?.width).toBe(512)
        expect(r?.height).toBe(1024)
    })

    test("decimal k suffix", () => {
        const r = parseDimensions("1.5k")
        expect(r?.width).toBe(1536)
        expect(r?.height).toBe(1536)
    })

    test("by separator", () => {
        const r = parseDimensions("1024 by 768")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(768)
    })

    test("clamps to 8192 max", () => {
        const r = parseDimensions("10000")
        expect(r?.width).toBe(8192)
    })

    test("clamps to 1 min", () => {
        const r = parseDimensions("0")
        expect(r).toBe(null)
    })

    test("returns null for empty string", () => {
        expect(parseDimensions("")).toBe(null)
    })

    test("returns null for non-numeric input", () => {
        expect(parseDimensions("abc")).toBe(null)
    })

    test("handles whitespace and case", () => {
        const r = parseDimensions("  1K x 2K  ")
        expect(r?.width).toBe(1024)
        expect(r?.height).toBe(2048)
    })
})

// ResizeDialog

describe("ResizeDialog", () => {
    test("renders with current dimensions and pre-fills inputs", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 600, height: 600 }}>
                <ResizeDialog
                    currentWidth={1024}
                    currentHeight={768}
                    onConfirm={() => {}}
                    onCancel={() => {}}
                />
            </View>
        )
        expect(getText("resize-dialog-current")).toContain("1024")
        expect(getText("resize-dialog-current")).toContain("768")
        expectElement("resize-dialog-width").toBeVisible()
        expectElement("resize-dialog-height").toBeVisible()
    })

    test("Confirm dispatches new dimensions when changed", () => {
        let result: { width: number; height: number } | null = null
        mountTestHarness(
            <View testID="root" style={{ width: 600, height: 600 }}>
                <ResizeDialog
                    currentWidth={1024}
                    currentHeight={1024}
                    onConfirm={r => { result = r }}
                    onCancel={() => {}}
                />
            </View>
        )
        clearInput("resize-dialog-width")
        typeText("resize-dialog-width", "2048")
        clearInput("resize-dialog-height")
        typeText("resize-dialog-height", "1536")
        click("resize-dialog-confirm")
        expect(result).not.toBe(null)
        expect(result!.width).toBe(2048)
        expect(result!.height).toBe(1536)
    })

    test("Cancel button calls onCancel", () => {
        let cancelled = false
        mountTestHarness(
            <View testID="root" style={{ width: 600, height: 600 }}>
                <ResizeDialog
                    currentWidth={1024}
                    currentHeight={1024}
                    onConfirm={() => {}}
                    onCancel={() => { cancelled = true }}
                />
            </View>
        )
        click("resize-dialog-cancel")
        expect(cancelled).toBe(true)
    })

    test("preset button sets both width and height", () => {
        let result: { width: number; height: number } | null = null
        mountTestHarness(
            <View testID="root" style={{ width: 600, height: 600 }}>
                <ResizeDialog
                    currentWidth={1024}
                    currentHeight={1024}
                    onConfirm={r => { result = r }}
                    onCancel={() => {}}
                />
            </View>
        )
        click("resize-preset-2048")
        click("resize-dialog-confirm")
        expect(result).not.toBe(null)
        expect(result!.width).toBe(2048)
        expect(result!.height).toBe(2048)
    })

    test("layout audit passes", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 600, height: 600 }}>
                <ResizeDialog
                    currentWidth={1024}
                    currentHeight={768}
                    onConfirm={() => {}}
                    onCancel={() => {}}
                />
            </View>
        )
        click("resize-preset-2048")
        const errors = auditLayout("root").filter(i => i.severity === "error")
        const messages = errors.map(e => `${e.category}/${e.testId}: ${e.message}`).join("\n")
        expect(messages).toBe("")
    })
})

// regroupImageNodeMenu — intent-grouped Image menu (field UX 2026-08-05)

describe("regroupImageNodeMenu", () => {
    const entry = (id: string): ContextMenuItem => ({ id, label: id, onSelect: () => {} })
    const idsOf = (items: ContextMenuItem[]) =>
        items.map(i => ("separator" in i ? "|" : (i as { id: string }).id))

    test("rebuilds the three concatenated sources into intent groups", () => {
        // Simulates the real assembly order: base items, config extras
        // (export/copy image), then the image extras with their own
        // separators sprinkled in.
        const assembled: ContextMenuItem[] = [
            entry("cut"), entry("copy"), entry("paste-pixels"),
            { separator: true }, entry("frame"),
            { separator: true }, entry("convert-to-subgraph"),
            { separator: true }, entry("bring-front"), entry("send-back"),
            { separator: true }, entry("export-image"), entry("copy-image"),
            { separator: true }, entry("toggle-lock"),
            { separator: true }, entry("flip-h"), entry("flip-v"), entry("rotate-90"),
            { separator: true }, entry("resize"), entry("crop"),
            { separator: true }, entry("split-sheet"),
        ]
        expect(idsOf(regroupImageNodeMenu(assembled))).toEqual([
            "cut", "copy", "paste-pixels", "copy-image",
            "|", "flip-h", "flip-v", "rotate-90",
            "|", "resize", "crop",
            "|", "split-sheet", "convert-to-subgraph", "export-image",
            "|", "frame", "bring-front", "send-back", "toggle-lock",
        ])
    })

    test("unknown ids survive in a trailing group; absent ids collapse their slots", () => {
        const assembled: ContextMenuItem[] = [
            entry("copy"), { separator: true }, entry("future-thing"), entry("resize"),
        ]
        expect(idsOf(regroupImageNodeMenu(assembled))).toEqual([
            "copy", "|", "resize", "|", "future-thing",
        ])
    })
})

// imageNodeMenuItems — Fill Layer

describe("imageNodeMenuItems Fill Layer", () => {
    const imageNode = (params: Record<string, unknown>): GraphNode =>
        ({ id: "img", type: "image", x: 0, y: 0, params } as GraphNode)

    function build(node: GraphNode, connections: any[] = []) {
        const calls: Array<{ nodeId: string; layerId: string }> = []
        const items = imageNodeMenuItems(node, {
            connections,
            handleImageAction: () => {},
            getDisplaySize: () => ({ width: 100, height: 100 }),
            openResizeDialog: () => {},
            openSplitSheetDialog: () => {},
            openFillPicker: (nodeId, layerId) => calls.push({ nodeId, layerId }),
        })
        // ContextMenuItem also has a stepper arm with no onSelect/disabled, so
        // narrow past both it and separators to reach plain entries.
        const entries = items.filter(
            (i): i is Extract<ContextMenuItem, { onSelect: () => void }> =>
                !("separator" in i) && !("stepper" in i)
        )
        return { entries, calls, fill: entries.find(i => i.id === "fill-layer") }
    }

    test("offered when the node has an active layer", () => {
        const { fill } = build(imageNode({ activeLayerId: "L1", layers: [{ id: "L1" }] }))
        expect(fill?.label).toBe("Fill Layer\u2026")
    })

    test("absent on a legacy node with no active layer", () => {
        const { fill } = build(imageNode({}))
        expect(fill).toBe(undefined)
    })

    // The load-bearing contract: a `fill` action with no layerId fills EVERY
    // layer. The menu item must name the active layer explicitly.
    test("targets the ACTIVE layer, not all layers", () => {
        const { fill, calls } = build(imageNode({ activeLayerId: "L2", layers: [{ id: "L1" }, { id: "L2" }] }))
        fill?.onSelect?.()
        expect(calls).toEqual([{ nodeId: "img", layerId: "L2" }])
    })

    test("disabled while an upstream input drives the node", () => {
        const node = imageNode({ activeLayerId: "L1" })
        const { fill } = build(node, [{ fromNodeId: "up", fromPortId: "out-image", toNodeId: "img", toPortId: "in-image" }])
        expect(fill?.disabled).toBe(true)
    })

    test("disabled when the node is locked", () => {
        const { fill } = build(imageNode({ activeLayerId: "L1", locked: true }))
        expect(fill?.disabled).toBe(true)
    })

    test("regroups alongside the other pixel operations", () => {
        const entry = (id: string): ContextMenuItem => ({ id, label: id, onSelect: () => {} })
        const out = regroupImageNodeMenu([
            entry("copy"), entry("fill-layer"), entry("flip-h"), entry("resize"),
        ])
        const ids = out.map(i => ("separator" in i ? "|" : (i as { id: string }).id))
        expect(ids).toEqual(["copy", "|", "fill-layer", "flip-h", "|", "resize"])
    })
})
