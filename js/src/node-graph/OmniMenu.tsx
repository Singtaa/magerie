import React, { useState, useRef, useMemo, useEffect, useCallback } from "react"
import { View } from "../components"
import { Text } from "../components"
import { SearchField } from "../components"
import { Pressable } from "../components"
import { useOverlayFocus } from "../components"
import { Icon } from "../components"
import { useOverlay, useColors, useTypography, useSizing } from "../theme"
import type { NodeType } from "../document"
import { getNodeRegistry, NODE_CATEGORIES, NODE_CATEGORY_LABELS, NODE_FAMILIES } from "../nodes"
import type { NodeCategory } from "../nodes"
import { isWindowsPlatform } from "../utils"
import { useKeybindingsCommandsOptional, useShortcutResolver } from "../keybindings"
import { ShortcutDisplay } from "../components"
import { useCommandsOptional, useRunCommand, findableCommands } from "../commands"
import type { FindableCommand } from "../commands"
import type { PointerEvent, ScrollEvent, MagnifyEvent } from "../styles"
import { OmniAssetsTab, useLibraryAssetItems, omniAssetTileTestId, assetDragPayload } from "./OmniAssetsTab"
import { rankOmniEntries, rankWordEntries, highlightRuns } from "./omniSearch"
import type { OmniMatch } from "./omniSearch"
import { nodeTypesCompatibleWithWire } from "./wireSearch"
import type { PortType } from "../graph-model"
import type { AssetItem } from "./OmniAssetsTab"
import type { AssetRef } from "../assets"
import type { LibraryRegistry } from "../library"
import { useInternalDragSource, useInternalDragOptional } from "../context"
import type { InternalDragSource } from "../context"
import { useSettingsOptional } from "../settings"
import { SIGNAL_PRESETS } from "./signalPresets"
import type { SignalPresetId } from "./signalPresets"
import type { OmniMenuAction } from "./types"

/** The search (nodes, commands, Library items), or the Library panel (no
 *  tabs; the Library is opened now and then, its items found by
 *  the search). */
export type OmniMode = "nodes" | "library"

interface OmniItem {
    id: string
    displayName: string
    searchAliases: string[]
    /** Word-prefix searched. */
    description: string
    category: string
    /** A NODE_FAMILIES id and its label. */
    family?: string
    familyLabel?: string
    nodeType: NodeType
    /** `nodeType` is then "subgraph" and selection emits addPreset. */
    presetId?: SignalPresetId
}

const CATEGORY_ORDER: readonly string[] = NODE_CATEGORIES
const FAMILY_LABEL = new Map<string, string>(NODE_FAMILIES.map(f => [f.id, f.label]))

/** The category chips: every node, or one category. */
type NodeChip = "all" | NodeCategory
const NODE_CHIPS: { chip: NodeChip; label: string }[] = [
    { chip: "all", label: "All" },
    ...NODE_CATEGORIES.map(c => ({ chip: c as NodeChip, label: NODE_CATEGORY_LABELS[c] })),
]
function categoryLabel(category: string): string {
    return NODE_CATEGORY_LABELS[category as NodeCategory] ?? category
}

/** Uses counted per item, the most used kept. */
const USES_LIMIT = 200

/** The next (or previous) entry, wrapping. */
function stepIn<T>(list: readonly T[], at: T, by: 1 | -1): T {
    return list[(list.indexOf(at) + by + list.length) % list.length]
}

type LibraryKind = "all" | AssetItem["type"]
const LIBRARY_KINDS: { kind: LibraryKind; label: string }[] = [
    { kind: "all", label: "All" },
    { kind: "brush", label: "Brushes" },
    { kind: "image", label: "Images" },
    { kind: "subgraph", label: "Subgraphs" },
]
const ASSET_TYPE_LABEL: Record<AssetItem["type"], string> = { brush: "Brush", image: "Image", subgraph: "Subgraph" }
const ASSET_SOURCE_LABEL: Record<string, string> = { embedded: "In Document", userLib: "User Library", mal: "Magerie Library" }
function assetFooter(asset: AssetItem): string {
    return `${ASSET_TYPE_LABEL[asset.type]} from ${ASSET_SOURCE_LABEL[asset.ref.kind] ?? "the Library"}`
}

/** A search lists this many Library items at most, under the rest. */
const LIBRARY_SEARCH_LIMIT = 6

/** For the wire-mode header. */
const PORT_TYPE_WORDS: Record<PortType, string> = {
    image: "an image", number: "a number", vector2: "a vector", vector3: "a vector", vector4: "a vector",
    color: "a color", text: "text", video: "video", imageArray: "frames", renderer2d: "a 2D scene",
    material: "a material", signal: "a signal", mesh: "a mesh", skeleton: "a skeleton", effect: "an effect", path: "a path", table: "a table", any: "anything",
}
function portTypeLabel(type: PortType): string {
    return PORT_TYPE_WORDS[type] ?? type
}

/** Recent adds the empty search lists first. */
const RECENT_LIMIT = 5

/** Above the categories: recent adds, or an Alt-released wire's default
 *  node. */
type LeadGroup = "recent" | "default"
const LEAD_LABEL: Record<LeadGroup, string> = { recent: "Recent", default: "Default" }

/** A lead row repeats a node from its category, so it needs its own testID. */
function nodeRowTestId(item: OmniItem, lead: LeadGroup | undefined): string {
    return lead ? `omni-${lead}-${item.id}` : `omni-item-${item.id}`
}
function nodeLabelTestId(item: OmniItem, lead: LeadGroup | undefined): string {
    return lead ? `omni-${lead}-label-${item.id}` : `omni-item-label-${item.id}`
}

/** A search result's family tag. */
function nodeFamilyTestId(item: OmniItem, lead: LeadGroup | undefined): string {
    return lead ? `omni-${lead}-family-${item.id}` : `omni-item-family-${item.id}`
}

