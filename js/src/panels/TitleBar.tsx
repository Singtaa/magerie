// TitleBar - Floating frosted-glass titlebar with document name and dropdown menu
//
// Positioned absolutely over the graph canvas. Traffic light spacer on left,
// document name centered, "..." menu button on right.

import React, { useState, useCallback, useRef, useMemo, useEffect } from "react"
import { useEditorCenterShift, CENTER_PILL_PADDING } from "./editorCenter"
import { View, Text, Pressable, Icon, Slider, AppLayer } from "../components"
import { Tooltip } from "../tooltip"
import { useOverlay, useTheme } from "../theme"
import type { RecentDocument } from "../settings"
import { directoryFromPath } from "../settings"
import { isWindowsPlatform } from "../utils"
import { toolsPillSide, flyoutLeftUnder, titlebarRect } from "./pillSide"
import { TITLEBAR_HEIGHT, TITLEBAR_PILL_HEIGHT, TITLEBAR_PILLS_BOTTOM } from "./titlebarSize"
import { usePlaybackTime } from "../pipeline"
import type { PlaybackStore } from "../pipeline"
import type { ActiveTool } from "../document"
import { TOOL_DEFS, TOOL_SLOTS, GROUP_OF_TOOL } from "./toolSlots"
import { ToolGroupButton, ToolGroupFlyout, EditorToolFlyout } from "./ToolGroup"
import { useTitleBarColorControl } from "./TitleBarColorControl"
import { TitleBarDocumentStatus } from "./TitleBarDocumentStatus"
import { TitleBarAgentSign } from "./TitleBarAgentSign"
import type { TitleBarAction, TitleBarEditorContent } from "./types"
import { CMD, useRunCommand } from "../commands"
import { buildMenuItems, boardFileStatus, getMenuItemOffsetTop, EMPTY_RECENTS, MENU_ITEM_HEIGHT, MENU_SUBITEM_FULL_HEIGHT } from "./titleBarMenu"
import type { MenuItemData, SubMenuItem } from "./titleBarMenu"

export interface TitleBarProps {
    documentName?: string
    isDirty?: boolean
    /** Beside the name: where a document on a share stands ("Saving to Mac..."). */
    documentStatus?: string
    /** The board's .mage, null while untitled: the name's tooltip says
     *  where it is saved, and the menu's Show in Finder shows it. */
    filePath?: string | null
    onAction: (action: TitleBarAction) => void
    /** Active workspace tool (Pointer, Brush, Smudge, ...). Controls the right tool pill. */
    activeTool?: ActiveTool
    /**
     * Tools that should render disabled (dimmed icon, ignores press, no
     * tooltip shortcut hint). Empty / omitted = all enabled. The brush /
     * eraser / smudge tools land here when the document and any external
     * libraries together surface zero brushes — there's nothing to paint
     * with, so the tool can't activate.
     */
    disabledTools?: ReadonlySet<ActiveTool>
    /** Global paint/draw color (#356) — shown as the always-visible swatch in
     *  the tools pill. Hex string. Defaults to a neutral near-white. */
    currentColor?: string
    /** Live, during the HSV-wheel drag. Omitted: onColorChangeEnd. */
    onColorChange?: (hex: string) => void
    /** Commit a new global color (picker release, recent swatch, hex submit). */
    onColorChangeEnd?: (hex: string) => void
    /** Ref into NodeGraph's Color Drop coordinator — the swatch drags from here
     *  to flood-fill an image node (and doubles as the Action Bar color-slot
     *  drag source). Optional; when omitted the swatch is click-only. */
    colorDropApiRef?: React.MutableRefObject<import("../node-graph").ColorDropApi | null>
    /** Ref to expose the color-picker toggle to the command system. */
    toggleColorPickerRef?: React.MutableRefObject<(() => void) | null>
    /** Whether playback is currently active (drives Play/Pause icon + expanded pill). */
    isPlaying?: boolean
    /** Playback store — used to subscribe to current time for the inline time text. */
    playbackStore?: PlaybackStore
    gridSnapEnabled?: boolean
    /** Base grid size in world units (used by the grid settings popover). */
    gridSize?: number
    /** How many base grid lines per major (thicker) line. */
    gridMajorEvery?: number
    /** Simple centered title text (overrides documentName display) */
    title?: string
    /** Show the meta + tools pills. Default true. */
    showLeftButtons?: boolean
    /** Show the kebab menu. Default true. */
    showMenu?: boolean
    /** Show right-side close button. Default false. */
    showCloseButton?: boolean
    /** Callback for close button press. */
    onClose?: () => void
    /** Whether the window is in macOS fullscreen mode (hides traffic light spacer) */
    isFullScreen?: boolean
    /** Breadcrumb navigation path (for subgraph navigation) */
    breadcrumbs?: Array<{ label: string; onClick: () => void }>
    /** Popover element rendered below the breadcrumbs (for subgraph settings) */
    subgraphPopover?: React.ReactNode
    /** Popover element rendered below the titlebar when clicking the Main Board name */
    mainBoardPopover?: React.ReactNode
    /** Called to dismiss any open popover (backdrop click, ESC, etc.) */
    onClosePopover?: () => void
    /** If set, clicking the document name at root opens this handler (e.g. the rename popover) */
    onDocumentNamePress?: () => void
    /** Recently opened documents — populates the "Open Recent" submenu. */
    recentDocuments?: readonly RecentDocument[]
    /** An editor over the board (the 3D editor) puts its own content in the
     *  three pills: after the menu button, in the centre, and in the tools
     *  pill. The chrome stays; only what is in it changes. */
    editorContent?: TitleBarEditorContent
}

// Tool-slot model (standalone tools + groups) lives in toolSlots.ts. Pen/Laser
// color + size controls live in PenLaserToolbar (left rail), shown by App while
// pen/laser is active. Transform is a sub-state of the Lasso tool (Cmd+T when a
// selection exists), not a top-level tool — it lives in the LassoToolbar.

// Traffic light buttons occupy roughly 70px on macOS
const TRAFFIC_LIGHT_WIDTH = 70
const BUTTON_WIDTH = 34
const BUTTON_GAP = 6

// Initial fallback width for the playback pill's expanded section before the
// off-screen measure mirror reports its natural width on first layout.
// Derived: BUTTON_WIDTH (34, stop) + marginH 6 + ~"00:00.00" at fontSize 11
// monospace on CoreText (~52) + marginH 6 ≈ 98. Used for one frame until the
// onLayout-driven measurement replaces it — necessary because the visible
// wrapper is `width: 0` until expanded, so it can't measure itself, and
// monospace character widths drift between CoreText and DirectWrite (the
// engine has no measureText API in JS for arbitrary fonts — see
// js/src/canvas2d/context.ts:1025 referencing the deferred #120).
const PLAYBACK_EXPAND_FALLBACK_WIDTH = 98
// Duration of the pill elongation animation. Exported so tests don't
// hardcode their `advanceTime` margin and silently drift if this is tuned.
export const PLAYBACK_EXPAND_DURATION_MS = 250

// eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind titlebar icons over the translucent titlebar
const ICON_SHADOW = { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" } as const

// Layout constants (not theme-dependent)
const LAYOUT = {
    trafficLightSpacer: { width: TRAFFIC_LIGHT_WIDTH + BUTTON_GAP + 8 } as const,
    dropdownBackdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const,
    menuItem: { paddingHorizontal: 20, paddingVertical: 10 } as const,
    buttonBase: { width: BUTTON_WIDTH, height: TITLEBAR_HEIGHT, justifyContent: "center", alignItems: "center" } as const,
    centerOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", pointerEvents: "none" } as const,
    // An editor's centre pill wrapped to its own row under the bar (#1265).
    centerRowUnder: { position: "absolute", top: TITLEBAR_PILLS_BOTTOM + 8, left: 0, right: 0, height: TITLEBAR_PILL_HEIGHT, alignItems: "center", justifyContent: "center", pointerEvents: "none" } as const,
}

// Format playback time as MM:SS.ss (mirrors the format used by the standalone
// playback toolbar so tests and muscle memory stay consistent).
function formatPlaybackTime(t: number): string {
    const minutes = Math.floor(t / 60)
    const seconds = t % 60
    return `${minutes.toString().padStart(2, "0")}:${seconds.toFixed(2).padStart(5, "0")}`
}

// Windows caption buttons: min, max, close, 38x28; close red on hover.
// `magerie.window.*` posts SC_MINIMIZE / SC_MAXIMIZE-or-SC_RESTORE /
// SC_CLOSE to the HWND (ElementBindings.cpp).
type CaptionButtonProps = {
    testID: string
    onPress: () => void
    glyph: string
    textColor: string
    hoverBg: string
    hoverFg?: string
}

// Module scope: declared inside a render it was a new type each render, so
// React remounted the buttons on every titlebar render (0x0 rects, a lost
// minimize on Windows).
function CaptionButton({ testID, onPress, glyph, textColor, hoverBg, hoverFg }: CaptionButtonProps) {
    return (
        <Pressable
            testID={testID}
            onPress={onPress}
            style={({ hovered, pressed }) => ({
                width: 38,
                height: 28,
                paddingTop: 4,
                justifyContent: "center" as const,
                alignItems: "center" as const,
                backgroundColor: pressed || hovered ? hoverBg : "transparent",
            })}
        >
            {({ hovered }) => (
                <Text style={{
                    fontSize: 12,
                    color: hovered && hoverFg ? hoverFg : textColor,
                    // Segoe Fluent Icons / system fallback for the glyph shapes;
                    // Cascadia keeps them straight-stroke on Windows.
                    fontFamily: "Segoe Fluent Icons, Segoe MDL2 Assets, Cascadia Mono, monospace",
                }}>{glyph}</Text>
            )}
        </Pressable>
    )
}

function WindowsCaptionButtons({ overlay }: { overlay: ReturnType<typeof useOverlay> }) {
    // Glyphs: Win11 PUA codepoints (Segoe Fluent Icons), ASCII-shape fallback.
    // alignSelf flex-start: buttons hug the top edge (Win11); close flush
    // top-right, no gap on two edges.
    return (
        <View style={{ flexDirection: "row", alignItems: "center", height: 28, marginLeft: 8, alignSelf: "flex-start" }}>
            <CaptionButton
                testID="titlebar-win-min"
                onPress={() => magerie.window.minimize()}
                textColor={overlay.titlebarText}
                glyph={""}  // — minimize
                hoverBg={overlay.titlebarButtonHover}
            />
            <CaptionButton
                testID="titlebar-win-max"
                onPress={() => magerie.window.maximize()}
                textColor={overlay.titlebarText}
                glyph={""}  // □ maximize / restore
                hoverBg={overlay.titlebarButtonHover}
            />
            <CaptionButton
                testID="titlebar-win-close"
                onPress={() => magerie.window.close()}
                textColor={overlay.titlebarText}
                glyph={""}  // ✕ close
                hoverBg="#C42B1C"  // Windows standard close-button red
                hoverFg="#FFFFFF"
            />
        </View>
    )
}

/** Over the board's name: the folder its file is saved in (~ for home), or
 *  that it is not saved yet. */
function BoardFileTooltip({ filePath, children }: { filePath: string | null; children: React.ReactNode }) {
    return filePath
        ? <Tooltip testID="titlebar-document-name-tooltip" title="Saved in" description={directoryFromPath(filePath)}>{children}</Tooltip>
        : <Tooltip testID="titlebar-document-name-tooltip" id="titlebar.document.unsaved">{children}</Tooltip>
}

export function TitleBar({
    documentName,
    isDirty = false,
    documentStatus,
    filePath = null,
    onAction,
    activeTool = "pointer",
    disabledTools,
    currentColor = "#7c3aed",
    onColorChange,
    onColorChangeEnd,
    colorDropApiRef,
    toggleColorPickerRef,
    isPlaying = false,
    playbackStore,
    gridSnapEnabled = false,
    gridSize = 20,
    gridMajorEvery = 5,
    title,
    showLeftButtons = true,
    showMenu = true,
    showCloseButton = false,
    onClose,
    isFullScreen = false,
    breadcrumbs,
    subgraphPopover,
    mainBoardPopover,
    onClosePopover,
    onDocumentNamePress,
    recentDocuments,
    editorContent,
}: TitleBarProps) {
    const isWindows = isWindowsPlatform()
    const toolsOnLeft = toolsPillSide() === "left"
    const [menuOpen, setMenuOpen] = useState(false)
    const { shift: centerShift, width: barWidth, compact: centerCompact, room: centerRoom, wrapped: centerWrapped, note: noteEdge } = useEditorCenterShift(editorContent?.centerFloor)
    const [highlightedIndex, setHighlightedIndex] = useState(-1)
    /** Index into menuItems of the parent row whose submenu is currently open, or null. */
    const [submenuOpenIndex, setSubmenuOpenIndex] = useState<number | null>(null)

    const recents = recentDocuments ?? EMPTY_RECENTS
    const runCommand = useRunCommand()
    // The file's status is read as the menu opens: a file moved since says so.
    const menuItems = useMemo(
        () => buildMenuItems(recents, menuOpen ? boardFileStatus(filePath) : "unsaved"),
        [recents, filePath, menuOpen],
    )
    const overlay = useOverlay()
    const theme = useTheme()

    const styles = useMemo(() => ({
        titlebar: {
            position: "absolute" as const,
            top: 0,
            left: 0,
            right: 0,
            height: TITLEBAR_HEIGHT,
            flexDirection: "row" as const,
            alignItems: "center" as const,
        },
        pill: {
            flexDirection: "row" as const,
            alignItems: "center" as const,
            height: TITLEBAR_PILL_HEIGHT,
            paddingHorizontal: 8,
            backgroundColor: overlay.titlebarBackground,
            backdropBlur: overlay.titlebarGlassBlur,
            borderRadius: overlay.titlebarGlassRadius,
            borderWidth: 1,
            borderColor: overlay.titlebarGlassBorder,
            boxShadow: overlay.titlebarGlassShadow,
            overflow: "hidden" as const,
        },
        centerPill: {
            ...({
                flexDirection: "row" as const,
                alignItems: "center" as const,
                height: TITLEBAR_PILL_HEIGHT,
                backgroundColor: overlay.titlebarBackground,
                backdropBlur: overlay.titlebarGlassBlur,
                borderRadius: overlay.titlebarGlassRadius,
                borderWidth: 1,
                borderColor: overlay.titlebarGlassBorder,
                boxShadow: overlay.titlebarGlassShadow,
                overflow: "hidden" as const,
            }),
            paddingHorizontal: 14,
            paddingVertical: 2,
            pointerEvents: "auto" as const,
        },
        documentName: {
            fontSize: 15,
            color: overlay.titlebarText,
            fontWeight: 600 as const,
            // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the document-name text on the translucent titlebar
            textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" },
        },
        // Visual styling for the dropdown pill — bg, border, radius,
        // padding, shadow. Positioning is applied separately so the menu
        // pill (in normal flow inside an absolutely-positioned anchor) and
        // the cascading submenu (absolutely positioned next to the pill)
        // share the same look.
        dropdownPill: {
            minWidth: 240,
            backgroundColor: overlay.titlebarBackground,
            backdropBlur: overlay.titlebarGlassBlur,
            borderRadius: overlay.titlebarGlassRadius,
            borderWidth: 1,
            borderColor: overlay.titlebarGlassBorder,
            paddingVertical: 6,
            overflow: "hidden" as const,
            boxShadow: overlay.titlebarGlassShadow,
        },
        menuItemText: {
            fontSize: 16,
            color: overlay.titlebarText,
        },
        // The submenu's disabled rows dim the same way.
        menuItemTextDisabled: {
            opacity: 0.45,
        },
        // Why a row is off, at full strength so it reads.
        menuItemHint: {
            fontSize: 13,
            color: overlay.titlebarDropdownText,
            marginLeft: 24,
        },
        separator: {
            height: 1,
            backgroundColor: overlay.titlebarDropdownSeparator,
            marginVertical: 5,
            marginHorizontal: 10,
        },
    }), [overlay])

    const onActionRef = useRef(onAction)
    onActionRef.current = onAction

    // Set from the color-control hook below; lets these handlers dismiss the
    // color picker when another titlebar control is used (#356).
    const closeColorPickerRef = useRef<(() => void) | null>(null)

    const handleToggleMenu = useCallback(() => {
        setMenuOpen(prev => !prev)
        setHighlightedIndex(-1)
        setSubmenuOpenIndex(null)
        setGridPopoverOpen(false)
        setOpenGroup(null)
        closeColorPickerRef.current?.()
    }, [])

    const handleCloseMenu = useCallback(() => {
        setMenuOpen(false)
        setHighlightedIndex(-1)
        setSubmenuOpenIndex(null)
    }, [])

    const handleCloseGridPopover = useCallback(() => {
        setGridPopoverOpen(false)
    }, [])

    // Grid settings popover open state — clicking the snap-grid button
    // opens a popover with the snap toggle and grid size controls.
    const [gridPopoverOpen, setGridPopoverOpen] = useState(false)

    const activeToolRef = useRef(activeTool)
    activeToolRef.current = activeTool

    // Tool-group flyouts. `openGroup` is the id of the group whose flyout is
    // visible (or null). `groupFace` tracks each group's current member — the
    // tool shown on the slot and selected by a plain click. The face follows
    // whichever member was last activated (via click, flyout, or shortcut).
    const [openGroup, setOpenGroup] = useState<string | null>(null)
    const [groupFace, setGroupFace] = useState<Record<string, ActiveTool>>(() => {
        const init: Record<string, ActiveTool> = {}
        for (const slot of TOOL_SLOTS) if (slot.kind === "group") init[slot.group.groupId] = slot.group.members[0]
        return init
    })

    useEffect(() => {
        // Any external tool change (shortcut, command palette, parent) closes
        // any open flyout. The tap-toggle branches below bypass this by not
        // dispatching a tool change.
        setOpenGroup(null)
        // Keep the active group's face in sync with the live tool so a
        // keyboard switch (e.g. "E" for eraser) updates the slot's face.
        const gid = GROUP_OF_TOOL[activeTool]
        if (gid) setGroupFace(prev => prev[gid] === activeTool ? prev : { ...prev, [gid]: activeTool })
    }, [activeTool])

    const handleToolPress = useCallback((tool: ActiveTool) => {
        setMenuOpen(false)
        setGridPopoverOpen(false)
        setOpenGroup(null)
        closeColorPickerRef.current?.()
        onActionRef.current({ type: "setActiveTool", tool })
    }, [])

    // Click a group slot: if the group is already active, toggle its flyout;
    // otherwise select the face tool.
    const handleGroupPress = useCallback((groupId: string, face: ActiveTool) => {
        setMenuOpen(false)
        setGridPopoverOpen(false)
        closeColorPickerRef.current?.()
        if (GROUP_OF_TOOL[activeToolRef.current] === groupId) {
            setOpenGroup(prev => prev === groupId ? null : groupId)
            return
        }
        setOpenGroup(null)
        onActionRef.current({ type: "setActiveTool", tool: face })
    }, [])

    // Open the flyout directly (corner triangle or right-click), regardless of
    // whether the group is currently active.
    const handleGroupFlyoutOpen = useCallback((groupId: string) => {
        setMenuOpen(false)
        setGridPopoverOpen(false)
        closeColorPickerRef.current?.()
        setOpenGroup(prev => prev === groupId ? null : groupId)
    }, [])

    const handleGroupFlyoutSelect = useCallback((tool: ActiveTool) => {
        setOpenGroup(null)
        onActionRef.current({ type: "setActiveTool", tool })
    }, [])

    const handleCloseGroupFlyout = useCallback(() => setOpenGroup(null), [])

    const handlePlaybackPress = useCallback(() => {
        setMenuOpen(false)
        setGridPopoverOpen(false)
        closeColorPickerRef.current?.()
        onActionRef.current({ type: "togglePlayback" })
    }, [])

    const handleStopPress = useCallback(() => {
        setMenuOpen(false)
        setGridPopoverOpen(false)
        closeColorPickerRef.current?.()
        onActionRef.current({ type: "stopPlayback" })
    }, [])

    // Drag-to-scrub on the time readout (#467 K2 follow-up): a horizontal
    // drag sets the engine clock while paused, so parameter curves can be
    // aimed at a time without needing a Video Timeline. ~0.02 s per pixel,
    // Shift for 4x finer. Ignored during playback (the clock owns the time).
    const scrubRef = useRef<{ x0: number; t0: number } | null>(null)
    const isPlayingScrubRef = useRef(isPlaying)
    isPlayingScrubRef.current = isPlaying
    const scrubBaseTimeRef = useRef(0)
    const handleTimePointerDown = useCallback((e: { x: number; stopPropagation: () => void; currentTarget?: { setPointerCapture?: () => void } }) => {
        e.stopPropagation()
        if (isPlayingScrubRef.current) return
        scrubRef.current = { x0: e.x, t0: scrubBaseTimeRef.current }
        e.currentTarget?.setPointerCapture?.()
    }, [])
    const handleTimePointerMove = useCallback((e: { x: number; shiftKey: boolean; stopPropagation: () => void }) => {
        const s = scrubRef.current
        if (!s) return
        e.stopPropagation()
        const perPx = e.shiftKey ? 0.005 : 0.02
        const t = Math.max(0, s.t0 + (e.x - s.x0) * perPx)
        onActionRef.current({ type: "scrubTime", time: t })
    }, [])
    const handleTimePointerUp = useCallback((e: { stopPropagation: () => void }) => {
        if (!scrubRef.current) return
        e.stopPropagation()
        scrubRef.current = null
    }, [])

    // Playback expansion: any non-zero time OR active playback unfurls the pill.
    // `usePlaybackTime` only re-renders when not playing (during playback the
    // time text is driven by the native binding below, bypassing React).
    const currentTime = usePlaybackTime(playbackStore)
    const expanded = isPlaying || currentTime > 0
    // Scrub base: the paused clock position a time-readout drag starts from.
    scrubBaseTimeRef.current = currentTime

    // Natural width of the expand section, measured on first layout via the
    // off-screen mirror below. The animated wrapper is `width: 0` until
    // expanded, so it can't measure itself; we render a mirror at native
    // (auto) width off-screen and copy its onLayout report. This keeps the
    // pill tight to content on every platform — DirectWrite/CoreText
    // monospace drift is absorbed automatically instead of via a hardcoded
    // safety margin.
    const [expandWidth, setExpandWidth] = useState(PLAYBACK_EXPAND_FALLBACK_WIDTH)
    const handleMeasureExpand = useCallback((e: { width: number }) => {
        if (e.width > 0 && e.width !== expandWidth) {
            setExpandWidth(e.width)
        }
    }, [expandWidth])

    // Native binding for the time text — writes directly to the magerie-label
    // element during playback so per-tick updates don't churn React. Mirrors
    // the pattern from the old PlaybackToolbar.tsx (see commit `dd7f3891`-era).
    const timeTextRef = useRef<{ setText?: (t: string) => void } | null>(null)
    useEffect(() => {
        if (!playbackStore) return
        return playbackStore.registerNativeBinding("titlebarPlaybackTime", (snapshot) => {
            timeTextRef.current?.setText?.(formatPlaybackTime(snapshot.currentTime))
        })
    }, [playbackStore])

    const handleSnapToGridPress = useCallback(() => {
        setMenuOpen(false)
        setOpenGroup(null)
        closeColorPickerRef.current?.()
        setGridPopoverOpen(prev => !prev)
    }, [])

    const handleSnapToggle = useCallback((enabled: boolean) => {
        onActionRef.current({ type: "setSnapToGrid", enabled })
    }, [])

    const handleGridSizeChange = useCallback((size: number) => {
        onActionRef.current({ type: "setGridSize", size: Math.round(size) })
    }, [])

    const handleGridMajorEveryChange = useCallback((count: number) => {
        onActionRef.current({ type: "setGridMajorEvery", count: Math.round(count) })
    }, [])

    const handleMenuItemPress = useCallback((item: MenuItemData, parentIndex: number) => {
        if (item.disabled) return
        // Items with a submenu toggle the submenu instead of dispatching an
        // action — the parent row is just a label + chevron.
        if (item.submenu) {
            setSubmenuOpenIndex(prev => (prev === parentIndex ? null : parentIndex))
            return
        }
        setMenuOpen(false)
        setSubmenuOpenIndex(null)
        if (item.action?.type === "library") runCommand(CMD.GRAPH_OPEN_LIBRARY)
        else if (item.action?.type === "showInFolder") runCommand(CMD.SHOW_DOCUMENT_IN_FOLDER)
        else if (item.action) onActionRef.current(item.action)
    }, [runCommand])

    const handleSubmenuItemPress = useCallback((item: SubMenuItem) => {
        if (item.disabled) return
        setMenuOpen(false)
        setSubmenuOpenIndex(null)
        onActionRef.current(item.action)
    }, [])

    /** Pointer-enter on a parent row: open its submenu (or close any other). */
    const handleParentRowEnter = useCallback((parentIndex: number, hasSubmenu: boolean) => {
        if (hasSubmenu) {
            setSubmenuOpenIndex(parentIndex)
        } else {
            setSubmenuOpenIndex(null)
        }
    }, [])

    // Keyboard navigation for menu dropdown
    const handleKeyDown = useCallback((e: {
        key: string
        preventDefault: () => void
    }) => {
        if (!menuOpen) return

        // Track the menuItems index for each actionable row so Enter dispatches
        // through the same press path mouse uses (which also opens submenus).
        const actionable: { item: MenuItemData; menuIndex: number }[] = []
        menuItems.forEach((item, i) => {
            if (item === "separator") return
            if (typeof item === "object" && "type" in item && item.type === "heading") return
            actionable.push({ item: item as MenuItemData, menuIndex: i })
        })

        if (e.key === "ArrowDown") {
            e.preventDefault()
            setHighlightedIndex(prev => (prev < actionable.length - 1 ? prev + 1 : 0))
        } else if (e.key === "ArrowUp") {
            e.preventDefault()
            setHighlightedIndex(prev => (prev > 0 ? prev - 1 : actionable.length - 1))
        } else if (e.key === "Enter") {
            e.preventDefault()
            if (highlightedIndex >= 0 && highlightedIndex < actionable.length) {
                const { item, menuIndex } = actionable[highlightedIndex]
                handleMenuItemPress(item, menuIndex)
            }
        } else if (e.key === "Escape") {
            e.preventDefault()
            // First Escape closes the submenu only, second closes the parent.
            if (submenuOpenIndex !== null) setSubmenuOpenIndex(null)
            else handleCloseMenu()
        }
    }, [menuOpen, highlightedIndex, submenuOpenIndex, menuItems, handleMenuItemPress, handleCloseMenu])

    // Display name with dirty indicator, or simple title
    const displayText = title ?? (documentName ? (isDirty ? `\u2022 ${documentName}` : documentName) : "")
    const statusText = <>{!title && documentStatus ? <TitleBarDocumentStatus text={documentStatus} /> : null}<TitleBarAgentSign /></>
    // What sits beside the name inside its button (the agent sign, the
    // recording dot): hovering them is not hovering the name.
    const [besideHovered, setBesideHovered] = useState(false)

    // Track actionable item index for keyboard highlight mapping
    let actionItemIndex = 0

    // Active tool as pill-fill accent
    const toolBtnColor = (active: boolean, hovered: boolean, pressed: boolean) =>
        active ? theme.colors.accent
            : pressed ? "#ffffff"
            : hovered ? theme.colors.text
            : overlay.titlebarText

    // Shared cell style for buttons inside compact pills
    const cellStyle = { width: BUTTON_WIDTH, height: 38, justifyContent: "center" as const, alignItems: "center" as const }

    // Global color control (#356): the always-visible tools-pill swatch + its
    // picker popover. Logic lives in the extracted hook; we just drop the nodes.
    const colorControl = useTitleBarColorControl({
        currentColor,
        onColorChange,
        onColorChangeEnd,
        colorDropApiRef,
        toggleColorPickerRef,
        titlebarHeight: TITLEBAR_HEIGHT,
        cellStyle,
    })
    closeColorPickerRef.current = colorControl.close

    // Meta pill (kebab menu + Snap-to-Grid + Playback).
    // On Windows the meta pill lives on the *right* of the titlebar, so we
    // mirror its internal layout with `row-reverse` to keep the kebab at the
    // outside edge of the titlebar (matching Mac where the kebab sits at the
    // left edge, adjacent to the traffic lights). Source order is preserved
    // so testIDs and keyboard nav stay platform-agnostic.
    //
    // Playback sits at the title-center end of the pill so its inline
    // expansion (Stop + time) grows toward the title without pushing snap.
    const metaPill = showLeftButtons && (
        <View testID="titlebar-meta-pill" style={[
            styles.pill,
            isWindows && { flexDirection: "row-reverse" as const },
            { marginLeft: 0, marginRight: 0 },
        ]}>
            {showMenu && (
                <Pressable
                    testID="titlebar-menu-button"
                    style={cellStyle}
                    onPress={handleToggleMenu}
                >
                    {({ hovered, pressed }) => (
                        <Icon name="ui-ellipsis-vertical" size={18} shadow={ICON_SHADOW}
                              color={toolBtnColor(menuOpen, hovered, pressed)} />
                    )}
                </Pressable>
            )}
            {editorContent?.meta}
            {!editorContent && <Tooltip id="titlebar.gridSettings">
                <Pressable
                    testID="titlebar-snap-grid-button"
                    style={cellStyle}
                    onPress={handleSnapToGridPress}
                >
                    {({ hovered, pressed }) => (
                        <Icon name="ui-grid" size={20} shadow={ICON_SHADOW}
                              color={toolBtnColor(gridSnapEnabled || gridPopoverOpen, hovered, pressed)} />
                    )}
                </Pressable>
            </Tooltip>}
            {!editorContent && <Tooltip id="titlebar.playback">
                <Pressable
                    testID="titlebar-playback-button"
                    style={cellStyle}
                    onPress={handlePlaybackPress}
                >
                    {({ hovered, pressed }) => (
                        <Icon name={isPlaying ? "ui-pause" : "ui-play"} size={18} shadow={ICON_SHADOW}
                              color={toolBtnColor(isPlaying, hovered, pressed)} />
                    )}
                </Pressable>
            </Tooltip>}
            {/* Off-screen measure mirror — same shape as the visible expand
                section but at natural (auto) width. onLayout reports the
                real content width per platform so the animated wrapper can
                target it instead of guessing across CoreText/DirectWrite. */}
            <View
                style={{
                    position: "absolute",
                    left: -9999,
                    top: -9999,
                    flexDirection: "row",
                    alignItems: "center",
                }}
                onLayout={handleMeasureExpand}
            >
                <View style={{ width: BUTTON_WIDTH, height: 38 }} />
                <View style={{ justifyContent: "center", marginHorizontal: 6 }}>
                    <magerie-label
                        numberOfLines={1}
                        style={{
                            color: overlay.titlebarText,
                            fontSize: 11,
                            fontFamily: "monospace",
                        }}
                        text="00:00.00"
                    />
                </View>
            </View>

            {/* Expanded section: Stop button + time text.

                Two nested layers, each with a distinct job:

                1. Outer clip wrapper — `overflow: "hidden"` + a width that
                   animates 0 ↔ expandWidth (native AnimatableProperty::Width,
                   added 2026-05; see reconciler/transitions/transitions.ts).
                   This is the *only* thing whose width changes. The pill
                   elongates on play and contracts on stop by clipping more or
                   less of the inner row. Always mounted (width 0 when
                   collapsed) so React never unmounts mid-animation and the
                   native time-text binding survives collapse/expand cycles.

                2. Inner content row — fixed `width: expandWidth` (its natural
                   size). Critically, this DECOUPLES the content from the
                   animated clip width. If Stop + Time were direct children of
                   the shrinking wrapper, Yoga would hand the monospace time
                   label an ever-narrowing available width; the native text
                   `Draw` path then wraps it to two lines mid-animation (the
                   Yoga *measure* path caps it to one line, but `Draw` only
                   honors that when `textOverflow: "ellipsis"`). With a fixed
                   natural width the label always lays out on one line and the
                   outer wrapper simply clips it — a clean reveal, no wrap.
                   `numberOfLines={1}` + `textOverflow: "ellipsis"` stay as
                   belt-and-suspenders for any sub-pixel constraint edge case.

                Source order is [Stop, Time]. On Mac the pill expands to the
                right of Play, so `row` reveals Stop adjacent to Play and Time
                trailing outward → `Play Stop Time`. On Windows the meta pill
                is mirrored (`row-reverse`) and expands to the *left* of Play,
                so both layers mirror: the outer pins the inner row to Play's
                edge, the inner orders Stop next to Play, Time outermost →
                `Time Stop Play`. Without the mirror Windows renders
                `Stop Time Play` — Stop detaches from Play and the reveal
                direction inverts. */}
            <View
                testID="titlebar-playback-expand"
                style={{
                    overflow: "hidden",
                    flexDirection: isWindows ? "row-reverse" : "row",
                    alignItems: "center",
                    width: expanded && !editorContent ? expandWidth : 0,
                    transition: `width ${PLAYBACK_EXPAND_DURATION_MS}ms ease-out`,
                }}
            >
                <View
                    style={{
                        flexDirection: isWindows ? "row-reverse" : "row",
                        alignItems: "center",
                        width: expandWidth,
                        flexShrink: 0,
                    }}
                >
                    <Tooltip
                        id="titlebar.playbackStop"
                        testID="titlebar-playback-stop-tooltip"
                        style={{ width: BUTTON_WIDTH, height: 38 }} /* explicit dims: width 0 flex parent still squashes content even with flexShrink 0 */
                    >
                        <Pressable
                            testID="titlebar-playback-stop"
                            style={{ ...cellStyle, flexShrink: 0 }}
                            onPress={handleStopPress}
                        >
                            {({ hovered, pressed }) => (
                                <Icon name="ui-stop" size={14} shadow={ICON_SHADOW}
                                      color={toolBtnColor(false, hovered, pressed)} />
                            )}
                        </Pressable>
                    </Tooltip>
                    <View
                        testID="titlebar-playback-time-scrub"
                        style={{
                            justifyContent: "center",
                            marginHorizontal: 6,
                            flexShrink: 0,
                        }}
                        onPointerDown={handleTimePointerDown}
                        onPointerMove={handleTimePointerMove}
                        onPointerUp={handleTimePointerUp}
                    >
                        <magerie-label
                            ref={timeTextRef}
                            testID="titlebar-playback-time-text"
                            numberOfLines={1}
                            style={{
                                color: overlay.titlebarText,
                                fontSize: 11,
                                fontFamily: "monospace",
                                textOverflow: "ellipsis",
                            }}
                            text={formatPlaybackTime(currentTime)}
                        />
                    </View>
                </View>
            </View>
        </View>
    )

    // Grid settings popover — anchored under the snap-grid button. The popover
    // is rendered at the fragment root (after the backdrop) so it sits above
    // the click-away backdrop. Position is computed in screen coordinates:
    //   macOS: meta pill is on the left, just after the traffic-light spacer
    //   (or an 8px spacer in fullscreen mode where the traffic lights are hidden)
    //   Windows: meta pill is on the right, just inside the caption buttons
    const GRID_POPOVER_WIDTH = 240
    const macOSLeftSpacer = isFullScreen ? 8 : LAYOUT.trafficLightSpacer.width
    const leftSpacerWidth = isWindows ? 16 : macOSLeftSpacer
    // Centred under the grid button as it is laid out, on either side.
    const gridButton = gridPopoverOpen ? titlebarRect("titlebar-snap-grid-button") : null
    const gridPopoverPosition = { left: gridButton ? flyoutLeftUnder(gridButton, GRID_POPOVER_WIDTH, "centre", barWidth) : 8 }

    const gridPopover = showLeftButtons && gridPopoverOpen && (
        <View
            testID="titlebar-grid-popover"
            style={{
                position: "absolute",
                top: TITLEBAR_HEIGHT + 4,
                ...gridPopoverPosition,
                width: GRID_POPOVER_WIDTH,
                backgroundColor: overlay.titlebarDropdownBackground,
                backdropBlur: overlay.titlebarGlassBlur,
                borderRadius: overlay.titlebarGlassRadius,
                borderWidth: 1,
                borderColor: overlay.titlebarDropdownBorder,
                paddingVertical: 10,
                paddingHorizontal: 14,
                boxShadow: "0 2px 10px rgba(0,0,0,0.25)",
            }}
            onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
        >
            {/* Snap-to-grid toggle row */}
            <Pressable
                testID="titlebar-grid-popover-snap-toggle"
                onPress={() => handleSnapToggle(!gridSnapEnabled)}
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: 28,
                }}
            >
                <Text testID="titlebar-grid-popover-snap-label" style={{
                    flex: 1,
                    fontSize: 13,
                    color: overlay.titlebarDropdownText,
                }}>
                    Snap to Grid
                </Text>
                <View style={{
                    width: 32,
                    height: 18,
                    borderRadius: 9,
                    backgroundColor: gridSnapEnabled ? theme.colors.accent : theme.colors.surface,
                    justifyContent: "center",
                    transition: "backgroundColor 200ms ease-out",
                }}>
                    <View style={{
                        width: 14,
                        height: 14,
                        borderRadius: 7,
                        backgroundColor: theme.colors.textInverse,
                        marginLeft: 2,
                        transform: [{ translateX: gridSnapEnabled ? 14 : 0 }],
                        transition: "transform 200ms ease-out",
                    }} />
                </View>
            </Pressable>

            {/* Divider */}
            <View style={{
                height: 1,
                backgroundColor: overlay.titlebarDropdownSeparator,
                marginVertical: 8,
            }} />

            {/* Grid size */}
            <View style={{ marginBottom: 8 }}>
                <Text testID="titlebar-grid-popover-size-label" style={{
                    fontSize: 11,
                    color: overlay.titlebarDropdownText,
                    opacity: 0.7,
                    marginBottom: 4,
                }}>
                    Grid Size
                </Text>
                <View testID="titlebar-grid-popover-size">
                    <Slider
                        value={gridSize}
                        min={5}
                        max={100}
                        step={1}
                        height={22}
                        onChange={(v) => handleGridSizeChange(typeof v === "number" ? v : v[0])}
                        formatValue={(v) => typeof v === "number" ? `${Math.round(v)}px` : ""}
                    />
                </View>
            </View>

            {/* Major-every count */}
            <View>
                <Text testID="titlebar-grid-popover-major-label" style={{
                    fontSize: 11,
                    color: overlay.titlebarDropdownText,
                    opacity: 0.7,
                    marginBottom: 4,
                }}>
                    Major Line Every
                </Text>
                <View testID="titlebar-grid-popover-major">
                    <Slider
                        value={gridMajorEvery}
                        min={2}
                        max={20}
                        step={1}
                        height={22}
                        onChange={(v) => handleGridMajorEveryChange(typeof v === "number" ? v : v[0])}
                        formatValue={(v) => typeof v === "number" ? `${Math.round(v)} lines` : ""}
                    />
                </View>
            </View>
        </View>
    )

    // Tools pill. Slots are either a single tool or a group whose flyout holds
    // the rest. A group keeps the pill width fixed as more tools are added.
    const toolsPill = showLeftButtons && (
        <View testID="titlebar-tools-pill" style={[styles.pill, { marginLeft: 0, marginRight: 0 }]}>
            {editorContent ? editorContent.tools : TOOL_SLOTS.map(slot => {
                if (slot.kind === "tool") {
                    const tool = TOOL_DEFS[slot.tool]
                    const isActive = activeTool === tool.id
                    const isDisabled = !!disabledTools?.has(tool.id)
                    const tooltipId = isDisabled ? "titlebar.tool.disabled" : `titlebar.tool.${tool.id}`
                    return (
                        <Tooltip key={tool.id} id={tooltipId}>
                            <Pressable
                                testID={`titlebar-tool-${tool.id}`}
                                style={[cellStyle, { opacity: isDisabled ? 0.35 : 1 }]}
                                onPress={() => { if (!isDisabled) handleToolPress(tool.id) }}
                            >
                                {({ hovered, pressed }) => (
                                    <Icon name={tool.icon} size={tool.iconSize} shadow={ICON_SHADOW}
                                          color={toolBtnColor(isActive, hovered && !isDisabled, pressed && !isDisabled)} />
                                )}
                            </Pressable>
                        </Tooltip>
                    )
                }

                // Group slot: face = current member; triangle hints the flyout.
                const { groupId, members } = slot.group
                return (
                    <ToolGroupButton
                        key={groupId}
                        group={slot.group}
                        activeTool={activeTool}
                        faceTool={groupFace[groupId] ?? members[0]}
                        disabledTools={disabledTools}
                        onSelectFace={handleGroupPress}
                        onOpenFlyout={handleGroupFlyoutOpen}
                    />
                )
            })}

            {/* Global color (#356) — always-visible swatch + picker. The
                swatch/divider come from the extracted color-control hook. */}
            {showLeftButtons && (!editorContent || editorContent.colorSwatch) && colorControl.swatch}
        </View>
    )

    // Tool-group flyout: rendered at the fragment root (below), over its click-away
    // backdrop and unclipped by the pill's overflow:hidden, centred under its
    // group's button as laid out (the colour swatch and the pill's side move it).
    const groupButton = openGroup ? titlebarRect(`titlebar-tool-group-${openGroup}`) : null
    const openGroupSlot = openGroup
        ? TOOL_SLOTS.find(s => s.kind === "group" && s.group.groupId === openGroup)
        : undefined
    const flyoutPill = showLeftButtons && openGroupSlot && openGroupSlot.kind === "group" && groupButton && (
        <ToolGroupFlyout
            group={openGroupSlot.group}
            activeTool={activeTool}
            disabledTools={disabledTools}
            anchor={groupButton}
            barWidth={barWidth}
            titlebarHeight={TITLEBAR_HEIGHT}
            onSelect={handleGroupFlyoutSelect}
        />
    )

    // Layout: macOS → [traffic-lights][meta]...[tools][edge-gap]
    //         Windows → [edge-gap][tools]...[meta][close-controls]
    // Windows uses a wider edge gap (16) than Mac fullscreen (8) because Mac
    // fullscreen still has the rounded-window corner anchoring the content;
    // captionless Windows content starts at literal x=0.
    const leftSpacer = <View style={{ width: leftSpacerWidth }} />
    // macOS: small breathing gap so the right pill doesn't kiss the edge.
    // Windows: render the three JS-drawn caption buttons (min, max, close)
    // in the reserved 140px region. These call into `magerie.window.*`,
    // which WindowsWindow.cpp translates to SC_MINIMIZE / SC_MAXIMIZE-or-
    // SC_RESTORE / SC_CLOSE. They duplicate the OS buttons when the app is
    // running in native-chrome mode (createApp({ nativeTitlebar: true }));
    // the main app uses custom chrome by default, so the duplication only
    // shows up in dev-mode example launches.
    const rightSpacer = isWindows
        ? <WindowsCaptionButtons overlay={overlay} />
        : <View style={{ width: 12 }} />

    return (
        <>
            <View
                testID="titlebar"
                onLayout={e => noteEdge("width", e.width)}
                style={styles.titlebar}
                windowDraggable={true}
                onKeyDown={handleKeyDown}
            >
                {leftSpacer}

                {/* Left region: meta on macOS, tools on Windows. */}
                <View onLayout={e => noteEdge("left", e.x + e.width)}>{toolsOnLeft ? toolsPill : metaPill}</View>

                <View style={{ flex: 1 }} />

                {/* Right region: tools on macOS, meta on Windows. */}
                <View onLayout={e => noteEdge("right", e.x)}>{toolsOnLeft ? metaPill : toolsPill}</View>

                {rightSpacer}

                {/* Done button for overlay mode */}
                {showCloseButton && (
                    <Pressable
                        testID="titlebar-done-button"
                        style={({ hovered, pressed }) => ({
                            height: 26,
                            paddingHorizontal: 14,
                            marginRight: BUTTON_GAP + 2,
                            borderRadius: 6,
                            justifyContent: "center" as const,
                            alignItems: "center" as const,
                            backgroundColor: pressed
                                ? overlay.titlebarButtonPressed
                                : hovered
                                    ? overlay.titlebarButtonHover
                                    : "transparent",
                        })}
                        onPress={onClose}
                    >
                        <Text style={{ color: theme.colors.accent, fontSize: 13, fontWeight: 500 }}>Done</Text>
                    </Pressable>
                )}

                {/* Center: document name or breadcrumbs (absolutely positioned for true centering).
                    An editor's pill narrower than its floor between the side pills wraps to its own row under the bar. */}
                <View style={editorContent && centerWrapped ? LAYOUT.centerRowUnder : LAYOUT.centerOverlay}>
                    {editorContent ? (
                        <View testID="titlebar-editor-center" onLayout={e => noteEdge("center", e.width)}
                              style={[styles.centerPill, { paddingHorizontal: CENTER_PILL_PADDING, position: "relative", left: centerShift, maxWidth: centerCompact ? centerRoom : undefined }]}>
                            {typeof editorContent.center === "function" ? editorContent.center(centerCompact) : editorContent.center}
                        </View>
                    ) : breadcrumbs && breadcrumbs.length > 0 ? (
                        <View style={styles.centerPill}>
                            <View style={{ flexDirection: "row", alignItems: "center" }}>
                                {breadcrumbs.map((crumb, i) => {
                                    const isLast = i === breadcrumbs.length - 1
                                    const label = (i === 0 && isDirty) ? `\u2022 ${crumb.label}` : crumb.label
                                    return (
                                        <View key={i} style={{ flexDirection: "row", alignItems: "center" }}>
                                            {i > 0 && (
                                                <Text style={{ fontSize: 15, color: overlay.titlebarText, opacity: 0.4, marginHorizontal: 6 }}>
                                                    {"\u203a"}
                                                </Text>
                                            )}
                                            <Pressable
                                                // Depth-indexed, so a test or a
                                                // recorded clip can press "back
                                                // to the board" by position.
                                                testID={`titlebar-breadcrumb-${i}`}
                                                onPress={crumb.onClick}
                                                style={{
                                                    paddingHorizontal: 4,
                                                    paddingVertical: 8,
                                                }}
                                            >
                                                {({ hovered }) => (
                                                    <Text
                                                        testID={i === 0 ? "titlebar-breadcrumb-root" : undefined}
                                                        style={{
                                                            fontSize: 15,
                                                            color: overlay.titlebarText,
                                                            fontWeight: isLast ? 600 : undefined,
                                                            opacity: isLast || hovered ? 1 : 0.7,
                                                            textDecorationLine: hovered ? "underline" : "none",
                                                            // eslint-disable-next-line magerie/no-raw-hex-colors -- black legibility shadow behind the breadcrumb label on the translucent titlebar
                                                            textShadow: { offsetX: 0, offsetY: 1, color: "rgba(0,0,0,0.5)" },
                                                        }}
                                                    >
                                                        {label}
                                                    </Text>
                                                )}
                                            </Pressable>
                                        </View>
                                    )
                                })}
                            </View>
                            {statusText}
                        </View>
                    ) : onDocumentNamePress ? (
                        <Pressable
                            testID="titlebar-document-name-button"
                            style={styles.centerPill}
                            onPress={onDocumentNamePress}
                        >
                            {({ hovered }) => (
                                <>
                                    <BoardFileTooltip filePath={filePath}>
                                        <Text
                                            testID="titlebar-document-name"
                                            style={[
                                                styles.documentName,
                                                hovered && !besideHovered ? { textDecorationLine: "underline" as const } : null,
                                            ]}
                                        >
                                            {displayText}
                                        </Text>
                                    </BoardFileTooltip>
                                    <View
                                        style={{ flexDirection: "row", alignItems: "center" }}
                                        onPointerEnter={() => setBesideHovered(true)}
                                        onPointerLeave={() => setBesideHovered(false)}
                                    >
                                        {statusText}
                                    </View>
                                </>
                            )}
                        </Pressable>
                    ) : (
                        <View style={styles.centerPill}>
                            {title ? (
                                <Text testID="titlebar-document-name" style={styles.documentName}>
                                    {displayText}
                                </Text>
                            ) : (
                                <BoardFileTooltip filePath={filePath}>
                                    <Text testID="titlebar-document-name" style={styles.documentName}>
                                        {displayText}
                                    </Text>
                                </BoardFileTooltip>
                            )}
                            {statusText}
                        </View>
                    )}
                </View>
            </View>

            {/* What the title bar opens, above dialogs and toasts (#1044). */}
            <AppLayer name="popover">
                {/* Title popover (rendered at root level, below titlebar, centered).
                    Either subgraphPopover or mainBoardPopover may be set: they are
                    mutually exclusive by context. */}
                {(subgraphPopover || mainBoardPopover) && (
                    <>
                        <View
                            style={LAYOUT.dropdownBackdrop}
                            onPointerDown={onClosePopover}
                        />
                        <View style={{
                            position: "absolute",
                            top: TITLEBAR_HEIGHT + 4,
                            left: 0,
                            right: 0,
                            alignItems: "center",
                            pointerEvents: "box-none",
                        }}>
                            <View style={{ pointerEvents: "auto" }}>
                                {subgraphPopover ?? mainBoardPopover}
                            </View>
                        </View>
                    </>
                )}

                {/* Dropdown backdrop (rendered at root level for z-ordering) */}
                {showMenu && menuOpen && (
                    <View
                        testID="titlebar-menu-backdrop"
                        style={LAYOUT.dropdownBackdrop}
                        onPointerDown={handleCloseMenu}
                    />
                )}

                {/* Grid popover backdrop: click-away dismisses the popover */}
                {gridPopoverOpen && (
                    <View
                        testID="titlebar-grid-popover-backdrop"
                        style={LAYOUT.dropdownBackdrop}
                        onPointerDown={handleCloseGridPopover}
                    />
                )}

                {showLeftButtons && editorContent?.flyout && <EditorToolFlyout flyout={editorContent.flyout} top={TITLEBAR_HEIGHT - 1} barWidth={barWidth} backdropStyle={LAYOUT.dropdownBackdrop} />}
                {/* Tool-group flyout backdrop: click-away dismisses the flyout */}
                {openGroup && (
                    <View
                        testID="titlebar-tool-flyout-backdrop"
                        style={LAYOUT.dropdownBackdrop}
                        onPointerDown={handleCloseGroupFlyout}
                    />
                )}

                {/* Color picker backdrop: click-away dismisses the picker. From
                    the extracted color-control hook. */}
                {colorControl.backdrop}

                {/* Main menu dropdown, anchored under the kebab wherever the
                    meta pill lives (left on macOS, right on Windows). The wrapper
                    View holds positioning only (no bg, no border-radius, no
                    overflow:hidden) so the cascading submenu can render as a
                    sibling outside the menu pill's clipped frame. The dropdown
                    sits flush with the meta pill's outer edge, as laid out: its
                    left on macOS, its right on Windows (the pill sits left of
                    the caption buttons there, so the window's edge is not the
                    pill's). */}
                {showMenu && menuOpen && (() => {
                    const pill = titlebarRect("titlebar-meta-pill")
                    // Slug fallback for items without an action (parents of submenus).
                    const itemTestId = (m: MenuItemData) => m.action
                        ? `titlebar-menu-item-${m.action.type}`
                        : `titlebar-menu-item-${m.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`

                    return (
                        <View
                            testID="titlebar-menu-anchor"
                            style={[
                                { position: "absolute" as const, top: TITLEBAR_HEIGHT },
                                isWindows
                                    ? { right: pill && barWidth > 0 ? barWidth - (pill.x + pill.width) : 16 }
                                    : { left: pill ? pill.x : LAYOUT.trafficLightSpacer.width },
                            ]}
                        >
                            <View testID="titlebar-menu" style={styles.dropdownPill}>
                                {menuItems.map((item, index) => {
                                    if (item === "separator") {
                                        return <View key={`sep-${index}`} style={styles.separator} />
                                    }

                                    if (typeof item === "object" && "type" in item && item.type === "heading") {
                                        return (
                                            <View key={`heading-${index}`} style={{
                                                paddingHorizontal: 20,
                                                paddingTop: 8,
                                                paddingBottom: 4,
                                            }}>
                                                <Text style={{
                                                    fontSize: 12,
                                                    fontWeight: 600,
                                                    color: overlay.titlebarDropdownText,
                                                    opacity: 0.4,
                                                    textTransform: "uppercase",
                                                    letterSpacing: 1,
                                                }}>
                                                    {item.label}
                                                </Text>
                                            </View>
                                        )
                                    }

                                    const menuItem = item as MenuItemData
                                    const currentActionIndex = actionItemIndex++
                                    const isHighlighted = currentActionIndex === highlightedIndex
                                    const isSubmenuParent = !!menuItem.submenu
                                    const isSubmenuOpenForThis = submenuOpenIndex === index
                                    const testId = itemTestId(menuItem)

                                    return (
                                        <Pressable
                                            key={menuItem.label}
                                            testID={testId}
                                            style={({ hovered }) => [
                                                LAYOUT.menuItem,
                                                {
                                                    flexDirection: "row" as const,
                                                    alignItems: "center" as const,
                                                    justifyContent: "space-between" as const,
                                                    backgroundColor: menuItem.disabled
                                                        ? "transparent"
                                                        : isHighlighted || isSubmenuOpenForThis
                                                            ? overlay.titlebarDropdownItemHighlight
                                                            : hovered
                                                                ? overlay.titlebarDropdownItemHover
                                                                : "transparent",
                                                },
                                            ]}
                                            disabled={menuItem.disabled}
                                            onPress={() => handleMenuItemPress(menuItem, index)}
                                            onPointerEnter={() => {
                                                setHighlightedIndex(currentActionIndex)
                                                handleParentRowEnter(index, isSubmenuParent)
                                            }}
                                        >
                                            <Text testID={`${testId}-label`} style={[styles.menuItemText, menuItem.disabled ? styles.menuItemTextDisabled : null]}>{menuItem.label}</Text>
                                            {menuItem.hint && (
                                                <Text testID={`${testId}-hint`} style={styles.menuItemHint}>{menuItem.hint}</Text>
                                            )}
                                            {isSubmenuParent && (
                                                <Icon
                                                    name="ui-chevron-right"
                                                    size={10}
                                                    color={overlay.titlebarDropdownText}
                                                />
                                            )}
                                        </Pressable>
                                    )
                                })}
                            </View>

                            {/* Cascading submenu: opens to the right on macOS, left on
                                Windows (meta pill is on the right there, so the
                                submenu needs to flow leftward). Sibling of the menu
                                pill so it isn't clipped by the pill's overflow:hidden. */}
                            {submenuOpenIndex !== null && (() => {
                                const parent = menuItems[submenuOpenIndex] as MenuItemData
                                if (!parent || !parent.submenu) return null
                                // Lift the submenu by one row so the first entry
                                // visually aligns with the parent row instead of
                                // sitting below it (macOS cascading-menu feel).
                                // The empty-state placeholder pads its sublabel to
                                // match a populated row's height so this lift
                                // lands consistently in both states.
                                const submenuTop = getMenuItemOffsetTop(menuItems, submenuOpenIndex) - MENU_ITEM_HEIGHT
                                return (
                                    <View
                                        testID="titlebar-submenu"
                                        style={[
                                            styles.dropdownPill,
                                            {
                                                position: "absolute" as const,
                                                top: submenuTop,
                                                minWidth: 280,
                                                ...(isWindows
                                                    ? { right: "100%" as const, marginRight: -2 }
                                                    : { left: "100%" as const, marginLeft: -2 }),
                                            },
                                        ]}
                                        onPointerEnter={() => setSubmenuOpenIndex(submenuOpenIndex)}
                                    >
                                        {parent.submenu.map((sub, subIndex) => {
                                            if (sub === "separator") {
                                                return <View key={`subsep-${subIndex}`} style={styles.separator} />
                                            }
                                            const isPlaceholder = sub.placeholder === true
                                            return (
                                                <Pressable
                                                    key={`${sub.label}-${subIndex}`}
                                                    testID={`titlebar-submenu-item-${subIndex}`}
                                                    style={({ hovered }) => [
                                                        LAYOUT.menuItem,
                                                        isPlaceholder
                                                            ? {
                                                                minHeight: MENU_SUBITEM_FULL_HEIGHT,
                                                                justifyContent: "center" as const,
                                                                alignItems: "center" as const,
                                                            }
                                                            : {
                                                                flexDirection: "column" as const,
                                                                alignItems: "stretch" as const,
                                                            },
                                                        {
                                                            opacity: sub.disabled ? 0.45 : 1,
                                                            backgroundColor: hovered && !sub.disabled
                                                                ? overlay.titlebarDropdownItemHover
                                                                : "transparent",
                                                        },
                                                    ]}
                                                    onPress={() => handleSubmenuItemPress(sub)}
                                                >
                                                    <Text
                                                        style={styles.menuItemText}
                                                        numberOfLines={1}
                                                    >
                                                        {sub.label}
                                                    </Text>
                                                    {!isPlaceholder && sub.sublabel && (
                                                        <Text
                                                            style={{
                                                                fontSize: 11,
                                                                color: overlay.titlebarDropdownText,
                                                                opacity: 0.55,
                                                                marginTop: 8,
                                                            }}
                                                            numberOfLines={1}
                                                        >
                                                            {sub.sublabel}
                                                        </Text>
                                                    )}
                                                </Pressable>
                                            )
                                        })}
                                    </View>
                                )
                            })()}
                        </View>
                    )
                })()}

                {/* Grid settings popover, rendered after the backdrop so it sits
                    above it. Anchored under the snap-grid button. */}
                {gridPopover}

                {/* Tool-group flyout, rendered after its backdrop so it sits above
                    it. Anchored under the open group's slot. */}
                {flyoutPill}

                {/* Color picker popover, rendered after its backdrop so it sits
                    above it. Anchored under the tools-pill swatch. */}
                {colorControl.popover}
            </AppLayer>
        </>
    )
}
