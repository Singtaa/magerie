// ActionBar: one bar of ten compact cells, flush to the window's bottom
// edge (docs/design/action-bar-2.md). Each cell is a square tile, about a
// toolbar button's size: its key in the top left corner, what it holds in the
// middle (a command's or tool's icon, a group's silhouette, a lasso's
// outline, a brush's stroke, a colour's swatch), a group's live count at the
// top right and a command's main parameter along the bottom. The name is the
// tooltip's. An empty cell is a faint well with its key. Clicking a cell recalls it (mouse parity with the number
// keys); a colour or brush drag drops onto a cell. The bar shows while the
// pointer is near it or a drag is on.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, Pressable, Icon, Image, Path, GlassPill, NoticeBubble, useContextMenuOptional } from "../components"
import { useColors, useEffects, useOverlay, useSpacing, useTypography } from "../theme"
import { Tooltip } from "../tooltip"
import { useCommandsOptional } from "../commands"
import { formatShortcutForDisplay, useShortcutResolver } from "../keybindings"
import { useInternalDragOptional } from "../context"
import type { InternalDragPayload } from "../context"
import { slotKeyLabel, ACTION_BAR_SLOT_COUNT } from "./slots"
import type { ActionBarData, ActionBarPointer, ActionBarPointerFeed, ActionBarSlot, ActionBarTrigger, BrushSlotSnapshot, NodeGroupSlotView } from "./types"
import { useSlotCommands } from "./slotCommands"
import { silhouettePath, lassoOutlinePath } from "./slotView"
import { commandIcon, toolIcon } from "./slotIcons"
import { REVEAL } from "./reveal"
import { useBarReveal } from "./useBarReveal"
import { refToString } from "../assets"
import { resolveInstanceSource } from "../library"
import { brushThumbnailLook } from "../brush"
import type { AssetRef } from "../assets"

export interface ActionBarProps {
    /** The testID root ("action-bar"): its cells are `<root>-slot-<i>`. An
     *  editor's bar has its own, as the board's is up under it. */
    testID?: string
    /** Told each time the bar goes up or down (an editor makes room). */
    onUpChange?: (up: boolean) => void
    /** The reveal zone's height in pt: REVEAL.edgeZone over a timeline
     *  docked at the bottom, so a rest on its last row never raises it. */
    revealZone?: number
    /** While true the bar never rises: a scrub or key drag below it. */
    heldDown?: boolean
    /** The active graph's Action Bar. */
    data: ActionBarData
    /** Live view of each node-group slot, by index (`nodeGroupView`, computed
     *  by the graph's owner from the live board). Drives the count, the
     *  silhouette, the dimmed "all members gone" state and the tooltip. Absent
     *  (tests, examples): the chip falls back to the stored ids. */
    nodeGroupViews?: ReadonlyArray<NodeGroupSlotView | null>
    /** Recall the slot at index (0-9). Mouse parity with the number keys. */
    onRecallSlot: (index: number) => void
    /** Assign a slot from a drop (internal color/brush drag). Index 0-9. */
    onAssignSlot?: (index: number, slot: ActionBarSlot) => void
    /** Clear (empty) the slot at index. Wired to the right-click → "Clear"
     *  menu. The only way to empty a color/brush slot (Cmd+# only assigns
     *  node-group / lasso). Needs a ContextMenuProvider ancestor to surface. */
    onClearSlot?: (index: number) => void
    /** Resolve a brush slot to a GPU thumbnail texture id, for the brush chip.
     *  Keyed by `presetId` (Brush-picker brushes) or `assetRef` (Omni Library
     *  brushes, #259; with the slot's `snapshot` for a User Library brush,
     *  #273). The App owns this (it has the preset list + libraries +
     *  `magerie.gpu`); absent in tests/examples, where the chip shows a fallback
     *  icon. */
    resolveBrushThumbnail?: (presetId: string, assetRef?: AssetRef, snapshot?: BrushSlotSnapshot) => string | undefined
    /** Bumps when brush thumbnails regenerate (stroke end / paint-mode exit) so
     *  brush chips re-resolve their thumbnail. */
    brushThumbnailVersion?: number
    /** Preset id of the active brush tool's current brush, or undefined when no
     *  brush-using tool is active. A brush slot whose `presetId` matches gets a
     *  subtle "active" background tint. */
    activeBrushPresetId?: string
    /** The slot just recalled, with a token that bumps on every recall (click or
     *  number key) so repeat triggers re-fire the bright flash and the peek. A
     *  `refusal` (a replay or a bind that did nothing) shows above the bar. */
    triggered?: ActionBarTrigger
    /** The slot just assigned (Cmd+#, Shift+#, a drop), with a token that
     *  bumps on every assign: fires the accent pulse, distinct from the
     *  recall flash (AB-7). */
    assigned?: { index: number; token: number }
    /** Distance from the bottom edge, px. Default 0: the bar docks there. */
    bottomInset?: number
    /** The board's pointer. Given, the bar shows only while the pointer is
     *  near it (or a colour / brush drag is on); absent (examples), it always
     *  shows. */
    pointerFeed?: ActionBarPointerFeed
}

