// One section per source, each a fixed-size tile grid; a header dot carries
// the source's colour so MAL "charcoal" and User Library "charcoal" tell
// apart without per-tile chrome. "In Document" shows exported assets only
// (`scanAssets` gates on the Export toggle).
//
// Thumbnails go through the shared libraryBlobTextures pipeline ("original"
// variant), cached for the app lifetime. A brush with no baked thumbnail
// gets a live render instead (see "Live brush preview fallback").

import React, { useMemo, useRef, useEffect, useState, useCallback, useSyncExternalStore } from "react"
import { View, Text, Image, Icon } from "../components"
import { useColors, useOverlay, useTypography, LIBRARY_LINK_COLORS } from "../theme"
import { useMalOptional } from "../mal"
import { useUserLibraryOptional } from "../user-library"
import type { MalAssetMeta } from "../mal"
import { createBudgetedTaskQueue } from "./budgetedTaskQueue"
import { useBudgetedResource } from "./useBudgetedResource"
import { brushTextureRecoveries, subscribeBrushTextureRecoveries } from "../canvas"
import { rankOmniEntries } from "./omniSearch"
import { bareBlobId, peekLibraryBlobTexture, getOrCreateLibraryBlobTexture } from "./libraryBlobTextures"
import { renderRegistryBrushPreview } from "./brushAutoPreview"
import type { BrushNodeParams } from "../document"
import { refToString } from "../assets"
import type { AssetRef } from "../assets"
import type { InternalDragSource, InternalDragPayload } from "../context"
import { resolveLibraryRef } from "../library"
import type { LibraryAssetMeta, LibraryRegistry } from "../library"

declare const magerie: {
    gpu: {
        loadImageFromFile: (path: string) => { textureId: string; width: number; height: number } | undefined
        hasTexture?: (textureId: string) => boolean
        releaseTexture: (textureId: string) => void
    }
}

export interface AssetItem {
    /** Dispatched to its library via `resolveLibraryRef`. */
    ref: AssetRef
    type: "brush" | "image" | "subgraph"
    label: string
    /** Brush: previewThumbnail; image: assetRef; subgraph: none (an icon). */
    thumbnailBlobId: string | null
}

export interface OmniAssetsTabProps {
    searchText: string
    onSelect: (item: AssetItem) => void
    /** Into the flattened, grouped list. */
    highlightedIndex: number
    onHover: (index: number) => void
    /** The grouped flat list, so the parent's keyboard nav stays in bounds. */
    onItemsChange: (items: AssetItem[]) => void
    /** Absent: no In Document section. */
    documentRegistry?: LibraryRegistry | null
    /** In-document Image pixels live in the paint canvas, not a blob. */
    getInDocTextureId?: (nodeId: string) => string | null
    /** Tiles drag onto the board; a brush also onto an Action Bar slot. */
    dragSource: InternalDragSource
    /** Parent-owned: the kind chips filter them above the grid. */
    items: AssetItem[]
}

const TILE_SIZE = 96
const TILE_GAP = 12
const GRID_PADDING = 16

function thumbnailBlobIdForAsset(meta: LibraryAssetMeta, registry: LibraryRegistry): string | null {
    if (meta.type === "subgraph") return null
    const node = registry.getNode(meta.id)
    if (!node) return null
    if (meta.type === "brush") {
        return bareBlobId((node.params as { previewThumbnail?: string } | undefined)?.previewThumbnail)
    }
    if (meta.type === "image") {
        return bareBlobId((node.params as { assetRef?: string } | undefined)?.assetRef)
    }
    return null
}

/** Null for external / proxy refs. */
function sourceIdFromRef(ref: AssetRef): string | null {
    if (ref.kind === "mal") return ref.id
    if (ref.kind === "userLib") return ref.id
    if (ref.kind === "embedded") return ref.id
    return null
}

export type AssetSource = "doc" | "userLib" | "mal"

export interface AssetSourceGroup {
    source: AssetSource
    label: string
    items: AssetItem[]
}

/** Null for external / proxy refs. */
function assetSourceFromRef(ref: AssetRef): AssetSource | null {
    if (ref.kind === "embedded") return "doc"
    if (ref.kind === "userLib") return "userLib"
    if (ref.kind === "mal") return "mal"
    return null
}