/** A family row, and its members' rows when it is open. */
function familyRowTestId(family: string): string {
    return `omni-family-${family}`
}

/** An app command's row: listed only for a typed search. */
function commandRowTestId(type: string): string {
    return `omni-command-${type}`
}

/** The searchable groups' headers. */
const GROUP_HEADER_TEST_ID: Record<string, string | undefined> = { COMMANDS: "omni-commands-header", LIBRARY: "omni-library-header" }

/** A Library item's row in a search: its tile's id, as a row. */
function libraryRowTestId(asset: AssetItem): string {
    return omniAssetTileTestId(asset).replace(/^omni-asset-/, "omni-library-")
}

type NodeRow =
    | { kind: "node"; item: OmniItem; testId: string; lead?: LeadGroup; member?: string }
    | { kind: "command"; command: FindableCommand; testId: string; nameIndices: number[] }
    | { kind: "asset"; asset: AssetItem; testId: string; nameIndices: number[] }
    | { kind: "family"; family: string; label: string; members: OmniItem[]; open: boolean; testId: string }

interface NodeGroup {
    key: string
    label: string
    rows: NodeRow[]
}

/** One category's browse rows: a family of two or more listed nodes folds
 *  into one row where its first node stands, its nodes listed under it
 *  while open. */
function browseRows(items: readonly OmniItem[], openFamilies: ReadonlySet<string>): NodeRow[] {
    const byFamily = new Map<string, OmniItem[]>()
    for (const item of items) {
        if (!item.family) continue
        const members = byFamily.get(item.family)
        if (members) members.push(item)
        else byFamily.set(item.family, [item])
    }
    const rows: NodeRow[] = []
    const placed = new Set<string>()
    for (const item of items) {
        const members = item.family ? byFamily.get(item.family) : undefined
        if (!item.family || !members || members.length < 2) {
            rows.push({ kind: "node", item, testId: nodeRowTestId(item, undefined) })
            continue
        }
        if (placed.has(item.family)) continue
        placed.add(item.family)
        const open = openFamilies.has(item.family)
        rows.push({ kind: "family", family: item.family, label: item.familyLabel ?? item.family, members, open, testId: familyRowTestId(item.family) })
        if (open) for (const m of members) rows.push({ kind: "node", item: m, testId: nodeRowTestId(m, undefined), member: item.family })
    }
    return rows
}

function getAllItems(): OmniItem[] {
    const nodes: OmniItem[] = getNodeRegistry().getAll().filter(def => !def.internal && !def.placeholder).map(def => ({
        id: def.type,
        displayName: def.displayName,
        searchAliases: def.searchAliases ?? [],
        description: def.description,
        category: def.category,
        family: def.family,
        familyLabel: def.family ? FAMILY_LABEL.get(def.family) : undefined,
        nodeType: def.type,
    }))
    const presets: OmniItem[] = SIGNAL_PRESETS
        .map(p => ({
            id: `preset:${p.id}`,
            displayName: p.displayName,
            searchAliases: p.searchAliases,
            description: p.description,
            category: "GENERATORS",
            family: "signals",
            familyLabel: FAMILY_LABEL.get("signals"),
            nodeType: "subgraph" as NodeType,
            presetId: p.id,
        }))
    return [...nodes, ...presets]
}

/** Rects are read live, so no row-height model. */
function scrollRowIntoView(listTestId: string, rowTestId: string, toTop: boolean): void {
    const list = magerie.findElementByTestId(listTestId)
    if (!list) return
    if (toTop) { list.setScrollOffset(0, 0); return }
    const row = magerie.findElementByTestId(rowTestId)
    if (!row) return
    const l = list.getScreenRect()
    const r = row.getScreenRect()
    const y = list.getScrollOffset().y
    const MARGIN = 6
    let next = y
    if (r.y < l.y) next = y - (l.y - r.y) - MARGIN
    else if (r.y + r.height > l.y + l.height) next = y + (r.y + r.height - (l.y + l.height)) + MARGIN
    next = Math.max(0, next)
    if (next !== y) list.setScrollOffset(0, next)
}

export interface OmniMenuProps {
    spawnPosition: { x: number; y: number } | null  // world-space; null = viewport centre
    onSelect: (action: OmniMenuAction) => void
    onClose: () => void
    /** The search (the default), or the Library panel. */
    mode?: OmniMode
    documentRegistry?: LibraryRegistry | null
    getInDocTextureId?: (nodeId: string) => string | null
    /** An Alt-released wire: only nodes it can connect to, its type's default
     *  first, no Library. */
    wire?: { portType: PortType; sourceIsOutput: boolean; defaultNodeType?: string }
}