/** A slot's cell: ten of them, always, so a slot never moves. Square and
 *  about a toolbar button's size (80 x 62 cells made an 816 x 78 pt slab),
 *  so the bar is 448 x 52 pt. */
const CELL = 44
/** The rounded tile inside a cell, 4 pt from its neighbours: hover and
 *  press fill it; empty, it is a well. */
const TILE_INSET = 2
const TILE_RADIUS = 8
/** Around the cells: a little more under them, before the window's edge. */
const BAR_PAD_BOTTOM = 5
const BAR_PAD_TOP = 3
const BAR_PAD_X = 4
/** The key in the tile's top left corner, the count in its top right, the
 *  parameter along its bottom. */
const CORNER_X = 4
const CORNER_Y = 3
/** A cell with a parameter line lifts its middle above the line. */
const DETAIL_ROOM = 11
/** A colour parameter's bar along the bottom. */
const DETAIL_COLOUR_X = 11
const DETAIL_COLOUR_H = 6
const HEX_COLOR = /^#[0-9a-f]{6}$/i
/** The pill's height. */
const PILL_H = CELL + BAR_PAD_TOP + BAR_PAD_BOTTOM
/** Hidden, the pill sits this far below its place: its height and its
 *  shadow, so nothing of it is drawn. */
const HIDDEN_DROP = PILL_H + 24
/** The middle of a cell: an icon, a portrait, a swatch, a thumbnail. */
const ICON_SIZE = 18
/** Side of the square the lasso outline is fitted into. */
const PORTRAIT_SIZE = 20
/** The group silhouette's box: landscape, as most board groups are (a
 *  square portrait read as two tiny grey blocks). Its members keep 3 pt a
 *  side and a 1 pt gap between neighbours. */
const SILHOUETTE_W = 28
const SILHOUETTE_H = 16
const SILHOUETTE_GAP = 1
const SILHOUETTE_MIN = 3
const SWATCH_SIZE = 18
const THUMB_SIZE = 20
/** An empty cell's key: there, but quiet. */
const EMPTY_KEY_OPACITY = 0.5
/** Labels named in a group's tooltip before "+N". */
const TOOLTIP_LABELS = 4

/** The bar's testID root, for its cells: two bars can be up at once (the
 *  board's under an open 3D editor's), and each measures its own. */
const BarId = createContext("action-bar")

/** Index of the slot chip whose on-screen rect contains (x, y), or null.
 *  Shared by the drop handler and the hover-highlight (both hit-test the live
 *  chip rects, which are stable while a drag is in progress). */
