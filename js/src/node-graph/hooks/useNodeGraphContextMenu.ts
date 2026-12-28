import { useCallback, useMemo, useRef } from "react"
import type { GraphNode, Connection, SelectionState } from "../../graph-model"
import type { ContextMenuItem, NodeGraphConfig, NodeGraphAction } from "../types"
import type { UseNodeGraphContextMenuOptions, UseNodeGraphContextMenuResult } from "./types"
import { hasRefreshableWebpages, refreshAllWebpages } from "../WebpageNode"
import { offersResetToDefaults, resetEntries } from "../resetDefaults"

function mergeWithConfig(
    defaultItems: ContextMenuItem[],
    configItems: ContextMenuItem[] | null | undefined,
): ContextMenuItem[] {
    if (!configItems || configItems.length === 0) return defaultItems
    return [
        ...defaultItems,
        { separator: true },
        ...configItems,
    ]
}

export function useNodeGraphContextMenu(options: UseNodeGraphContextMenuOptions): UseNodeGraphContextMenuResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const getBackgroundMenuItems = useCallback((screenPos: { x: number; y: number }): ContextMenuItem[] => {
        const opts = optionsRef.current

        const items: ContextMenuItem[] = [
            { id: "reset-zoom", label: "Reset Zoom", onSelect: () => optionsRef.current.resetZoom() },
            { id: "frame-all", label: "Frame All", shortcut: "F", onSelect: () => optionsRef.current.zoomToFit() },
            ...(opts.toggleHideUI ? [{ id: "hide-ui", label: opts.uiHidden ? "Show UI" : "Hide UI", shortcut: "Cmd+/", onSelect: () => optionsRef.current.toggleHideUI?.() }] : []),
            { separator: true },
            {
                id: "paste",
                label: "Paste",
                shortcut: "Cmd+V",
                disabled: !(opts.canPasteAnything?.() ?? false),
                onSelect: () => optionsRef.current.pasteNodes?.(),
            },
        ]
        // The copy could become more than one thing (#1090): the others, the
        // default first, so a wrong guess is one menu away.
        const choices = opts.pasteChoices?.() ?? []
        if (choices.length > 1) {
            items.push({
                id: "paste-as",
                label: "Paste as",
                submenu: choices.map(c => ({ id: `paste-as-${c.kind}`, label: c.label, onSelect: () => optionsRef.current.pasteAs?.(c.kind) })),
            })
        }
        if (opts.toggleShowHidden) {
            items.push(
                { separator: true },
                {
                    id: "show-hidden",
                    label: "Show Hidden Nodes",
                    shortcut: "Shift+H",
                    checked: opts.isShowingHidden?.() ?? false,
                    onSelect: () => optionsRef.current.toggleShowHidden?.(),
                },
            )
        }

        // Only on a board with a Webpage node that has an address.
        if (hasRefreshableWebpages()) {
            items.push(
                { separator: true },
                { id: "refresh-webpages", label: "Refresh Web Pages", shortcut: "Cmd+Shift+R", onSelect: () => { refreshAllWebpages() } },
            )
        }

        const configItems = opts.config?.getBackgroundContextMenu?.({ x: screenPos.x, y: screenPos.y })
        return mergeWithConfig(items, configItems)
    }, [])

    const getNodeMenuItems = useCallback((nodeId: string): ContextMenuItem[] => {
        const opts = optionsRef.current
        const selectedIds = opts.selectedNodeIdsRef.current
        const node = opts.nodesRef.current.find(n => n.id === nodeId)
        const isManaged = node?.managedBy && !selectedIds.has(node.managedBy)
        const selectionLabel = selectedIds.size > 1 ? "Selection" : "Node"

        const items: ContextMenuItem[] = [
            {
                id: "cut",
                label: "Cut",
                shortcut: "Cmd+X",
                disabled: !!isManaged,
                onSelect: () => {
                    const o = optionsRef.current
                    o.copySelectedNodes()
                    o.deleteSelectedNodes()
                },
            },
            {
                id: "copy",
                label: "Copy",
                shortcut: "Cmd+C",
                onSelect: () => optionsRef.current.copySelectedNodes(),
            },
        ]

        // Absent, not disabled, off a pixel node.
        if (node && (opts.isPixelPasteTarget?.(node) ?? false)) {
            items.push({
                id: "paste-pixels",
                label: "Paste",
                shortcut: "Cmd+V",
                disabled: !(opts.canPastePixels?.() ?? false),
                onSelect: () => optionsRef.current.pastePixelsInto?.(nodeId),
            })
        }

        // Every dial back to its default, one step; greyed when all are.
        if (node && opts.commitParams && offersResetToDefaults(node)) {
            items.push(
                { separator: true },
                {
                    id: "reset-defaults",
                    label: "Reset to Defaults",
                    disabled: resetEntries(node).length === 0,
                    // The node as it is when picked, not when the menu opened.
                    onSelect: () => {
                        const o = optionsRef.current
                        const now = o.nodesRef.current.find(n => n.id === nodeId)
                        const entries = now ? resetEntries(now) : []
                        if (entries.length > 0) o.commitParams?.(nodeId, entries)
                    },
                },
            )
        }

        // A linked video copied into the document: a Video node in its place.
        if (node?.type === "videoProxy" && opts.copyVideoIntoBoard) {
            items.push(
                { separator: true },
                {
                    id: "copy-into-board",
                    label: "Copy into Board",
                    disabled: !(opts.canCopyVideoIntoBoard?.(node) ?? true),
                    onSelect: () => optionsRef.current.copyVideoIntoBoard?.(nodeId),
                },
            )
        }

        items.push(
            { separator: true },
            {
                id: "frame",
                label: `Frame ${selectionLabel}`,
                shortcut: "F",
                onSelect: () => {
                    const ids = Array.from(optionsRef.current.selectedNodeIdsRef.current)
                    optionsRef.current.zoomToFit(ids)
                },
            },
            { separator: true },
            {
                id: "convert-to-subgraph",
                label: "Convert to Subgraph",
                shortcut: "Cmd+G",
                onSelect: () => optionsRef.current.convertSelectionToSubgraph(),
            },
            { separator: true },
        )

        // The right-clicked node's own state picks Hide or Unhide.
        if (opts.hideSelected && opts.unhideSelected) {
            items.push(node?.hidden
                ? { id: "unhide-node", label: `Unhide ${selectionLabel}`, onSelect: () => optionsRef.current.unhideSelected?.() }
                : { id: "hide-node", label: `Hide ${selectionLabel}`, onSelect: () => optionsRef.current.hideSelected?.() },
            )
        }

        items.push(
            {
                id: "bring-front",
                label: "Bring to Front",
                onSelect: () => {
                    const ids = Array.from(optionsRef.current.selectedNodeIdsRef.current)
                    optionsRef.current.reorderNodes(ids, "front")
                },
            },
            {
                id: "send-back",
                label: "Send to Back",
                onSelect: () => {
                    const ids = Array.from(optionsRef.current.selectedNodeIdsRef.current)
                    optionsRef.current.reorderNodes(ids, "back")
                },
            },
            { separator: true },
            {
                id: "delete-node",
                label: `Delete ${selectionLabel}`,
                shortcut: "Delete",
                // As Cut: a managed satellite is not removable alone.
                disabled: !!isManaged,
                // The keyboard's deleteSelectedNodes: satellite filtering and
                // the instance-delete confirm live there.
                onSelect: () => optionsRef.current.deleteSelectedNodes(),
            },
        )

        // Per-node-type extras ("Copy Image").
        const selection: SelectionState = {
            nodeIds: selectedIds,
            connectionIds: opts.selectedConnectionIdsRef.current,
        }
        const configItems = node ? opts.config?.getNodeContextMenu?.(node, selection) : null
        return mergeWithConfig(items, configItems)
    }, [])

    const getConnectionMenuItems = useCallback((connectionId: string): ContextMenuItem[] => {
        const opts = optionsRef.current
        const conn = opts.connectionsRef.current.find(c => c.id === connectionId)
        const isManaged = conn?.managed === true

        const items: ContextMenuItem[] = [
            {
                id: "delete-connection",
                label: "Delete",
                disabled: isManaged,
                onSelect: () => {
                    optionsRef.current.emitAction({
                        type: "removeConnections",
                        connectionIds: [connectionId],
                    })
                },
            },
        ]

        const configItems = conn ? opts.config?.getConnectionContextMenu?.(conn) : null
        return mergeWithConfig(items, configItems)
    }, [])

    // Consumers put it in callback deps.
    return useMemo(
        () => ({ getBackgroundMenuItems, getNodeMenuItems, getConnectionMenuItems }),
        [getBackgroundMenuItems, getNodeMenuItems, getConnectionMenuItems]
    )
}
