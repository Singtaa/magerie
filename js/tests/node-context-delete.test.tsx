// Delete Node in the node context menu.
//
// The node menu carried Cut, Copy, Frame, Convert to Subgraph and the two
// reorder items, but no Delete - the only "Delete" in useNodeGraphContextMenu
// was the CONNECTION menu's, which is a different menu entirely. Deleting a
// node from the right-click menu therefore meant reaching for Cut and
// accepting the clipboard side effect, or knowing the keyboard shortcut.
//
// Deletion is deliberately routed through the SAME deleteSelectedNodes the
// keyboard path uses, so managed-satellite filtering and the instance-delete
// confirm dialog apply identically. A menu item with its own removal path
// would be the interesting kind of wrong: it would look right until someone
// deleted a source node that still had instances.

import React, { useRef } from "react"
import { View, Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getText } from "./framework"
import { useNodeGraphContextMenu } from "../src/node-graph/hooks"
import type { ContextMenuItem, GraphNode } from "../src/node-graph/types"

/** The fields this suite reads off a menu entry. ContextMenuItem is a union
 *  whose separator arm makes property access awkward; narrowing once here
 *  keeps the assertions readable. */
interface MenuEntry {
    id: string
    label?: string
    shortcut?: string
    disabled?: boolean
    onSelect?: () => void
}
const named = (items: ContextMenuItem[]): MenuEntry[] =>
    items.filter(i => !("separator" in i)) as unknown as MenuEntry[]

/** The Delete item from the most recent probe mount, so a test can invoke its
 *  onSelect directly. Text carries no onPress in this engine, and going
 *  through a Pressable would test the Pressable rather than the wiring. */
let capturedDelete: MenuEntry | undefined

function MenuProbe({
    nodeType,
    nodeId = "n1",
    managedBy,
    selected,
    onDelete,
    onCopy,
}: {
    nodeType: string
    nodeId?: string
    managedBy?: string
    selected?: string[]
    onDelete?: () => void
    onCopy?: () => void
}) {
    const nodes: GraphNode[] = [
        { id: nodeId, type: nodeType, x: 0, y: 0, params: {}, ...(managedBy ? { managedBy } : {}) } as GraphNode,
    ]
    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const connectionsRef = useRef([])
    const selectedNodeIdsRef = useRef(new Set(selected ?? [nodeId]))
    const selectedConnectionIdsRef = useRef(new Set<string>())

    const contextMenu = useNodeGraphContextMenu({
        nodesRef: nodesRef as never,
        connectionsRef: connectionsRef as never,
        selectedNodeIdsRef: selectedNodeIdsRef as never,
        selectedConnectionIdsRef: selectedConnectionIdsRef as never,
        copySelectedNodes: () => onCopy?.(),
        deleteSelectedNodes: () => onDelete?.(),
        zoomToFit: () => {},
        resetZoom: () => {},
        reorderNodes: () => {},
        emitAction: () => {},
    } as never)

    const entries = named(contextMenu.getNodeMenuItems(nodeId))
    const del = entries.find(i => i.id === "delete-node")
    capturedDelete = del

    return (
        <View>
            <Text testID="ids">{JSON.stringify(entries.map(i => i.id))}</Text>
            <Text testID="delete-label">{del?.label ?? ""}</Text>
            <Text testID="delete-shortcut">{del?.shortcut ?? ""}</Text>
            <Text testID="delete-disabled">{String(del?.disabled ?? false)}</Text>
            <Text testID="fire">{del ? "captured" : "missing"}</Text>
        </View>
    )
}

describe("node context menu carries Delete Node", () => {
    const TYPES = ["image", "blur", "noise", "materialPreview", "vectorFrame", "export"]

    test("every node type offers it", () => {
        for (const nodeType of TYPES) {
            mountTestHarness(<MenuProbe nodeType={nodeType} />)
            const ids = JSON.parse(getText("ids")) as string[]
            // Liveness: the menu really built for this type, so a missing
            // Delete cannot pass as "no menu at all".
            expect(`${nodeType}:${ids.includes("cut")}`).toBe(`${nodeType}:true`)
            expect(`${nodeType}:${ids.includes("delete-node")}`).toBe(`${nodeType}:true`)
        }
    })

    test("it is labelled for the selection and carries the delete shortcut", () => {
        mountTestHarness(<MenuProbe nodeType="image" />)
        expect(getText("delete-label")).toBe("Delete Node")
        expect(getText("delete-shortcut")).toBe("Delete")

        // Multi-select says Selection, matching the Frame item's convention.
        mountTestHarness(<MenuProbe nodeType="image" nodeId="n1" selected={["n1", "n2"]} />)
        expect(getText("delete-label")).toBe("Delete Selection")
    })

    test("it routes through deleteSelectedNodes, not its own removal path", () => {
        // The whole point: managed-satellite filtering and the instance-delete
        // confirm dialog live in deleteSelectedNodes.
        let deleted = 0
        let copied = 0
        mountTestHarness(
            <MenuProbe nodeType="image" onDelete={() => { deleted++ }} onCopy={() => { copied++ }} />,
        )
        // Liveness: the item exists on this mount, so invoking it below is
        // exercising real wiring rather than an undefined no-op.
        expect(getText("fire")).toBe("captured")
        capturedDelete?.onSelect?.()
        expect(deleted).toBe(1)
        // ...and unlike Cut, it does NOT touch the clipboard.
        expect(copied).toBe(0)
    })

    test("a managed satellite cannot be deleted from its own menu", () => {
        // Same guard Cut already applies: a node owned by an unselected parent
        // is not independently removable.
        mountTestHarness(<MenuProbe nodeType="image" managedBy="owner-1" />)
        expect(getText("delete-disabled")).toBe("true")

        mountTestHarness(<MenuProbe nodeType="image" />)
        expect(getText("delete-disabled")).toBe("false")
    })

    test("it sits last, after the reorder pair", () => {
        // Destructive actions go at the bottom, away from the pointer's
        // resting position on the items above.
        mountTestHarness(<MenuProbe nodeType="image" />)
        const ids = JSON.parse(getText("ids")) as string[]
        expect(ids[ids.length - 1]).toBe("delete-node")
        expect(ids.indexOf("delete-node")).toBeGreaterThan(ids.indexOf("send-back"))
    })
})