function slotIndexAtPoint(bid: string, x: number, y: number): number | null {
    for (let i = 0; i < ACTION_BAR_SLOT_COUNT; i++) {
        const r = magerie.findElementByTestId(`${bid}-slot-${i}`)?.getScreenRect()
        if (r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return i
    }
    return null
}

function colorToHex(c: { r: number; g: number; b: number }): string {
    const ch = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")
    return `#${ch(c.r)}${ch(c.g)}${ch(c.b)}`
}

/**
 * Does this brush slot hold the currently-active brush (→ accent wash)?
 * Matches by `presetId` (Brush-picker brushes) OR by the assetRef-derived id
 * that recall installs as the active preset for an Omni-Library slot: embedded
 * → `node:<id>`, cross-library (mal/userLib) → `refToString` (#259). Without
 * the assetRef arm, assetRef slots never highlight even while active.
 */
function isActiveBrushSlot(slot: ActionBarSlot, activeBrushPresetId: string | undefined): boolean {
    if (slot.kind !== "brush" || activeBrushPresetId == null) return false
    if (slot.presetId) return slot.presetId === activeBrushPresetId
    if (slot.assetRef) {
        const id = slot.assetRef.kind === "embedded" ? `node:${slot.assetRef.id}` : refToString(slot.assetRef)
        return id === activeBrushPresetId
    }
    return false
}

/** Stored item count of a node-group slot, for when no live view is given. */
function storedCount(slot: Extract<ActionBarSlot, { kind: "nodeGroup" }>): number {
    return slot.nodeIds.length + slot.connectionIds.length + slot.strokeIds.length
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** What the chip's tooltip says: what the slot holds (AB-6). */
function slotTooltip(slot: ActionBarSlot, view: NodeGroupSlotView | null | undefined): { title: string; description?: string; details: string } {
    const clear = "Right-click to clear."
    switch (slot.kind) {
        case "nodeGroup": {
            if (view && view.liveCount === 0) {
                return { title: "Empty group", description: "Its nodes were deleted. Undo brings them back.", details: clear }
            }
            const nodes = view ? view.nodeCount : slot.nodeIds.length
            const strokes = view ? view.strokeCount : slot.strokeIds.length
            const wires = view ? view.connectionCount : slot.connectionIds.length
            const parts: string[] = []
            if (nodes > 0) parts.push(plural(nodes, "node"))
            if (strokes > 0) parts.push(plural(strokes, "stroke"))
            if (wires > 0) parts.push(plural(wires, "wire"))
            const labels = view?.labels ?? []
            const shown = labels.slice(0, TOOLTIP_LABELS).join(", ")
            const more = labels.length > TOOLTIP_LABELS ? `, +${labels.length - TOOLTIP_LABELS}` : ""
            return {
                title: parts.join(", ") || "Group",
                description: shown ? shown + more : undefined,
                details: "Press again to frame it. " + clear,
            }
        }
        case "lasso":
            return { title: "Lasso selection", details: "Press again to frame it. " + clear }
        case "color":
            return { title: `Color ${colorToHex(slot.color).toUpperCase()}`, details: clear }
        case "brush":
            return { title: brushName(slot), details: clear }
        case "command":
            return { title: slot.command.label, details: clear }
        case "tool":
            return { title: slot.label, details: clear }
    }
}

export function ActionBar({ data, nodeGroupViews, onRecallSlot, onAssignSlot, onClearSlot, resolveBrushThumbnail, brushThumbnailVersion, activeBrushPresetId, triggered, assigned, bottomInset = 0, pointerFeed, testID: bid = "action-bar", onUpChange, revealZone, heldDown }: ActionBarProps) {
    // The App's slot commands: one whose extension is gone or broken dims.
    const slotCommands = useSlotCommands()
    const colors = useColors()
    const overlay = useOverlay()
    const effects = useEffects()
    const typography = useTypography()

    // Right-click a filled chip → a one-item "Clear" menu that empties the
    // slot. This is the only way to remove a color/brush slot, since Cmd+#
    // only assigns node-group / lasso slots. Read through refs so the handler
    // is stable (the context value's identity flips when the menu opens). The
    // gesture no-ops without a ContextMenuProvider ancestor (tests/examples).
    const contextMenu = useContextMenuOptional()
    const contextMenuRef = useRef(contextMenu)
    contextMenuRef.current = contextMenu
    // The bar stays up while its own menu is open.
    const [menuAsked, setMenuAsked] = useState(false)
    const menuWasOpen = useRef(false)
    const menuIsOpen = !!contextMenu?.isOpen
    useEffect(() => {
        if (menuWasOpen.current && !menuIsOpen) setMenuAsked(false)
        menuWasOpen.current = menuIsOpen
    }, [menuIsOpen])
    const onClearSlotRef = useRef(onClearSlot)
    onClearSlotRef.current = onClearSlot
    const handleRequestClear = useCallback((index: number, e: any) => {
        const cm = contextMenuRef.current
        const clear = onClearSlotRef.current
        if (!cm || !clear) return
        e.stopPropagation()
        setMenuAsked(true)
        cm.openContextMenu(
            [{ label: "Clear", onSelect: () => clear(index) }],
            { x: e.x, y: e.y },
            { placement: "above" },
        )
    }, [])

    // An in-progress color/brush internal drag reveals the empty slots as drop
    // targets (the bar expands to all 10) and the bar registers itself as a
    // drop zone. Reading state.payload (a snapshot taken at drag start) is fine
    // here — it is set before isDragging flips true.
    const drag = useInternalDragOptional()
    const payloadKind = drag?.state.payload?.kind
    const revealing = !!drag?.state.isDragging && (payloadKind === "color" || payloadKind === "brush")

    // Register the bar as a drop zone while it is mounted. The handler hit-tests
    // the slot chips and assigns the dropped payload to the slot under the
    // cursor (overwriting a filled slot is intentional, like Cmd+# overwrite).
    // Captures the stable register/unregister callbacks (not the whole context
    // value, whose identity changes when isDragging toggles) so the effect runs
    // once per mount.
    const registerDropZone = drag?.registerDropZone
    const unregisterDropZone = drag?.unregisterDropZone
    const onAssignSlotRef = useRef(onAssignSlot)
    onAssignSlotRef.current = onAssignSlot
    useEffect(() => {
        if (!registerDropZone || !unregisterDropZone) return
        const handler = (payload: InternalDragPayload, x: number, y: number): boolean => {
            // The bar only accepts color + brush. Decline anything else (an
            // `omni` node / image / subgraph drag) so the drop falls through to
            // the Board's bounds-less fallback zone (#259).
            if (payload.kind !== "color" && payload.kind !== "brush") return false
            const i = slotIndexAtPoint(bid, x, y)
            // Inside the bar but between slots — consume it (a near-miss
            // shouldn't fall through and spawn a node on the board behind it).
            if (i === null) return true
            if (payload.kind === "color") {
                onAssignSlotRef.current?.(i, { kind: "color", color: payload.color })
            } else {
                onAssignSlotRef.current?.(i, { kind: "brush", presetId: payload.presetId, assetRef: payload.assetRef })
            }
            return true
        }
        const getBounds = () => magerie.findElementByTestId(bid)?.getScreenRect() ?? null
        registerDropZone(bid, handler, getBounds)
        return () => unregisterDropZone(bid)
    }, [registerDropZone, unregisterDropZone, bid])

    // Highlight the slot under the cursor during a reveal. Subscribe to drag
    // moves (fires on pointer moves, not per frame) and setState only when the
    // hovered slot changes, so the bar re-renders only on slot-crossing.
    const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
    const subscribeDragMove = drag?.subscribeDragMove
    useEffect(() => {
        if (!revealing || !subscribeDragMove) {
            setHoveredIndex(null)
            return
        }
        const unsub = subscribeDragMove((x, y) => {
            const i = slotIndexAtPoint(bid, x, y)
            setHoveredIndex(prev => (prev === i ? prev : i))
        })
        return () => {
            unsub()
            setHoveredIndex(null)
        }
    }, [revealing, subscribeDragMove])

    const up = useBarReveal({
        pointerFeed,
        subscribeDragMove,
        dragging: !!drag?.state.isDragging,
        revealing,
        menuOpen: menuAsked && menuIsOpen,
        peekToken: triggered?.token ?? null,
        pulseToken: assigned?.token ?? null,
        testID: bid,
        zone: revealZone,
        heldDown,
    })
    const onUpChangeRef = useRef(onUpChange)
    onUpChangeRef.current = onUpChange
    useEffect(() => { onUpChangeRef.current?.(up) }, [up])
    // Settled down (the fall over), the pill draws nothing at all: no glass,
    // no backdrop pass, no shadow below the window, every frame the board
    // paints. It is still laid out, so the zones measure it. Bound or not,
    // the bar is always mounted now, so a hidden one must cost nothing.
    const [settledDown, setSettledDown] = useState(!up)
    useEffect(() => {
        if (up) { setSettledDown(false); return }
        const t = setTimeout(() => setSettledDown(true), REVEAL.fallMs + 40)
        return () => clearTimeout(t)
    }, [up])
    const drawn = up || !settledDown

    // A refusal ("Flip Horizontal needs a selected Image node.") stays up for
    // the peek; the next press that does something takes it down.
    const sp = useSpacing()
    const [notice, setNotice] = useState<string | null>(null)
    const refusalToken = triggered?.refusal ? triggered.token : null
    const refusalText = triggered?.refusal ?? null
    useEffect(() => {
        if (refusalToken === null || refusalText === null) {
            setNotice(null)
            return
        }
        setNotice(refusalText)
        const timer = setTimeout(() => setNotice(null), REVEAL.peekMs)
        return () => clearTimeout(timer)
    }, [refusalToken, refusalText])

    // Bound or not, one rule: down by default, up while
    // the pointer rests at the bottom, ten empty cells when nothing is bound.
    // The 17 Oct "nothing bound, no bar" rule kept an always-up bar from
    // covering the board's bottom edge; a bar that is down takes no clicks.

    // All ten cells, filled or empty, so a slot never moves and an empty one
    // shows where a bind can go.
    const items: Array<{ index: number; slot: ActionBarSlot | null }> = []
    for (let i = 0; i < ACTION_BAR_SLOT_COUNT; i++) items.push({ index: i, slot: data.slots[i] ?? null })

    return (
        <BarId.Provider value={bid}>
        <View
            testID={`${bid}-container`}
            style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: bottomInset,
                alignItems: "center",
                pointerEvents: "box-none",
            }}
        >
            {/* A refusal peeks the bar, so the notice sits above it. */}
            {notice && <NoticeBubble testID={`${bid}-notice`} text={notice} style={{ bottom: PILL_H + sp.sm }} />}
            <GlassPill
                testID={bid}
                material="top"
                {...(drawn ? {} : { blur: 0, boxShadow: "" })}
                style={{
                    opacity: drawn ? 1 : 0,
                    // The top pills' material, docked: flush at the bottom.
                    borderBottomLeftRadius: 0,
                    borderBottomRightRadius: 0,
                    flexDirection: "row",
                    paddingHorizontal: BAR_PAD_X,
                    paddingTop: BAR_PAD_TOP,
                    paddingBottom: BAR_PAD_BOTTOM,
                    alignItems: "center",
                    // Down, the pill slides below the window's edge; the
                    // container keeps its place, so the zones hold still.
                    transform: [{ translateY: up ? 0 : HIDDEN_DROP }],
                    transition: up ? `transform ${REVEAL.riseMs}ms ease-out` : `transform ${REVEAL.fallMs}ms ease-in`,
                }}
            >
                {items.map(({ index, slot }) => (
                    slot ? (
                        <SlotChip
                            key={index}
                            index={index}
                            slot={slot}
                            view={nodeGroupViews?.[index]}
                            onRecall={onRecallSlot}
                            pressedBg={overlay.titlebarButtonPressed}
                            accent={colors.accent}
                            accentText={overlay.actionBarAccentText}
                            highlighted={hoveredIndex === index}
                            tileBg={overlay.actionBarTile}
                            hoverBg={overlay.titlebarButtonHover}
                            highlightBg={overlay.pickerFocusBackground}
                            textColor={overlay.titlebarText}
                            keyColor={overlay.titlebarText}
                            labelFontSize={typography.fontSizeXs}
                            resolveBrushThumbnail={resolveBrushThumbnail}
                            brushThumbnailVersion={brushThumbnailVersion}
                            activeBrush={isActiveBrushSlot(slot, activeBrushPresetId)}
                            unavailable={slot.kind === "command" && slotCommands ? slotCommands.unavailable(slot.command) !== null : false}
                            activeBg={overlay.omniItemHighlight}
                            triggerToken={triggered && triggered.index === index ? triggered.token : null}
                            assignToken={assigned && assigned.index === index ? assigned.token : null}
                            onRequestClear={handleRequestClear}
                            portraitFill={overlay.actionBarPortraitFill}
                            dimOpacity={effects.opacityDisabled}
                        />
                    ) : (
                        <EmptySlotChip
                            key={index}
                            index={index}
                            highlightBg={overlay.pickerFocusBackground}
                            accent={colors.accent}
                            highlighted={hoveredIndex === index}
                            wellBg={overlay.actionBarWell}
                            wellBorder={overlay.actionBarWellBorder}
                            keyColor={overlay.titlebarText}
                            labelFontSize={typography.fontSizeXs}
                        />
                    )
                ))}
            </GlassPill>
        </View>
        </BarId.Provider>
    )
}

