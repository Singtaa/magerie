// ExportModal + Right-Click "Export Image..." Tests
// Covers the modal itself (format selection, quality slider, confirm/cancel)
// and the context-menu predicate that decides which nodes get the action.

import React, { useRef, useState } from "react"
import { describe, test, expect, getText } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { ExportModal } from "../src/app"
import type { ExportFormat } from "../src/app"
import {
    mountTestHarness,
    advanceFrames,
    click,
    elementExists,
    pressKey,
    getElement,
    expectElement,
    auditLayout,
} from "./framework"
import { useNodeGraphContextMenu } from "../src/node-graph/hooks"
import { getNodeRegistry } from "../src/nodes"
import { isWindowsPlatform } from "../src/utils"
import type { ContextMenuItem, GraphNode } from "../src/node-graph/types"

declare const magerie: {
    injectClick: (x: number, y: number) => boolean
    findElementByTestId: (testId: string) => { getScreenRect?: () => { x: number; y: number; width: number; height: number } } | undefined
    flushLayout: () => void
}

function TestHarness() {
    const [show, setShow] = useState(false)
    const [result, setResult] = useState<string>("")

    return (
        <View testID="test-harness" style={{ flex: 1, padding: 20 }}>
            <Pressable testID="trigger-button" onPress={() => setShow(true)}>
                <Text>Show Export Modal</Text>
            </Pressable>
            <Text testID="result-text">{result}</Text>
            {show && (
                <ExportModal
                    sourceLabel="From: Crop"
                    onExport={(format: ExportFormat, quality: number) => {
                        setShow(false)
                        setResult(`export:${format}:${quality}`)
                    }}
                    onCancel={() => {
                        setShow(false)
                        setResult("cancelled")
                    }}
                />
            )}
        </View>
    )
}

describe("ExportModal", () => {
    test("renders with PNG selected and quality slider hidden", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        expect(elementExists("export-modal")).toBe(false)

        click("trigger-button")
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(true)
        expect(elementExists("export-modal-format-png")).toBe(true)
        expect(elementExists("export-modal-format-jpeg")).toBe(true)
        expect(elementExists("export-modal-format-webp")).toBe(true)
        expect(elementExists("export-modal-format-tiff")).toBe(true)
        // EXR cannot be written on Windows, so it is not offered there (#888).
        expect(elementExists("export-modal-format-exr")).toBe(!isWindowsPlatform())
        // Quality row hidden for PNG (lossless)
        expect(elementExists("export-modal-quality-row")).toBe(false)
    })

    test("selecting JPEG reveals quality slider", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)
        expect(elementExists("export-modal-quality-row")).toBe(false)

        click("export-modal-format-jpeg")
        advanceFrames(3)

        expect(elementExists("export-modal-quality-row")).toBe(true)
        expect(getText("export-modal-quality-value")).toBe("90")
    })

    test("switching back to PNG hides quality slider", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        click("export-modal-format-webp")
        advanceFrames(3)
        expect(elementExists("export-modal-quality-row")).toBe(true)

        click("export-modal-format-png")
        advanceFrames(3)
        expect(elementExists("export-modal-quality-row")).toBe(false)
    })

    test("clicking Cancel calls onCancel", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        click("export-modal-cancel")
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("clicking Export calls onExport with current format and quality", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        // Default = png, quality 90 (unused for PNG but passed through)
        click("export-modal-confirm")
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(false)
        expect(getText("result-text")).toBe("export:png:90")
    })

    test("Export emits selected format after switching", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        click("export-modal-format-jpeg")
        advanceFrames(3)
        click("export-modal-confirm")
        advanceFrames(3)

        expect(getText("result-text")).toBe("export:jpeg:90")
    })

    test("backdrop click calls onCancel", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        const backdropRect = magerie.findElementByTestId("export-modal-backdrop")?.getScreenRect?.()
        expect(backdropRect !== undefined).toBe(true)
        if (backdropRect) {
            magerie.injectClick(backdropRect.x + 10, backdropRect.y + 10)
        }
        magerie.flushLayout()
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("Escape key cancels", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        pressKey("Escape", "Escape")
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(false)
        expect(getText("result-text")).toBe("cancelled")
    })

    test("Enter key confirms with current settings", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        pressKey("Enter", "Enter")
        advanceFrames(3)

        expect(elementExists("export-modal")).toBe(false)
        expect(getText("result-text")).toBe("export:png:90")
    })
})

// Right-click "Export Image..." menu item — predicate + integration
//
// The wrapper in index.tsx adds an "Export Image..." item for any node whose
// definition exposes an image output port. These tests verify both the bare
// predicate and the integration with the useNodeGraphContextMenu merge logic.

function buildExportItemForTest(
    node: GraphNode,
    onRequestExport: ((nodeId: string) => void) | undefined,
): ContextMenuItem | null {
    if (!onRequestExport) return null
    const def = getNodeRegistry().get(node.type)
    const hasImageOutput = def?.ports.outputs.some(p => p.type === "image") ?? false
    if (!hasImageOutput) return null
    const nodeId = node.id
    return {
        id: "export-image",
        label: "Export Image...",
        onSelect: () => onRequestExport(nodeId),
    }
}