const SOURCE_ORDER: AssetSource[] = ["doc", "userLib", "mal"]
const SOURCE_LABELS: Record<AssetSource, string> = {
    doc: "In Document",
    userLib: "User Library",
    mal: "Magerie Library",
}
// A function on purpose: reading LIBRARY_LINK_COLORS at module init races
// the theme module's initialization in the bundle.
function sourceColor(source: AssetSource): string {
    if (source === "userLib") return LIBRARY_LINK_COLORS.userLib
    if (source === "mal") return LIBRARY_LINK_COLORS.mal
    return "#34d399"
}

/**
 * Keeps input order within a section, omits empty sections, drops external /
 * proxy refs. The flattened result is the keyboard-nav order: render and
 * the pushed flat list both derive from it.
 */
export function groupAssetsBySource(items: AssetItem[]): AssetSourceGroup[] {
    const bySource = new Map<AssetSource, AssetItem[]>()
    for (const item of items) {
        const source = assetSourceFromRef(item.ref)
        if (!source) continue
        const arr = bySource.get(source)
        if (arr) arr.push(item)
        else bySource.set(source, [item])
    }
    const groups: AssetSourceGroup[] = []
    for (const source of SOURCE_ORDER) {
        const groupItems = bySource.get(source)
        if (groupItems && groupItems.length > 0) {
            groups.push({ source, label: SOURCE_LABELS[source], items: groupItems })
        }
    }
    return groups
}

/** Unfiltered, from every source; the user library is one registry per
 *  `~/.magerie/user-library/*.mage`. */
export function useLibraryAssetItems(documentRegistry: LibraryRegistry | null | undefined): AssetItem[] {
    const mal = useMalOptional()
    const userLib = useUserLibraryOptional()
    return useMemo<AssetItem[]>(() => {
        const out: AssetItem[] = []
        if (documentRegistry) {
            for (const meta of documentRegistry.list()) {
                out.push({
                    ref: { kind: "embedded", id: meta.id } as AssetRef,
                    type: meta.type,
                    label: meta.label,
                    thumbnailBlobId: thumbnailBlobIdForAsset(meta, documentRegistry),
                })
            }
        }
        const malReg = mal.registry
        if (malReg) {
            for (const meta of malReg.list()) {
                out.push({
                    ref: { kind: "mal", id: meta.id } as AssetRef,
                    type: meta.type,
                    label: meta.label,
                    thumbnailBlobId: thumbnailBlobIdForAsset(meta, malReg),
                })
            }
        }
        for (const userLibReg of userLib.registries) {
            for (const meta of userLibReg.list()) {
                out.push({
                    ref: {
                        kind: "userLib",
                        libId: userLibReg.libId,
                        id: meta.id,
                    } as AssetRef,
                    type: meta.type,
                    label: meta.label,
                    thumbnailBlobId: thumbnailBlobIdForAsset(meta, userLibReg),
                })
            }
        }
        return out
    }, [documentRegistry, mal.registry, userLib.registries])
}

/** What a Library item drags as: a brush as kind "brush", so Action Bar
 *  slot-assign works too; else the add the Omni menu makes. */
export function assetDragPayload(item: AssetItem, textureId?: string | null): InternalDragPayload {
    return item.type === "brush"
        ? { kind: "brush", assetRef: item.ref, previewTextureId: textureId ?? undefined }
        : { kind: "omni", action: { type: "addAsset", assetType: item.type, ref: item.ref }, label: item.label, previewTextureId: textureId ?? undefined }
}

/** For keyboard scroll-into-view. */
export function omniAssetTileTestId(item: AssetItem): string {
    return `omni-asset-${item.type}-${assetSourceFromRef(item.ref) ?? "unknown"}-${sourceIdFromRef(item.ref) ?? "unknown"}`
}