interface SlotChipProps {
    index: number
    slot: ActionBarSlot
    /** Live view for a node-group slot (count, silhouette, labels). */
    view?: NodeGroupSlotView | null
    onRecall: (index: number) => void
    /** The pressed tile's fill: the top pills' pressed button. */
    pressedBg: string
    accent: string
    /** The accent as text: a parameter, a count, a tool's name. */
    accentText: string
    /** Highlighted as the drop target under the cursor during a drag. */
    highlighted: boolean
    /** A filled tile at rest. */
    tileBg: string
    hoverBg: string
    /** The drop target's fill: stronger than hover. */
    highlightBg: string
    /** Icons and outlines. */
    textColor: string
    /** The key in the corner. */
    keyColor: string
    labelFontSize: number
    resolveBrushThumbnail?: (presetId: string, assetRef?: AssetRef, snapshot?: BrushSlotSnapshot) => string | undefined
    brushThumbnailVersion?: number
    /** A command its host cannot run now: dimmed, as a group with no members. */
    unavailable: boolean
    /** This brush slot holds the active brush tool's current preset — show the
     *  subtle "active" background tint. */
    activeBrush?: boolean
    /** Subtle accent tint painted behind an active brush chip. */
    activeBg: string
    /** Bumps each time this slot is recalled (click or number key) — fires the
     *  bright trigger flash. null when this slot is not the one triggered. */
    triggerToken: number | null
    /** Bumps each time this slot is assigned - fires the accent pulse. null
     *  when this slot is not the one assigned. */
    assignToken: number | null
    /** Right-click (button 2) on the chip — opens the "Clear" menu. */
    onRequestClear?: (index: number, e: any) => void
    /** Fill of a group's silhouette. */
    portraitFill: string
    /** Opacity of a group whose members are all gone. */
    dimOpacity: number
}