describe("Export Image context menu predicate", () => {
    test("image node has image output", () => {
        const def = getNodeRegistry().get("image")
        expect(def?.ports.outputs.some(p => p.type === "image") ?? false).toBe(true)
    })

    test("crop filter node has image output", () => {
        const def = getNodeRegistry().get("crop")
        expect(def?.ports.outputs.some(p => p.type === "image") ?? false).toBe(true)
    })

    test("number node has no image output", () => {
        const def = getNodeRegistry().get("number")
        expect(def?.ports.outputs.some(p => p.type === "image") ?? false).toBe(false)
    })

    test("the Export node offers EXR only where it can be written (#888)", () => {
        const def = getNodeRegistry().get("export")
        const format = def?.parameters.format
        const values = format?.type === "select" ? format.options.map(o => o.value) : []
        expect(values.slice(0, 4)).toEqual(["png", "jpeg", "webp", "tiff"])
        expect(values.includes("exr")).toBe(!isWindowsPlatform())
    })

    test("export node has no outputs at all (skips Export Image item)", () => {
        const def = getNodeRegistry().get("export")
        expect(def?.ports.outputs.length ?? 0).toBe(0)
    })
})

describe("Export Image menu wiring", () => {
    function MenuTester({ nodeType, nodeId = "n1", withExport = true }: {
        nodeType: string
        nodeId?: string
        withExport?: boolean
    }) {
        const [exportedId, setExportedId] = useState<string | null>(null)
        const onRequestExport = withExport ? (id: string) => setExportedId(id) : undefined

        const node: GraphNode = { id: nodeId, type: nodeType, x: 0, y: 0, params: {} } as GraphNode
        const nodes: GraphNode[] = [node]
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
            config: {
                getNodeContextMenu: (n) => {
                    const item = buildExportItemForTest(n, onRequestExport)
                    return item ? [item] : null
                },
            },
        })

        const items = contextMenu.getNodeMenuItems(nodeId)
        const idItems = items.filter((it): it is Exclude<ContextMenuItem, { separator: true }> => !("separator" in it))
        const ids = idItems.map(item => item.id)
        const exportItem = idItems.find(item => item.id === "export-image")

        return (
            <View>
                <Text testID="menu-ids">{JSON.stringify(ids)}</Text>
                <Pressable
                    testID="trigger-export"
                    onPress={() => exportItem && "onSelect" in exportItem && exportItem.onSelect?.()}
                >
                    <Text>trigger</Text>
                </Pressable>
                <Text testID="exported-id">{exportedId ?? ""}</Text>
            </View>
        )
    }

    test("image node menu includes Export Image item", () => {
        mountTestHarness(<MenuTester nodeType="image" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).toContain("export-image")
    })

    test("crop node menu includes Export Image item", () => {
        mountTestHarness(<MenuTester nodeType="crop" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).toContain("export-image")
    })

    test("number node menu does NOT include Export Image item", () => {
        mountTestHarness(<MenuTester nodeType="number" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).not.toContain("export-image")
    })

    test("Export node menu does NOT include Export Image item", () => {
        // The dedicated Export node has no outputs — its own button is the
        // equivalent action, so no right-click duplicate should appear.
        mountTestHarness(<MenuTester nodeType="export" />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).not.toContain("export-image")
    })

    test("item is hidden when onRequestExport is not provided", () => {
        mountTestHarness(<MenuTester nodeType="image" withExport={false} />)
        const ids = JSON.parse(getText("menu-ids")) as string[]
        expect(ids).not.toContain("export-image")
    })

    test("clicking the menu item invokes the export callback with the node id", () => {
        mountTestHarness(<MenuTester nodeType="image" nodeId="img-42" />)
        click("trigger-export")
        advanceFrames(2)
        expect(getText("exported-id")).toBe("img-42")
    })
})

describe("ExportModal - Layout", () => {
    test("modal has correct structure", () => {
        mountTestHarness(<TestHarness />)
        advanceFrames(2)

        click("trigger-button")
        advanceFrames(3)

        expectElement("export-modal").toBeVisible()
        expectElement("export-modal").toHaveNonZeroSize()
        expectElement("export-modal").toHaveRect({ width: { min: 360 } })
        // Format buttons inside the modal
        expectElement("export-modal-format-png").toBeInsideOf("export-modal")
        expectElement("export-modal-format-tiff").toBeInsideOf("export-modal")
        if (!isWindowsPlatform()) expectElement("export-modal-format-exr").toBeInsideOf("export-modal")
        // Confirm/Cancel side-by-side
        expectElement("export-modal-confirm").toBeRightOf("export-modal-cancel")
        // Text contrast
        expectElement("export-modal").toMeetWCAG("AA")
        const errors = auditLayout("export-modal").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})