export function OmniMenu({ spawnPosition, onSelect, onClose, mode = "nodes", documentRegistry, getInDocTextureId, wire }: OmniMenuProps) {
    const overlay = useOverlay()
    const colors = useColors()
    const typo = useTypography()
    const sizing = useSizing()

    const styles = useMemo(() => ({
        topContainer: {
            position: "absolute" as const,
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            alignItems: "center" as const,
            paddingTop: 140,
            pointerEvents: "none" as const,
        },
        container: {
            width: 560,
            // Fixed, so the card does not jump as results change.
            height: 460,
            backgroundColor: overlay.omniBackground,
            backdropBlur: overlay.omniBackdropBlur,
            borderRadius: overlay.omniBorderRadius,
            borderWidth: 1,
            borderColor: overlay.omniBorder,
            boxShadow: overlay.omniShadow,
            overflow: "hidden" as const,
            pointerEvents: "auto" as const,
        },
        // The Library's title, or a wire's: the search has none.
        titleRow: {
            paddingHorizontal: 18,
            paddingTop: 14,
            backgroundColor: overlay.omniSearchBackground,
        },
        titleText: {
            fontSize: typo.fontSizeMd,
            fontWeight: "bold" as const,
            color: overlay.omniItemTextHighlighted,
        },
        chipActive: {
            backgroundColor: overlay.omniItemHighlight,
        },
        chipHovered: {
            backgroundColor: overlay.omniItemHover,
        },
        chipTextActive: {
            color: overlay.omniItemTextHighlighted,
        },
        // Semi-transparent so the backdrop blur shows.
        searchRow: {
            flexDirection: "row" as const,
            alignItems: "center" as const,
            paddingHorizontal: 18,
            paddingVertical: 14,
            gap: 12,
            backgroundColor: overlay.omniSearchBackground,
        },
        searchBorder: {
            height: 1,
            backgroundColor: overlay.omniSearchBorder,
        },
        // A stable height avoids backdropBlur layer-resize glitches.
        listContainer: {
            flexGrow: 1,
            // To what the card leaves under tabs and search row.
            flexShrink: 1,
            minHeight: 0,
            overflow: "hidden" as const,
        },
        listContent: {
            paddingVertical: 6,
        },
        categoryHeader: {
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: 4,
        },
        categoryLabel: {
            fontSize: typo.fontSizeSm,
            fontWeight: 600 as const,
            letterSpacing: 0.8,
            textTransform: "uppercase" as const,
            color: overlay.omniCategoryText,
        },
        // Left and right, not paddingHorizontal: a member row's paddingLeft
        // dropped on a later render resets to 0, not to a horizontal value.
        nodeItem: {
            flexDirection: "row" as const,
            alignItems: "center" as const,
            paddingLeft: 20,
            paddingRight: 20,
            paddingVertical: 10,
            gap: 12,
        },
        nodeItemHighlighted: {
            backgroundColor: overlay.omniItemHighlight,
        },
        nodeItemHovered: {
            backgroundColor: overlay.omniItemHover,
        },
        nodeLabelWrapper: {
            flex: 1,
        },
        nodeLabel: {
            fontSize: typo.fontSizeLg,
            color: overlay.omniItemText,
            fontWeight: 400 as const,
        },
        nodeLabelHighlighted: {
            color: overlay.omniItemTextHighlighted,
            // Segoe UI has no 500 face: DirectWrite snaps to Semibold and the
            // label bolds and reflows on hover.
            ...(isWindowsPlatform() ? {} : { fontWeight: 500 as const }),
        },
        nodeCategory: {
            fontSize: typo.fontSizeBase,
            color: overlay.omniItemCategoryText,
        },
        // A family's nodes sit in from its row.
        memberItem: {
            paddingLeft: 20 + 16,
        },
        // No height, so the chevron leaves a family row as tall as a node's.
        chevronSlot: {
            height: 0,
            justifyContent: "center" as const,
            overflow: "visible" as const,
        },
        emptyState: {
            padding: 32,
            minHeight: 280,
            alignItems: "center" as const,
            justifyContent: "center" as const,
            gap: 8,
        },
        // What the highlighted item is.
        footer: {
            height: 34,
            paddingHorizontal: 20,
            justifyContent: "center" as const,
            backgroundColor: overlay.omniSearchBackground,
        },
        footerText: {
            fontSize: typo.fontSizeBase,
            color: overlay.omniItemText,
        },
        // Library kind filter: the tab pills, one size down.
        kindRow: {
            flexDirection: "row" as const,
            paddingHorizontal: 12,
            paddingBottom: 8,
            gap: 4,
            backgroundColor: overlay.omniSearchBackground,
        },
        kindChip: {
            paddingHorizontal: 10,
            paddingTop: 5,
            paddingBottom: 6,
            borderRadius: 6,
        },
        kindChipText: {
            fontSize: typo.fontSizeBase,
            color: overlay.omniItemText,
        },
        nodeLabelMatch: {
            color: colors.accent,
        },
        emptyText: {
            fontSize: typo.fontSizeLg,
            color: overlay.omniEmptyText,
        },
        // A command that cannot run now, greyed as the menus grey it.
        commandDisabled: {
            opacity: 0.45,
        },
    }), [overlay, typo, colors, sizing])

    const [searchText, setSearchText] = useState("")
    const [nodeChip, setNodeChip] = useState<NodeChip>("all")
    const [openFamilies, setOpenFamilies] = useState<ReadonlySet<string>>(() => new Set())
    const toggleFamily = useCallback((family: string, open?: boolean) => {
        setOpenFamilies(prev => {
            const next = new Set(prev)
            if (open ?? !prev.has(family)) next.add(family)
            else next.delete(family)
            return next
        })
    }, [])
    const [highlightedIndex, setHighlightedIndex] = useState(0)
    // Pushed up by the Library grid, so keyboard nav shares its flat list.
    const [assetItems, setAssetItems] = useState<AssetItem[]>([])

    const keybindings = useKeybindingsCommandsOptional()

    // App commands: a typed search also lists the ones its words name, by
    // label, keyword or category (hide the UI, but find anything by
    // searching). None without a CommandProvider above the board.
    const commands = useCommandsOptional()
    const runCommand = useRunCommand()
    const resolveShortcut = useShortcutResolver()

    // A committed drag of a NODE row counts as adding it (recents), so the
    // last pressed node row is remembered until the drop commits.
    const lastPressedNodeRef = useRef<OmniItem | null>(null)
    const recordRecentRef = useRef<(item: OmniItem) => void>(() => {})
    const itemDragSource = useInternalDragSource({
        onCommit: () => {
            if (lastPressedNodeRef.current) recordRecentRef.current(lastPressedNodeRef.current)
            onClose()
        },
    })
    // A tile press clears the node memory.
    const libraryDragSource = useMemo<InternalDragSource>(() => ({
        ...itemDragSource,
        onPointerDown: (e, payload, onClick) => {
            lastPressedNodeRef.current = null
            itemDragSource.onPointerDown(e, payload, onClick)
        },
    }), [itemDragSource])

    // Hidden by opacity during a drag, not unmounted: unmounting destroys the
    // element holding the pointer capture. A cancelled drag shows it again.
    const internalDrag = useInternalDragOptional()
    const isDraggingItem = !!internalDrag?.state.isDragging

    // Presets are excluded for a wire: no port until built.
    const menuNodeItems = useMemo(() => {
        const items = getAllItems()
        if (!wire) return items
        const fits = nodeTypesCompatibleWithWire(wire)
        return items.filter(item => !item.presetId && fits.has(item.nodeType))
    }, [wire])
    // A wire search lists every category: it has no chips.
    const chip: NodeChip = wire ? "all" : nodeChip
    const allNodeItems = useMemo(
        () => chip === "all" ? menuNodeItems : menuNodeItems.filter(item => item.category === chip),
        [menuNodeItems, chip],
    )
    const wireDefaultItem = useMemo(
        () => (wire?.defaultNodeType ? allNodeItems.find(item => item.nodeType === wire.defaultNodeType) : undefined),
        [wire, allNodeItems],
    )

    // Ids that no longer resolve (a removed type or preset) are skipped.
    const settingsCtx = useSettingsOptional()
    const settingsCtxRef = useRef(settingsCtx)
    settingsCtxRef.current = settingsCtx
    const uses = settingsCtx?.settings.omniUses

    const rankedNodeItems = useMemo(
        () => searchText.trim()
            ? rankOmniEntries(searchText, allNodeItems, item => ({ ...item, family: item.familyLabel }), item => uses?.[item.id] ?? 0)
            : [],
        [searchText, allNodeItems, uses],
    )
    const filteredNodeItems = useMemo(
        () => searchText.trim() ? rankedNodeItems.map(r => r.item) : allNodeItems,
        [searchText, rankedNodeItems, allNodeItems],
    )
    const nodeMatchById = useMemo(() => {
        const byId = new Map<string, OmniMatch>()
        for (const r of rankedNodeItems) byId.set(r.item.id, r.match)
        return byId
    }, [rankedNodeItems])

    // Owned here: the search lists the Library items its words name.
    const allLibraryItems = useLibraryAssetItems(documentRegistry)
    const [libraryKind, setLibraryKind] = useState<LibraryKind>("all")
    const libraryItems = useMemo(
        () => libraryKind === "all" ? allLibraryItems : allLibraryItems.filter(item => item.type === libraryKind),
        [allLibraryItems, libraryKind],
    )
    // By name or kind ("brush"), word by word as commands, under the nodes
    // and commands. Not for a wire (it goes to a node) or one chip.
    const rankedLibrary = useMemo(() => {
        if (mode !== "nodes" || wire || chip !== "all" || !searchText.trim()) return []
        return rankWordEntries(searchText, allLibraryItems, item => ({ displayName: item.label, family: ASSET_TYPE_LABEL[item.type] }))
            .slice(0, LIBRARY_SEARCH_LIMIT)
    }, [mode, wire, chip, searchText, allLibraryItems])

    const recentIds = settingsCtx?.settings.omniRecents
    const recentItems = useMemo(() => {
        const byId = new Map(allNodeItems.map(item => [item.id, item]))
        return (recentIds ?? []).map(id => byId.get(id)).filter((item): item is OmniItem => !!item)
    }, [recentIds, allNodeItems])
    recordRecentRef.current = (item: OmniItem) => {
        const ctx = settingsCtxRef.current
        if (!ctx) return
        const prev = ctx.settings.omniRecents ?? []
        const counts: Record<string, number> = { ...(ctx.settings.omniUses ?? {}) }
        counts[item.id] = (Number(counts[item.id]) || 0) + 1
        const kept = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, USES_LIMIT)
        ctx.updateSettings({
            omniRecents: [item.id, ...prev.filter(id => id !== item.id)].slice(0, RECENT_LIMIT),
            omniUses: Object.fromEntries(kept),
        })
    }

    // Read when the words change (the registry and what can run now with
    // them): what cannot run is greyed, as the OS menu greys it. Not for a wire (it can only go to a node) or one chip.
    const rankedCommands = useMemo(() => {
        if (!commands || wire || chip !== "all" || !searchText.trim()) return []
        const found = findableCommands(commands.registry, commands.getContext())
        const ranked = rankWordEntries(searchText, found, c => ({ displayName: c.label, searchAliases: c.keywords, family: c.category }))
        // What can run first: Enter on the top row always does something.
        return [...ranked.filter(r => r.item.enabled), ...ranked.filter(r => !r.item.enabled)]
    }, [commands, wire, chip, searchText])

    // A search lists its matches flat; an empty one folds families.
    const groupedNodeRows = useMemo((): NodeGroup[] => {
        const nodeRow = (item: OmniItem, lead?: LeadGroup): NodeRow => ({ kind: "node", item, testId: nodeRowTestId(item, lead), lead })
        const hasQuery = searchText.trim().length > 0
        if (hasQuery) {
            const byCategory = new Map<string, OmniItem[]>()
            for (const item of filteredNodeItems) {
                const items = byCategory.get(item.category)
                if (items) items.push(item)
                else byCategory.set(item.category, [item])
            }
            const nodeGroups = Array.from(byCategory, ([category, items]) => ({ key: category, label: categoryLabel(category), rows: items.map(item => nodeRow(item)) }))
            const libraryGroups: NodeGroup[] = rankedLibrary.length === 0 ? [] : [{
                key: "LIBRARY",
                label: "Library",
                rows: rankedLibrary.map(r => ({ kind: "asset", asset: r.item, testId: libraryRowTestId(r.item), nameIndices: r.match.nameIndices })),
            }]
            if (rankedCommands.length === 0) return [...nodeGroups, ...libraryGroups]
            const commandGroup: NodeGroup = {
                key: "COMMANDS",
                label: "Commands",
                rows: rankedCommands.map(r => ({ kind: "command", command: r.item, testId: commandRowTestId(r.item.type), nameIndices: r.match.nameIndices })),
            }
            // Above the nodes when a command that can run is the better match
            // ("settings"), under them otherwise ("blur", "export" with
            // nothing selected).
            const bestNode = rankedNodeItems[0]?.match.score ?? 0
            const leads = rankedCommands[0].item.enabled && rankedCommands[0].match.score > bestNode
            return leads ? [commandGroup, ...nodeGroups, ...libraryGroups] : [...nodeGroups, commandGroup, ...libraryGroups]
        }
        const groups: NodeGroup[] = []
        if (wire) {
            if (wireDefaultItem) groups.push({ key: "DEFAULT", label: LEAD_LABEL.default, rows: [nodeRow(wireDefaultItem, "default")] })
        } else if (recentItems.length > 0 && chip === "all") {
            groups.push({ key: "RECENT", label: LEAD_LABEL.recent, rows: recentItems.map(item => nodeRow(item, "recent")) })
        }
        for (const category of CATEGORY_ORDER) {
            const items = filteredNodeItems.filter((item) => item.category === category)
            if (items.length > 0) groups.push({ key: category, label: categoryLabel(category), rows: browseRows(items, openFamilies) })
        }
        return groups
    }, [filteredNodeItems, searchText, recentItems, wire, wireDefaultItem, chip, openFamilies, rankedCommands, rankedNodeItems, rankedLibrary])

    // With testIDs: a Recent row and its category row are different rows.
    const flattenedNodeRows = useMemo(() => groupedNodeRows.flatMap(group => group.rows), [groupedNodeRows])

    const footerText = (() => {
        if (mode === "nodes") {
            const row = flattenedNodeRows[highlightedIndex]
            if (!row) return ""
            if (row.kind === "asset") return assetFooter(row.asset)
            if (row.kind === "command") {
                // Where it lives, as a menu path: "Help › About Magerie".
                const { category, label, enabled } = row.command
                const path = category ? `${category} › ${label}` : label
                return enabled ? path : `${path} (not available right now)`
            }
            return row.kind === "family" ? row.members.map(m => m.displayName).join(", ") : row.item.description
        }
        const asset = assetItems[highlightedIndex]
        return asset ? assetFooter(asset) : ""
    })()

    // The MEASURED content height bounds the scroll: a row-height model
    // overshot into blank space.
    const [measuredContentHeight, setMeasuredContentHeight] = useState(0)
    const handleListContentLayout = useCallback((e: { height: number }) => {
        setMeasuredContentHeight(prev => (Math.abs(prev - e.height) < 0.5 ? prev : e.height))
    }, [])
    const contentSize = measuredContentHeight > 0 ? { width: 0, height: measuredContentHeight } : undefined

    useOverlayFocus("omni-search", { selfFocus: false })

    useEffect(() => {
        const timer = setTimeout(() => {
            magerie.setFocusByTestId("omni-search")
        }, 16)
        return () => clearTimeout(timer)
    }, [])

    useEffect(() => {
        setHighlightedIndex(0)
        magerie.findElementByTestId("omni-list")?.setScrollOffset(0, 0)
    }, [searchText, nodeChip])

    // Keyboard moves scroll; a hovered row is already on screen.
    const scrollToHighlightRef = useRef(false)
    useEffect(() => {
        if (!scrollToHighlightRef.current) return
        scrollToHighlightRef.current = false
        const node = mode === "nodes" ? flattenedNodeRows[highlightedIndex] : undefined
        const asset = mode === "library" ? assetItems[highlightedIndex] : undefined
        const rowTestId = node ? node.testId : asset ? omniAssetTileTestId(asset) : null
        if (rowTestId) scrollRowIntoView("omni-list", rowTestId, highlightedIndex === 0)
    }, [highlightedIndex, mode, flattenedNodeRows, assetItems])

    const handleNodeItemSelect = useCallback((item: OmniItem) => {
        recordRecentRef.current(item)
        onSelect(item.presetId
            ? { type: "addPreset", presetId: item.presetId }
            : { type: "addNode", nodeType: item.nodeType })
    }, [onSelect])

    // As its menu item: a greyed command does nothing. The menu closes
    // first, so the command acts on the board, not on the menu.
    const handleCommandSelect = useCallback((command: FindableCommand) => {
        if (!command.enabled) return
        onClose()
        runCommand(command.type)
    }, [onClose, runCommand])

    const handleAssetItemSelect = useCallback((item: AssetItem) => {
        onSelect({ type: "addAsset", assetType: item.type, ref: item.ref })
    }, [onSelect])

    const handleAssetItemsChange = useCallback((items: AssetItem[]) => {
        setAssetItems(items)
    }, [])

    // The open menu is an overlay scope: its Escape and Tab work with the
    // search input focused and rank over the board's keys (Tab opens it).
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const keybindingsRef = useRef(keybindings)
    keybindingsRef.current = keybindings
    const wireRef = useRef(wire)
    wireRef.current = wire
    const modeRef = useRef(mode)
    modeRef.current = mode
    useEffect(() => {
        const kb = keybindingsRef.current
        if (!kb) return
        const popScope = kb.pushScope({ id: "overlay:omni" })
        // Tab and Shift+Tab step the chips, wrapping, typed search or not (a
        // chip narrows the search too). A wire search has none.
        const stepChip = (by: 1 | -1) => () => {
            if (wireRef.current) return
            if (modeRef.current === "nodes") setNodeChip(prev => stepIn(NODE_CHIPS.map(c => c.chip), prev, by))
            else setLibraryKind(prev => stepIn(LIBRARY_KINDS.map(k => k.kind), prev, by))
            setHighlightedIndex(0)
        }
        const keys: Array<[string, string, () => void]> = [
            ["Escape", "omni-menu-escape", () => { onCloseRef.current() }],
            ["Tab", "omni-menu-tab", stepChip(1)],
            ["Shift+Tab", "omni-menu-shift-tab", stepChip(-1)],
        ]
        for (const [shortcut, id, callback] of keys) {
            kb.registerCallbackShortcut({ shortcut, id, callback, suppressInTextInput: false, scope: "overlay:omni" })
        }
        return () => {
            for (const [, id] of keys) kb.unregisterCallbackShortcut(id)
            popScope()
        }
    }, [])

    // On BOTH the input and the container: a click off the input focuses
    // the container. Every handled key stops propagation so the input does not
    // double-fire and keys do not reach the board.
    const handleKeyDown = useCallback(
        (e: {
            key: string
            code: string
            shiftKey: boolean
            ctrlKey: boolean
            altKey: boolean
            metaKey: boolean
            preventDefault: () => void
            stopPropagation: () => void
        }) => {
            const currentItems: ReadonlyArray<NodeRow | AssetItem> =
                mode === "nodes" ? flattenedNodeRows : assetItems
            // Right opens the highlighted family, Left closes it (from one of
            // its nodes too). Only with the search empty: a query's arrows
            // move the text cursor.
            const familyKeys = mode === "nodes" && searchText.trim() === ""

            // The Library grid uses contentSize's column formula.
            const isGrid = mode === "library"
            const innerW = 560 - 32
            const gridColumns = Math.max(1, Math.floor((innerW + 12) / 108))

            if (e.key === "ArrowDown") {
                e.preventDefault()
                e.stopPropagation()
                scrollToHighlightRef.current = true
                if (isGrid) {
                    setHighlightedIndex((prev) => {
                        const next = prev + gridColumns
                        return next < currentItems.length ? next : prev
                    })
                } else {
                    setHighlightedIndex((prev) =>
                        prev < currentItems.length - 1 ? prev + 1 : 0
                    )
                }
            } else if (e.key === "ArrowUp") {
                e.preventDefault()
                e.stopPropagation()
                scrollToHighlightRef.current = true
                if (isGrid) {
                    setHighlightedIndex((prev) => {
                        const next = prev - gridColumns
                        return next >= 0 ? next : prev
                    })
                } else {
                    setHighlightedIndex((prev) =>
                        prev > 0 ? prev - 1 : currentItems.length - 1
                    )
                }
            } else if (e.key === "ArrowRight" && isGrid) {
                e.preventDefault()
                e.stopPropagation()
                scrollToHighlightRef.current = true
                setHighlightedIndex((prev) =>
                    prev < currentItems.length - 1 ? prev + 1 : prev
                )
            } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && familyKeys) {
                const row = flattenedNodeRows[highlightedIndex]
                const family = row?.kind === "family" ? row.family : row?.kind === "node" ? row.member : undefined
                if (!family) return
                e.preventDefault()
                e.stopPropagation()
                if (e.key === "ArrowRight") {
                    if (row.kind === "family") toggleFamily(family, true)
                    return
                }
                toggleFamily(family, false)
                if (row.kind === "node") {
                    const at = flattenedNodeRows.findIndex(r => r.kind === "family" && r.family === family)
                    if (at >= 0) { scrollToHighlightRef.current = true; setHighlightedIndex(at) }
                }
            } else if (e.key === "ArrowLeft" && isGrid) {
                e.preventDefault()
                e.stopPropagation()
                scrollToHighlightRef.current = true
                setHighlightedIndex((prev) =>
                    prev > 0 ? prev - 1 : prev
                )
            } else if (e.key === "Enter") {
                e.preventDefault()
                e.stopPropagation()
                if (currentItems.length > 0 && highlightedIndex < currentItems.length) {
                    if (mode === "nodes") {
                        const row = currentItems[highlightedIndex] as NodeRow
                        if (row.kind === "family") toggleFamily(row.family)
                        else if (row.kind === "command") handleCommandSelect(row.command)
                        else if (row.kind === "asset") handleAssetItemSelect(row.asset)
                        else handleNodeItemSelect(row.item)
                    } else {
                        handleAssetItemSelect(currentItems[highlightedIndex] as AssetItem)
                    }
                }
            } else if (e.key === "Escape") {
                e.preventDefault()
                e.stopPropagation()
                onClose()
            }
        },
        [mode, flattenedNodeRows, assetItems, highlightedIndex, handleNodeItemSelect, handleCommandSelect, handleAssetItemSelect, onClose, searchText, toggleFamily]
    )

    const handlePointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
    }, [])

    const handleSearchRowPress = useCallback(() => {
        magerie.setFocusByTestId("omni-search")
    }, [])

    // Consumed over the menu outside the list, so the board does not get them.
    const handleScroll = useCallback((_e: ScrollEvent) => {}, [])
    const handleMagnify = useCallback((_e: MagnifyEvent) => {}, [])

    let flatIndex = 0

    return (
        <>
            {/* Transparent to events, so the board pans. */}
            <View
                testID="omni-backdrop"
                style={styles.topContainer}
            >
                <View
                    testID="omni-menu"
                    style={[styles.container, isDraggingItem && { opacity: 0 }]}
                    onPointerDown={handlePointerDown}
                    onKeyDown={handleKeyDown}
                    onScroll={handleScroll}
                    onMagnify={handleMagnify}
                    focusable={true}
                >
                    {/* Debug probe: the highlighted index. */}
                    <Text testID="omni-debug-highlight" style={{ position: "absolute", left: -9999, top: -9999 }}>
                        {String(highlightedIndex)}
                    </Text>

                    {/* No tabs: the Library panel names itself; a
                        wire's search says what it lists. */}
                    {mode === "library" ? (
                        <View style={styles.titleRow}>
                            <Text testID="omni-library-title" style={styles.titleText}>Library</Text>
                        </View>
                    ) : wire ? (
                        <View style={styles.titleRow}>
                            <Text testID="omni-wire-label" style={styles.titleText}>
                                {`Nodes that ${wire.sourceIsOutput ? "take" : "feed"} ${portTypeLabel(wire.portType)}`}
                            </Text>
                        </View>
                    ) : null}

                    {/* Click anywhere to focus the input. */}
                    <Pressable style={styles.searchRow} onPress={handleSearchRowPress}>
                        <SearchField
                            testID="omni-search"
                            placeholder={
                                mode === "nodes" ? (wire ? "Search nodes..." : "Search nodes and commands...") : "Search library..."
                            }
                            value={searchText}
                            onChangeText={setSearchText}
                            onKeyDown={handleKeyDown}
                            height={28}
                            fontSize={18}
                            fontWeight={300}
                            iconSize={20}
                            gap={12}
                            textColor={overlay.omniItemTextHighlighted}
                            placeholderColor={overlay.omniEmptyText}
                        />
                    </Pressable>
                    {mode === "nodes" && !wire && (
                        <View testID="omni-chips" style={styles.kindRow}>
                            {NODE_CHIPS.map(({ chip: c, label }) => (
                                <Pressable
                                    key={c}
                                    testID={`omni-chip-${c}`}
                                    style={({ hovered }) => [
                                        styles.kindChip,
                                        nodeChip === c ? styles.chipActive : hovered && styles.chipHovered,
                                    ]}
                                    onPress={() => setNodeChip(c)}
                                >
                                    <Text style={[styles.kindChipText, nodeChip === c && styles.chipTextActive]}>{label}</Text>
                                </Pressable>
                            ))}
                        </View>
                    )}
                    {mode === "library" && (
                        <View style={styles.kindRow}>
                            {LIBRARY_KINDS.map(({ kind, label }) => (
                                <Pressable
                                    key={kind}
                                    testID={`omni-kind-${kind}`}
                                    style={({ hovered }) => [
                                        styles.kindChip,
                                        libraryKind === kind ? styles.chipActive : hovered && styles.chipHovered,
                                    ]}
                                    onPress={() => {
                                        setLibraryKind(kind)
                                        setHighlightedIndex(0)
                                    }}
                                >
                                    <Text style={[styles.kindChipText, libraryKind === kind && styles.chipTextActive]}>{label}</Text>
                                </Pressable>
                            ))}
                        </View>
                    )}
                    <View style={styles.searchBorder} />

                    {/* Native scroll. */}
                    <View
                        testID="omni-list"
                        style={styles.listContainer}
                        scrollEnabled={true}
                        contentSize={contentSize}
                    >
                        <View testID="omni-list-content" style={styles.listContent} onLayout={handleListContentLayout}>
                            {mode === "library" ? (
                                <OmniAssetsTab
                                    searchText={searchText}
                                    onSelect={handleAssetItemSelect}
                                    highlightedIndex={highlightedIndex}
                                    onHover={setHighlightedIndex}
                                    onItemsChange={handleAssetItemsChange}
                                    documentRegistry={documentRegistry}
                                    getInDocTextureId={getInDocTextureId}
                                    dragSource={libraryDragSource}
                                    items={libraryItems}
                                />
                            ) : (
                                groupedNodeRows.length === 0 ? (
                                    <View testID="omni-empty" style={styles.emptyState}>
                                        <Text style={styles.emptyText}>No results found</Text>
                                    </View>
                                ) : (
                                    groupedNodeRows.map((group) => (
                                        <View key={group.key}>
                                            {/* A chip already names the one category. */}
                                            {chip === "all" && (
                                                <View testID={GROUP_HEADER_TEST_ID[group.key]} style={styles.categoryHeader}>
                                                    <Text style={styles.categoryLabel}>{group.label}</Text>
                                                </View>
                                            )}
                                            {group.rows.map((row) => {
                                                const itemIndex = flatIndex++
                                                const isHighlighted = itemIndex === highlightedIndex
                                                if (row.kind === "command") {
                                                    const command = row.command
                                                    const chord = resolveShortcut?.(command.type) ?? command.systemShortcut
                                                    return (
                                                        <Pressable
                                                            key={row.testId}
                                                            testID={row.testId}
                                                            style={[styles.nodeItem, isHighlighted && styles.nodeItemHighlighted, !command.enabled && styles.commandDisabled]}
                                                            onPress={() => handleCommandSelect(command)}
                                                            onPointerMove={() => setHighlightedIndex(itemIndex)}
                                                        >
                                                            <View style={styles.nodeLabelWrapper}>
                                                                <Text
                                                                    testID={`${row.testId}-label`}
                                                                    style={[styles.nodeLabel, isHighlighted && styles.nodeLabelHighlighted]}
                                                                >
                                                                    {highlightRuns(command.label, row.nameIndices).map((run, i) => (
                                                                        run.matched
                                                                            ? <Text key={i} style={styles.nodeLabelMatch}>{run.text}</Text>
                                                                            : run.text
                                                                    ))}
                                                                </Text>
                                                            </View>
                                                            {chord ? (
                                                                <View testID={`${row.testId}-shortcut`}>
                                                                    <ShortcutDisplay shortcut={chord} color={colors.textSecondary} />
                                                                </View>
                                                            ) : command.category ? (
                                                                <Text testID={`${row.testId}-category`} style={styles.nodeCategory}>{command.category}</Text>
                                                            ) : null}
                                                        </Pressable>
                                                    )
                                                }
                                                if (row.kind === "asset") {
                                                    const asset = row.asset
                                                    return (
                                                        // A View, as a node row: it drags onto the
                                                        // board as its Library tile does.
                                                        <View
                                                            key={row.testId}
                                                            testID={row.testId}
                                                            style={[styles.nodeItem, isHighlighted && styles.nodeItemHighlighted]}
                                                            onPointerDown={(e: any) => {
                                                                libraryDragSource.onPointerDown(e, assetDragPayload(asset), () => handleAssetItemSelect(asset))
                                                            }}
                                                            onPointerMove={(e: any) => { if (!libraryDragSource.onPointerMove(e)) setHighlightedIndex(itemIndex) }}
                                                            onPointerUp={libraryDragSource.onPointerUp}
                                                            onLostPointerCapture={libraryDragSource.onLostPointerCapture}
                                                        >
                                                            <View style={styles.nodeLabelWrapper}>
                                                                <Text
                                                                    testID={`${row.testId}-label`}
                                                                    style={[styles.nodeLabel, isHighlighted && styles.nodeLabelHighlighted]}
                                                                >
                                                                    {highlightRuns(asset.label, row.nameIndices).map((run, i) => (
                                                                        run.matched
                                                                            ? <Text key={i} style={styles.nodeLabelMatch}>{run.text}</Text>
                                                                            : run.text
                                                                    ))}
                                                                </Text>
                                                            </View>
                                                            <Text testID={`${row.testId}-kind`} style={styles.nodeCategory}>{ASSET_TYPE_LABEL[asset.type]}</Text>
                                                        </View>
                                                    )
                                                }
                                                if (row.kind === "family") {
                                                    return (
                                                        <Pressable
                                                            key={row.testId}
                                                            testID={row.testId}
                                                            style={[styles.nodeItem, isHighlighted && styles.nodeItemHighlighted]}
                                                            onPress={() => { setHighlightedIndex(itemIndex); toggleFamily(row.family) }}
                                                            onPointerMove={() => setHighlightedIndex(itemIndex)}
                                                        >
                                                            <View style={styles.nodeLabelWrapper}>
                                                                <Text
                                                                    testID={`${row.testId}-label`}
                                                                    style={[styles.nodeLabel, isHighlighted && styles.nodeLabelHighlighted]}
                                                                >
                                                                    {row.label}
                                                                </Text>
                                                            </View>
                                                            <Text testID={`${row.testId}-count`} style={styles.nodeCategory}>
                                                                {String(row.members.length)}
                                                            </Text>
                                                            <View style={styles.chevronSlot}>
                                                                <Icon
                                                                    name={row.open ? "ui-chevron-down" : "ui-chevron-right"}
                                                                    size={sizing.iconSizeSm}
                                                                    color={overlay.omniItemCategoryText}
                                                                />
                                                            </View>
                                                        </Pressable>
                                                    )
                                                }
                                                const item = row.item
                                                return (
                                                    // Not Pressable: its press re-render drops the drag's
                                                    // pointer capture.
                                                    <View
                                                        key={row.testId}
                                                        testID={row.testId}
                                                        style={[
                                                            styles.nodeItem,
                                                            row.member !== undefined && styles.memberItem,
                                                            isHighlighted && styles.nodeItemHighlighted,
                                                        ]}
                                                        onPointerDown={(e: any) => {
                                                            lastPressedNodeRef.current = item
                                                            // A preset drags as the preset, not as an empty Subgraph.
                                                            const action: OmniMenuAction = item.presetId
                                                                ? { type: "addPreset", presetId: item.presetId }
                                                                : { type: "addNode", nodeType: item.nodeType }
                                                            itemDragSource.onPointerDown(e, { kind: "omni", action, label: item.displayName }, () => handleNodeItemSelect(item))
                                                        }}
                                                        // Move, not enter: enter fires on mount under a still
                                                        // cursor and would steal the highlight from row 0.
                                                        onPointerMove={(e: any) => { if (!itemDragSource.onPointerMove(e)) setHighlightedIndex(itemIndex) }}
                                                        onPointerUp={itemDragSource.onPointerUp}
                                                        onLostPointerCapture={itemDragSource.onLostPointerCapture}
                                                    >
                                                        <View style={styles.nodeLabelWrapper}>
                                                            <Text
                                                                testID={nodeLabelTestId(item, row.lead)}
                                                                style={[
                                                                    styles.nodeLabel,
                                                                    isHighlighted && styles.nodeLabelHighlighted,
                                                                ]}
                                                            >
                                                                {highlightRuns(item.displayName, nodeMatchById.get(item.id)?.nameIndices ?? []).map((run, i) => (
                                                                    run.matched
                                                                        ? <Text key={i} style={styles.nodeLabelMatch}>{run.text}</Text>
                                                                        : run.text
                                                                ))}
                                                            </Text>
                                                        </View>
                                                        {searchText.trim() !== "" && item.familyLabel && (
                                                            <Text testID={nodeFamilyTestId(item, row.lead)} style={styles.nodeCategory}>
                                                                {item.familyLabel}
                                                            </Text>
                                                        )}
                                                    </View>
                                                )
                                            })}
                                        </View>
                                    ))
                                )
                            )}
                        </View>
                    </View>
                    <View style={styles.searchBorder} />
                    <View testID="omni-footer" style={styles.footer}>
                        <Text testID="omni-footer-text" numberOfLines={1} style={[styles.footerText, { textOverflow: "ellipsis" }]}>
                            {footerText}
                        </Text>
                    </View>
                </View>
            </View>
        </>
    )
}