/** The slot's Recall key as the user has it: a remap shows, a disabled one
 *  shows none. The default digit where no registry holds the command (a
 *  harness without the app's catalog). */
function useSlotKeyLabel(index: number): string {
    const resolve = useShortcutResolver()
    const registry = useCommandsOptional()?.registry
    const type = `actionBar.recall.${index}`
    if (!resolve || !registry?.has(type)) return slotKeyLabel(index)
    const chord = resolve(type)
    return chord ? formatShortcutForDisplay(chord) : ""
}

/** A brush slot's name: its carried snapshot's, else the library brush it
 *  names (so a rename shows), else "Brush". */
function brushName(slot: Extract<ActionBarSlot, { kind: "brush" }>): string {
    if (slot.snapshot?.label) return slot.snapshot.label
    const source = slot.assetRef && slot.assetRef.kind !== "embedded" ? resolveInstanceSource(refToString(slot.assetRef)) : null
    return source?.label || "Brush"
}

/** The key in a cell's top left corner: a plain digit, as a game's action
 *  bar has it (the tile is the key's shape, so no Keycap pill), quiet when
 *  the cell is empty. */
function CornerKey({ index, label, color, fontSize, opacity = 1 }: { index: number; label: string; color: string; fontSize: number; opacity?: number }) {
    const bid = useContext(BarId)
    return (
        <Text testID={`${bid}-slot-${index}-key`} numberOfLines={1}
              style={{ position: "absolute", top: CORNER_Y, left: CORNER_X, fontSize, fontWeight: 600, color, opacity }}>
            {label}
        </Text>
    )
}

