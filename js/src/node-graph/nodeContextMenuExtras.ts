// Per-node-type context-menu items that handleNodeContextMenu (NodeGraph.tsx)
// appends to the generic node menu: pure data given a node and a callback
// bundle.

import type { GraphNode, Connection, ContextMenuItem, ImageAction } from "./types"
import type { SlotFacts } from "./graphNodeSlotCtx"
import { frameIsAnimated } from "../pipeline-core"
import type { VectorFrameParams } from "../node-types"
import { RENDER_VIDEO_BUTTON } from "../video"

export interface ImageMenuDeps {
    connections: ReadonlyArray<Connection>
    handleImageAction: (nodeId: string, action: ImageAction) => void
    getDisplaySize: (node: GraphNode) => { width: number; height: number }
    openResizeDialog: (nodeId: string, width: number, height: number) => void
    openSplitSheetDialog: (nodeId: string) => void
    /** Open the shared Fill color picker targeting one layer. The layer id is
     *  required, not optional: a `fill` action with no layerId fills EVERY
     *  layer, which is not what "fill the active layer" means. */
    openFillPicker: (nodeId: string, layerId: string) => void
}

/** Image-specific context-menu items (lock, flips, rotate, resize, crop). */
export function imageNodeMenuItems(node: GraphNode, deps: ImageMenuDeps): ContextMenuItem[] {
    const nodeId = node.id
    const locked = (node.params as Record<string, unknown>)?.locked as boolean ?? false
    const hasInput = deps.connections.some(
        c => c.toNodeId === nodeId && (c.toPortId === "in-image" || c.toPortId === `${nodeId}-in-image`)
    )
    const controlsDisabled = locked || hasInput
    // Fill targets the layer the user is painting on. Absent on legacy
    // single-layer nodes, where there is no active layer to name.
    const activeLayerId = (node.params as Record<string, unknown>)?.activeLayerId as string | undefined

    return [
        { separator: true },
        ...(activeLayerId
            ? [{
                id: "fill-layer",
                label: "Fill Layer…",
                disabled: controlsDisabled,
                onSelect: () => deps.openFillPicker(nodeId, activeLayerId),
            }]
            : []),
        {
            id: "toggle-lock",
            label: locked ? "Unlock" : "Lock",
            onSelect: () => deps.handleImageAction(nodeId, { type: "toggleLock" }),
        },
        { separator: true },
        {
            id: "flip-h",
            label: "Flip Horizontal",
            disabled: controlsDisabled,
            onSelect: () => deps.handleImageAction(nodeId, { type: "flipH" }),
        },
        {
            id: "flip-v",
            label: "Flip Vertical",
            disabled: controlsDisabled,
            onSelect: () => deps.handleImageAction(nodeId, { type: "flipV" }),
        },
        {
            id: "rotate-90",
            label: "Rotate 90° CW",
            disabled: controlsDisabled,
            onSelect: () => deps.handleImageAction(nodeId, { type: "rotate90" }),
        },
        { separator: true },
        {
            id: "resize",
            label: "Resize…",
            disabled: controlsDisabled,
            onSelect: () => {
                const size = deps.getDisplaySize(node)
                deps.openResizeDialog(nodeId, size.width, size.height)
            },
        },
        {
            id: "crop",
            label: "Crop…",
            disabled: controlsDisabled,
            onSelect: () => deps.handleImageAction(nodeId, { type: "openCrop" }),
        },
        { separator: true },
        {
            id: "split-sheet",
            label: "Split into Flipbook…",
            onSelect: () => deps.openSplitSheetDialog(nodeId),
        },
    ]
}

export interface FlipbookMenuDeps {
    /** Open the shared Fill color-picker seeded with `currentHex`; the
     *  confirmed color lands on params.backgroundColor. */
    openBackgroundColorPicker: (nodeId: string, currentHex: string) => void
}

/** Flipbook paper color: reuses the Fill dialog, routed to the
 *  backgroundColor param instead of pixels. */
export function flipbookMenuItems(node: GraphNode, deps: FlipbookMenuDeps): ContextMenuItem[] {
    const p = node.params as { backgroundColor?: string } | undefined
    return [
        { separator: true },
        {
            id: "flipbook-bg-color",
            label: "Background Color…",
            onSelect: () => {
                // eslint-disable-next-line magerie/no-raw-hex-colors -- paper-color default, user content not theme chrome
                deps.openBackgroundColorPicker(node.id, p?.backgroundColor ?? "#ffffff")
            },
        },
    ]
}

/** Kinds that bake a video on their own Render press. */
const BAKES_VIDEO = new Set(["videoRender", "videoTimelapse", "flipbook", "framesToVideo"])

/** The Render press a node's menu offers (#1060): a filter fed a video
 *  whose chain lowers, a kind that bakes video, or a Frame that animates.
 *  "" for none. */
function renderButtonKey(node: GraphNode, facts: SlotFacts | undefined): string {
    if (facts && facts.videoPorts.size > 0) return facts.nodeError || facts.upstreamError ? "" : RENDER_VIDEO_BUTTON
    if (BAKES_VIDEO.has(node.type)) return "renderButton"
    if (node.type === "vectorFrame" && frameIsAnimated((node.params ?? {}) as unknown as VectorFrameParams)) return "renderButton"
    return ""
}

export interface RenderMenuDeps {
    /** The node's own press, as its face makes it. */
    pressButton: (nodeId: string, nodeType: string, buttonKey: string) => void
}

/** Render in a node's menu, for a node that makes video. */
export function renderMenuItems(node: GraphNode, facts: SlotFacts | undefined, deps: RenderMenuDeps): ContextMenuItem[] {
    const key = renderButtonKey(node, facts)
    if (!key) return []
    return [
        { separator: true },
        { id: "render", label: "Render", onSelect: () => deps.pressButton(node.id, node.type, key) },
    ]
}

// The assembled Image menu is three sources (shared base items, app config
// extras, the image items above), regrouped by intent: clipboard, pixel
// transforms, canvas size, conversions/derivations, board organization. Items
// match by id; unknown ones land in a trailing group instead of vanishing.
const IMAGE_MENU_GROUPS: string[][] = [
    ["cut", "copy", "paste-pixels", "copy-image"],
    ["fill-layer", "flip-h", "flip-v", "rotate-90"],
    ["resize", "crop"],
    ["split-sheet", "convert-to-subgraph", "export-image"],
    ["frame", "bring-front", "send-back", "toggle-lock"],
]

type MenuEntry = Exclude<ContextMenuItem, { separator: true }>

export function regroupImageNodeMenu(items: ContextMenuItem[]): ContextMenuItem[] {
    const real = items.filter((i): i is MenuEntry => !("separator" in i))
    const byId = new Map(real.map(i => [i.id, i]))
    const used = new Set<string>()
    const out: ContextMenuItem[] = []
    for (const group of IMAGE_MENU_GROUPS) {
        const present = group.map(id => byId.get(id)).filter((i): i is MenuEntry => !!i)
        if (present.length === 0) continue
        if (out.length > 0) out.push({ separator: true })
        out.push(...present)
        for (const id of group) used.add(id)
    }
    const rest = real.filter(i => !used.has(i.id))
    if (rest.length > 0) {
        if (out.length > 0) out.push({ separator: true })
        out.push(...rest)
    }
    return out
}