export function OmniAssetsTab({
    searchText,
    onSelect,
    highlightedIndex,
    onHover,
    onItemsChange,
    documentRegistry,
    getInDocTextureId,
    dragSource,
    items,
}: OmniAssetsTabProps) {
    const overlay = useOverlay()
    const colors = useColors()
    const typo = useTypography()

    const resolveItemRegistry = useCallback(
        (ref: AssetRef): LibraryRegistry | null =>
            ref.kind === "embedded" ? (documentRegistry ?? null) : resolveLibraryRef(ref),
        [documentRegistry],
    )

    const filteredItems = useMemo(() => {
        if (!searchText.trim()) return items
        return rankOmniEntries(searchText, items, item => ({ displayName: item.label })).map(r => r.item)
    }, [items, searchText])

    const groups = useMemo(() => groupAssetsBySource(filteredItems), [filteredItems])
    const orderedItems = useMemo(() => groups.flatMap(g => g.items), [groups])

    const onItemsChangeRef = useRef(onItemsChange)
    onItemsChangeRef.current = onItemsChange
    useEffect(() => {
        onItemsChangeRef.current(orderedItems)
    }, [orderedItems])

    // No cache clear on unmount: that regenerated every thumb-less brush on
    // each Library entry. The cache is LRU-capped and content-validated.

    if (items.length === 0) {
        return (
            <View style={{ padding: 32, alignItems: "center", gap: 6 }}>
                <Text style={{ fontSize: typo.fontSizeLg, color: overlay.omniEmptyText }}>
                    Nothing in your library yet
                </Text>
                <Text style={{ fontSize: typo.fontSizeSm, color: overlay.omniEmptyText }}>
                    Toggle Export on a brush, image, or subgraph to add it here, or drop .mage files into ~/.magerie/user-library/.
                </Text>
            </View>
        )
    }
    if (filteredItems.length === 0) {
        return (
            <View style={{ padding: 32, alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: typo.fontSizeLg, color: overlay.omniEmptyText }}>
                    No results found
                </Text>
            </View>
        )
    }

    let flatIdx = 0
    return (
        <View style={{ paddingVertical: 6 }}>
            {groups.map((group) => (
                <View key={group.source}>
                    <View
                        style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 7,
                            paddingHorizontal: 20,
                            paddingTop: 12,
                            paddingBottom: 6,
                        }}
                    >
                        <View
                            style={{
                                width: 7,
                                height: 7,
                                borderRadius: 4,
                                backgroundColor: sourceColor(group.source),
                            }}
                        />
                        <Text
                            style={{
                                fontSize: typo.fontSizeSm,
                                fontWeight: 600 as const,
                                letterSpacing: 0.8,
                                textTransform: "uppercase" as const,
                                color: overlay.omniCategoryText,
                            }}
                        >
                            {group.label}
                        </Text>
                    </View>
                    <View
                        style={{
                            flexDirection: "row",
                            flexWrap: "wrap",
                            paddingHorizontal: GRID_PADDING,
                            gap: TILE_GAP,
                        }}
                    >
                        {group.items.map((item) => {
                            const idx = flatIdx++
                            const liveTextureId =
                                group.source === "doc" && item.type !== "brush"
                                    ? (getInDocTextureId?.(sourceIdFromRef(item.ref) ?? "") ?? null)
                                    : null
                            return (
                                <AssetTile
                                    key={`${item.type}:${refToString(item.ref)}`}
                                    item={item}
                                    source={group.source}
                                    registry={resolveItemRegistry(item.ref)}
                                    liveTextureId={liveTextureId}
                                    isHighlighted={idx === highlightedIndex}
                                    onPress={() => onSelect(item)}
                                    onHover={() => onHover(idx)}
                                    dragSource={dragSource}
                                />
                            )
                        })}
                    </View>
                </View>
            ))}
        </View>
    )
}

interface AssetTileProps {
    item: AssetItem
    source: AssetSource
    registry: LibraryRegistry | null
    liveTextureId: string | null
    isHighlighted: boolean
    onPress: () => void
    // On cursor motion, not mount: opening the menu over a tile must not
    // highlight it (as OmniMenu.tsx's onPointerMove).
    onHover: () => void
    dragSource: InternalDragSource
}