function SlotChip({
    index, slot, view, onRecall, pressedBg, accent, accentText, highlighted, tileBg, hoverBg, highlightBg, textColor, keyColor, labelFontSize,
    resolveBrushThumbnail, brushThumbnailVersion, activeBrush, activeBg, triggerToken, assignToken, onRequestClear,
    portraitFill, dimOpacity, unavailable,
}: SlotChipProps) {
    const bid = useContext(BarId)
    const keyLabel = useSlotKeyLabel(index)
    const flashOpacity = useSlotFlash(triggerToken)
    const pulseRadius = useSlotPulse(assignToken)
    // A node group whose members were all deleted: dimmed, still there (undo
    // can bring them back), and its recall does nothing (AB-4).
    // A command whose extension is gone or broken dims the same way.
    const dead = (slot.kind === "nodeGroup" && !!view && view.liveCount === 0) || unavailable
    const count = slot.kind === "nodeGroup" ? (view ? view.liveCount : storedCount(slot)) : 0
    // The portrait (AB-5): where a group's members sit on the board, or the
    // lasso's outline. Keyed on the geometry, not recomputed per render.
    const rects = slot.kind === "nodeGroup" ? view?.rects : undefined
    const portraitD = useMemo(() => {
        if (slot.kind === "lasso") return lassoOutlinePath(slot.selection, PORTRAIT_SIZE)
        return rects ? silhouettePath(rects, SILHOUETTE_W, 1, SILHOUETTE_H, SILHOUETTE_GAP, SILHOUETTE_MIN) : ""
    }, [slot, rects])
    const tip = slotTooltip(slot, view)
    // A command's main parameter ("0.2 m", "90°") along the bottom; the
    // name and the rest are the tooltip's.
    const detail = slot.kind === "command" ? slot.command.detail : undefined
    // A colour parameter (Fill's "#E8743B") is drawn as the colour: its hex
    // does not fit the cell, and the tooltip has it.
    const detailColor = detail !== undefined && HEX_COLOR.test(detail) ? detail : null

    // Left-click recalls (onPress); right-click opens the Clear menu. onPress
    // does not fire for button 2, so the two gestures don't collide.
    const handlePointerDown = useCallback((e: any) => {
        if (e.button === 2) onRequestClear?.(index, e)
    }, [index, onRequestClear])

    const fill = { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0, borderRadius: TILE_RADIUS, pointerEvents: "none" as const }

    return (
        <Tooltip testID={`${bid}-slot-${index}-tip`} title={tip.title} description={tip.description} details={tip.details} command={`actionBar.recall.${index}`}>
        <Pressable
            testID={`${bid}-slot-${index}`}
            onPress={() => onRecall(index)}
            onPointerDown={handlePointerDown}
            style={{ width: CELL, height: CELL, padding: TILE_INSET }}
        >
            {({ pressed, hovered }: { pressed: boolean; hovered: boolean }) => (
            <View
                testID={`${bid}-slot-${index}-chip`}
                style={{
                    flex: 1,
                    // A group whose members are all gone dims, whole.
                    borderRadius: TILE_RADIUS,
                    backgroundColor: pressed ? pressedBg : highlighted ? highlightBg : hovered ? hoverBg : tileBg,
                    glow: pulseRadius > 0 ? { radius: pulseRadius, color: accent } : undefined,
                    opacity: dead ? dimOpacity : 1,
                    alignItems: "center",
                    justifyContent: "center",
                    pointerEvents: "none",
                }}
            >
                {/* The slot holding the active brush tool's current brush: a
                    subtle accent wash (the brush picker's active token). */}
                {activeBrush && <View testID={`${bid}-slot-${index}-active`} style={{ ...fill, backgroundColor: activeBg }} />}

                {/* The middle: what the slot holds, above the parameter line
                    when there is one. */}
                <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: detail !== undefined ? DETAIL_ROOM : 0, alignItems: "center", justifyContent: "center" }}>
                    {slot.kind === "command" && <Icon testID={`${bid}-slot-${index}-icon`} name={commandIcon(slot.command.name)} size={ICON_SIZE} color={textColor} />}
                    {slot.kind === "tool" && <Icon testID={`${bid}-slot-${index}-icon`} name={toolIcon(slot.tool)} size={ICON_SIZE} color={slot.color ? colorToHex(slot.color) : accent} />}
                    {slot.kind === "color" && (
                        <View testID={`${bid}-slot-${index}-swatch`} style={{ width: SWATCH_SIZE, height: SWATCH_SIZE, borderRadius: SWATCH_SIZE / 2, backgroundColor: colorToHex(slot.color) }} />
                    )}
                    {slot.kind === "nodeGroup" && (portraitD !== "" ? (
                        <Path testID={`${bid}-slot-${index}-silhouette`} d={portraitD} style={{ width: SILHOUETTE_W, height: SILHOUETTE_H, fill: portraitFill }} />
                    ) : <Icon name="ui-workflow" size={ICON_SIZE} color={textColor} />)}
                    {slot.kind === "lasso" && (portraitD !== "" ? (
                        <Path testID={`${bid}-slot-${index}-outline`} d={portraitD} style={{ width: PORTRAIT_SIZE, height: PORTRAIT_SIZE, fill: "none", stroke: textColor, strokeWidth: 1.5, strokeJoin: "round" }} />
                    ) : <Icon name="ui-lasso" size={ICON_SIZE} color={textColor} />)}
                    {slot.kind === "brush" && (
                        <BrushChipThumbnail
                            index={index}
                            presetId={slot.presetId}
                            assetRef={slot.assetRef}
                            snapshot={slot.snapshot}
                            resolve={resolveBrushThumbnail}
                            version={brushThumbnailVersion}
                            fallbackColor={textColor}
                        />
                    )}
                </View>

                {/* The key, top left. A Recall with no key (its override
                    disabled) shows none. */}
                {keyLabel !== "" && <CornerKey index={index} label={keyLabel} color={keyColor} fontSize={labelFontSize} />}

                {/* A group's live count, top right in the accent. */}
                {slot.kind === "nodeGroup" && (
                    <View testID={`${bid}-slot-${index}-badge`} style={{ position: "absolute", top: CORNER_Y, right: CORNER_X, pointerEvents: "none" }}>
                        <Text testID={`${bid}-slot-${index}-count`} numberOfLines={1}
                              style={{ fontSize: labelFontSize, fontWeight: 600, color: accentText }}>
                            {String(count)}
                        </Text>
                    </View>
                )}

                {/* A command's parameter along the bottom in the accent: the
                    slot says what it will do. A long one ends in an ellipsis
                    (the tooltip has it whole). */}
                {detailColor !== null && (
                    <View testID={`${bid}-slot-${index}-detail-colour`}
                          style={{ position: "absolute", bottom: CORNER_Y + 1, left: DETAIL_COLOUR_X, right: DETAIL_COLOUR_X, height: DETAIL_COLOUR_H, borderRadius: DETAIL_COLOUR_H / 2, backgroundColor: detailColor }} />
                )}
                {detail !== undefined && detailColor === null && (
                    <Text testID={`${bid}-slot-${index}-detail`} numberOfLines={1}
                          style={{ position: "absolute", bottom: CORNER_Y, left: 2, right: 2, textAlign: "center", textOverflow: "ellipsis", fontSize: labelFontSize, fontWeight: 600, color: accentText }}>
                        {detail}
                    </Text>
                )}

                {/* Trigger flash: a bright white wash over the tile when the
                    slot is recalled, fading out. Invisible at rest. */}
                <View
                    testID={`${bid}-slot-${index}-flash`}
                    style={{
                        ...fill,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- one-shot recall flash is deliberately pure white, theme-independent
                        backgroundColor: "#ffffff",
                        opacity: flashOpacity,
                    }}
                />
            </View>
            )}
        </Pressable>
        </Tooltip>
    )
}

/**
 * One-shot bright flash for a slot, fired each time `triggerToken` changes to a
 * new value (a new recall). Returns the white-overlay opacity: peaks instantly,
 * then fades to 0 over ~22 frames. Driven by requestAnimationFrame (instant
 * start, unlike useAnimatedStyle which polls in).
 *
 * A fired flash runs to completion even when ANOTHER slot is triggered
 * mid-fade. The rAF loop is tracked in a ref and cancelled only on a re-trigger
 * of THIS slot (restart) or on unmount — never on the dependency flipping to
 * null. Cancelling on the null transition (the naive effect-cleanup) is exactly
 * what froze an interrupted flash mid-fade.
 */
function useSlotFlash(triggerToken: number | null): number {
    const [opacity, setOpacity] = useState(0)
    const rafRef = useRef(0)
    useEffect(() => {
        if (triggerToken == null) return
        cancelAnimationFrame(rafRef.current) // restart cleanly if re-triggered mid-flash
        const PEAK = 0.6
        const FRAMES = 22
        let frame = 0
        const tick = () => {
            frame++
            const t = frame / FRAMES
            if (t >= 1) {
                setOpacity(0)
                return
            }
            setOpacity(PEAK * (1 - t))
            rafRef.current = requestAnimationFrame(tick)
        }
        setOpacity(PEAK)
        rafRef.current = requestAnimationFrame(tick)
        // No cleanup here on purpose — see the doc comment.
    }, [triggerToken])
    // Stop the loop only when the chip itself goes away.
    useEffect(() => () => cancelAnimationFrame(rafRef.current), [])
    return opacity
}