function AssetTile({ item, source, registry, liveTextureId, isHighlighted, onPress, onHover, dragSource }: AssetTileProps) {
    const overlay = useOverlay()
    const colors = useColors()
    const typo = useTypography()

    const sourceId = sourceIdFromRef(item.ref)
    const cachedTexture = useLibraryThumbnailTexture(item.thumbnailBlobId, registry)
    const liveBrushTexture = useLibraryLiveBrushPreview(
        item.type === "brush" && !cachedTexture ? sourceId : null,
        registry,
    )
    const textureId = cachedTexture ?? liveBrushTexture ?? liveTextureId

    const tileTestID = omniAssetTileTestId(item)

    const dragPayload = assetDragPayload(item, textureId)

    return (
        // Not Pressable: its press-state re-render on pointer-down drops the
        // drag's pointer capture.
        <View
            testID={tileTestID}
            style={{
                width: TILE_SIZE,
                alignItems: "center" as const,
                gap: 6,
                padding: 6,
                borderRadius: 8,
                backgroundColor: isHighlighted ? overlay.omniItemHighlight : "transparent",
            }}
            onPointerDown={(e: any) => dragSource.onPointerDown(e, dragPayload, onPress)}
            onPointerMove={(e: any) => { if (!dragSource.onPointerMove(e)) onHover() }}
            onPointerUp={dragSource.onPointerUp}
            onLostPointerCapture={dragSource.onLostPointerCapture}
        >
            <View
                style={{
                    width: TILE_SIZE - 12,
                    height: TILE_SIZE - 12,
                    borderRadius: 6,
                    // User-library and in-document brush thumbnails are
                    // often transparent, and the dark tile would read as a
                    // black-background brush; MAL's are opaque white.
                    backgroundColor: (source === "userLib" || source === "doc") && item.type === "brush"
                        ? "#fff"
                        : "rgba(0,0,0,0.35)",
                    overflow: "hidden",
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                {textureId ? (
                    <Image
                        testID={`${tileTestID}-thumb`}
                        textureId={textureId}
                        resizeMode="contain"
                        style={{ width: "100%", height: "100%" }}
                    />
                ) : item.type === "subgraph" ? (
                    <Icon name="ui-workflow" size={36} color={colors.textSecondary} />
                ) : item.type === "image" ? (
                    <Icon name="ui-image" size={32} color={colors.textSecondary} />
                ) : (
                    <Icon name="ui-brush" size={32} color={colors.textSecondary} />
                )}
            </View>
            <Text
                style={{
                    fontSize: typo.fontSizeSm,
                    color: isHighlighted ? overlay.omniItemTextHighlighted : overlay.omniItemText,
                }}
                numberOfLines={1}
            >
                {item.label}
            </Text>
        </View>
    )
}

/** Null until extraction and upload finish (one effect tick). */
function useLibraryThumbnailTexture(
    blobId: string | null,
    registry: LibraryRegistry | null,
): string | null {
    const [textureId, setTextureId] = useState<string | null>(() =>
        blobId ? peekLibraryBlobTexture(blobId, "original") : null
    )
    useEffect(() => {
        if (!blobId || !registry) {
            setTextureId(null)
            return
        }
        setTextureId(getOrCreateLibraryBlobTexture(registry, blobId, "original"))
    }, [blobId, registry])
    return textureId
}

// Live brush preview fallback: with no baked `previewThumbnail`, replay the
// brush stroke (`renderRegistryBrushPreview`, a transient native canvas copied
// to a JS-owned texture), kept off the frame budget by:
//
//   1. Generation is ASYNC and budgeted: tiles mount with their icon and
//      previews stream in through a queue that yields after
//      LIVE_PREVIEW_TICK_BUDGET_MS. Cache hits resolve synchronously.
//   2. The texture cache PERSISTS for the app lifetime (like the shared
//      libraryBlobTextures cache). Soundness:
//        - keys carry the source registry's path + brush id, so same-id
//          brushes from different libraries can't collide;
//        - a params fingerprint, so an edited brush regenerates (blind
//          spot, shared with baked thumbnails: only the shape/grain
//          Image's PIXELS changing), and the brush texture recoveries, so a
//          preview drawn while its shape or grain was unread does too (#901);
//        - an LRU cap bounds GPU memory
//          (LIVE_PREVIEW_CACHE_MAX × 192² RGBA ≈ 9 MB worst case).

interface LivePreviewEntry {
    paramsKey: string
    textureId: string
}

/** key: `${registry.sourcePath}#${brushId}`; insertion order = LRU order. */
const livePreviewCache = new Map<string, LivePreviewEntry>()

// The 84px tile at 2x DPR, with margin.
const LIVE_PREVIEW_SIZE = 192
const LIVE_PREVIEW_CACHE_MAX = 64
const LIVE_PREVIEW_TICK_BUDGET_MS = 12

function liveCacheKey(registry: LibraryRegistry, brushId: string): string {
    return `${registry.sourcePath ?? ""}#${brushId}`
}

/** Plain JSON.stringify is enough: the same deserializer makes every params
 *  object, and a spurious mismatch costs one regeneration, never staleness. */
function liveParamsKey(params: BrushNodeParams): string {
    return `${JSON.stringify(params)}#t${brushTextureRecoveries()}`
}

function evictLivePreviewsOverCap(): void {
    while (livePreviewCache.size > LIVE_PREVIEW_CACHE_MAX) {
        const oldest = livePreviewCache.keys().next().value as string | undefined
        if (oldest === undefined) return
        const entry = livePreviewCache.get(oldest)
        livePreviewCache.delete(oldest)
        if (entry) {
            try { magerie.gpu.releaseTexture(entry.textureId) } catch { /* already released */ }
        }
    }
}

/** Never renders. */
function peekLiveBrushPreview(brushId: string, registry: LibraryRegistry): string | null {
    const node = registry.getNode(brushId)
    if (!node || node.type !== "brush") return null
    const params = node.params as BrushNodeParams | undefined
    if (!params) return null
    const entry = livePreviewCache.get(liveCacheKey(registry, brushId))
    if (!entry || entry.paramsKey !== liveParamsKey(params)) return null
    if (magerie.gpu.hasTexture?.(entry.textureId) === false) return null
    return entry.textureId
}

/** Renders synchronously on a miss: for one-shot callers and tests; UI goes
 *  through `requestLiveBrushPreview`. */
export function getOrCreateLiveBrushPreview(brushId: string, registry: LibraryRegistry): string | null {
    const node = registry.getNode(brushId)
    if (!node || node.type !== "brush") return null
    const params = node.params as BrushNodeParams | undefined
    if (!params) return null
    const key = liveCacheKey(registry, brushId)
    const paramsKey = liveParamsKey(params)
    const cached = livePreviewCache.get(key)
    if (cached && cached.paramsKey === paramsKey && magerie.gpu.hasTexture?.(cached.textureId) !== false) {
        // Re-insert: Map order is the LRU order.
        livePreviewCache.delete(key)
        livePreviewCache.set(key, cached)
        return cached.textureId
    }
    if (cached) {
        try { magerie.gpu.releaseTexture(cached.textureId) } catch { /* already released */ }
        livePreviewCache.delete(key)
    }
    const textureId = renderRegistryBrushPreview(brushId, registry, LIVE_PREVIEW_SIZE)
    if (!textureId) return null
    livePreviewCache.set(key, { paramsKey, textureId })
    evictLivePreviewsOverCap()
    return textureId
}

/** For tests and GPU-context resets; the cache persists by design. */
export function clearLivePreviewCache(): void {
    for (const entry of livePreviewCache.values()) {
        try { magerie.gpu?.releaseTexture(entry.textureId) } catch { /* already released */ }
    }
    livePreviewCache.clear()
}

// One request per (registry path, brush id), fanned out to every waiting tile.
const livePreviewQueue = createBudgetedTaskQueue<
    { brushId: string; registry: LibraryRegistry },
    string | null
>(
    ({ brushId, registry }) => getOrCreateLiveBrushPreview(brushId, registry),
    LIVE_PREVIEW_TICK_BUDGET_MS,
)

/** Returns an unsubscribe. */
function requestLiveBrushPreview(
    brushId: string,
    registry: LibraryRegistry,
    onReady: (textureId: string | null) => void,
): () => void {
    return livePreviewQueue.request(liveCacheKey(registry, brushId), { brushId, registry }, onReady)
}

function useLibraryLiveBrushPreview(
    brushId: string | null,
    registry: LibraryRegistry | null,
): string | null {
    const recoveries = useSyncExternalStore(subscribeBrushTextureRecoveries, brushTextureRecoveries)
    return useBudgetedResource(
        () => (brushId && registry ? peekLiveBrushPreview(brushId, registry) : null),
        onReady => (brushId && registry ? requestLiveBrushPreview(brushId, registry, onReady) : () => {}),
        [brushId, registry, recoveries],
    )
}