/**
 * One-shot accent pulse when a slot is ASSIGNED (AB-7): a glow that starts
 * wide and shrinks to nothing, so storing reads differently from recalling
 * (the white flash). Same lifecycle as useSlotFlash: runs to completion, a
 * re-assign restarts it, only unmount cancels it. Returns the glow radius.
 */
function useSlotPulse(assignToken: number | null): number {
    const [radius, setRadius] = useState(0)
    const rafRef = useRef(0)
    useEffect(() => {
        if (assignToken == null) return
        cancelAnimationFrame(rafRef.current)
        const PEAK = 12
        const FRAMES = 24
        let frame = 0
        const tick = () => {
            frame++
            const t = frame / FRAMES
            if (t >= 1) {
                setRadius(0)
                return
            }
            setRadius(PEAK * (1 - t))
            rafRef.current = requestAnimationFrame(tick)
        }
        setRadius(PEAK)
        rafRef.current = requestAnimationFrame(tick)
    }, [assignToken])
    useEffect(() => () => cancelAnimationFrame(rafRef.current), [])
    return radius
}

interface BrushChipThumbnailProps {
    index: number
    presetId?: string
    /** assetRef for an Omni Library brush slot (resolved to a thumbnail by the
     *  App when there's no presetId, #259). */
    assetRef?: AssetRef
    /** A User Library brush slot's own copy (#273); drawn in place of the ref. */
    snapshot?: BrushSlotSnapshot
    /** Resolve a brush slot (presetId or assetRef) -> GPU thumbnail texture id
     *  (App-owned; absent in tests). */
    resolve?: (presetId: string, assetRef?: AssetRef, snapshot?: BrushSlotSnapshot) => string | undefined
    /** Re-resolve trigger when brush thumbnails regenerate. */
    version?: number
    fallbackColor: string
}

/** Brush-slot center content: the resolved stroke thumbnail (a white-on-black
 *  mask drawn with luminanceAsAlpha so the chip background shows through, or
 *  a picture for a non-Plain backdrop: brushThumbnailLook), or a
 *  generic brush icon when no thumbnail is available (no resolver, or an
 *  unresolved preset/assetRef). */
function BrushChipThumbnail({ index, presetId, assetRef, snapshot, resolve, version, fallbackColor }: BrushChipThumbnailProps) {
    const bid = useContext(BarId)
    // `resolve` is a stable App callback; `version` bumps when previews
    // regenerate. Keyed on the brush identity (presetId or assetRef) + version
    // so a node-brush chip refreshes after a stroke and a slot overwrite
    // re-resolves. assetRef is keyed by its string form (stable across renders);
    // a snapshot is stored once per slot edit, so its identity is stable too.
    const textureId = useMemo(
        () => ((presetId || assetRef) && resolve ? resolve(presetId ?? "", assetRef, snapshot) : undefined),
        [presetId, assetRef && refToString(assetRef), snapshot, resolve, version],
    )
    if (textureId) {
        return (
            <Image
                testID={`${bid}-slot-${index}-brush-thumb`}
                textureId={textureId}
                style={{
                    width: THUMB_SIZE,
                    height: THUMB_SIZE,
                    borderRadius: 4,
                    ...brushThumbnailLook(textureId),
                }}
            />
        )
    }
    return <Icon testID={`${bid}-slot-${index}-brush-fallback`} name="ui-brush" size={ICON_SIZE} color={fallbackColor} />
}

interface EmptySlotChipProps {
    index: number
    highlightBg: string
    accent: string
    /** Highlighted as the drop target under the cursor during a drag. */
    highlighted: boolean
    /** The well's fill and hairline: a slot, even with nothing in it. */
    wellBg: string
    wellBorder: string
    keyColor: string
    labelFontSize: number
}

/** An empty slot: a faint well with its key in the corner, keeping the
 *  slot's place and showing where a bind can go; a drop target while a
 *  colour / brush drag is on. A disabled press (nothing to recall), so its
 *  faint digit is an inactive control's; a drop assigns it. */
function EmptySlotChip({ index, highlightBg, accent, highlighted, wellBg, wellBorder, keyColor, labelFontSize }: EmptySlotChipProps) {
    const bid = useContext(BarId)
    const keyLabel = useSlotKeyLabel(index)
    return (
        <Pressable testID={`${bid}-slot-${index}`} disabled style={{ width: CELL, height: CELL, padding: TILE_INSET }}>
            <View
                testID={`${bid}-slot-${index}-chip`}
                style={{
                    flex: 1,
                    borderRadius: TILE_RADIUS,
                    borderWidth: 1,
                    borderColor: highlighted ? accent : wellBorder,
                    backgroundColor: highlighted ? highlightBg : wellBg,
                }}
            >
                {keyLabel !== "" && <CornerKey index={index} label={keyLabel} color={keyColor} fontSize={labelFontSize} opacity={highlighted ? 1 : EMPTY_KEY_OPACITY} />}
            </View>
        </Pressable>
    )
}
