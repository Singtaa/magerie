import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { AppLayer } from "../primitives"
import { Pressable } from "./Pressable"
import { Path } from "./Path"
import { ScrollView } from "./ScrollView"
import { placeMenu, placeSubmenu } from "./menuPlacement"
import { useOverlayFocus } from "./useOverlayFocus"
import { useCommandsOptional } from "../commands"
import { useKeybindingsLabelsStateOptional, useModalKeys, formatShortcutForDisplay, resolveCommandShortcut } from "../keybindings"
import { useMenuColors, useTheme, MONOSPACE_FONT_FAMILY } from "../theme"
import type { PointerEvent, KeyboardEvent } from "../styles"
import type { ChipsMenuItem, CommandMenuItem, ContextMenuPosition, MenuItem, MenuItemOrSeparator, MenuSeparator, SubmenuMenuItem } from "./types"

/** Inline [ − ] 14 [ + ]. Stepping keeps the menu open; arrow keys skip it. */
export interface StepperMenuItem {
    stepper: true
    id: string
    label: string
    value: number
    min?: number
    max?: number
    step?: number
    onChange: (newValue: number) => void
}

export function isCommandMenuItem(item: MenuItemOrSeparator): item is CommandMenuItem {
    return "commandType" in item && !("separator" in item) && !("onSelect" in item) && !("stepper" in item)
}

function isMenuSeparator(item: MenuItemOrSeparator): item is MenuSeparator {
    return "separator" in item
}

function isStepperMenuItem(item: MenuItemOrSeparator): item is StepperMenuItem {
    return "stepper" in item
}

function isChipsMenuItem(item: MenuItemOrSeparator): item is ChipsMenuItem {
    return "chips" in item
}

function isSubmenuMenuItem(item: MenuItemOrSeparator): item is SubmenuMenuItem {
    return "submenu" in item
}

// The panel's vertical padding: a submenu's first row lines up with its parent row.
const MENU_PAD_Y = 6

export interface OpenContextMenuOptions {
    onClose?: () => void
    /** Default 180. */
    minWidth?: number
    /** "below" (default) puts the top-left at `position`, "above" the
     *  bottom-left. Either flips, or is clamped inside the window, rather
     *  than cross its edge (menuPlacement.ts). */
    placement?: "below" | "above"
    /** A row's own one-key shortcut, pressed with no modifier while the menu
     *  is open, picks it (Blender's pies: the 3D editor's View and Shading
     *  menus, where the old keys pick inside). Off by default: a right-click
     *  menu's shortcuts are the board's, shown for reference. */
    pickKeys?: boolean
    /** The row highlighted on open, so Enter picks it (a chooser's default).
     *  Default none: a right-click menu waits for a hover or an arrow key. */
    initialHighlight?: number
}

interface ContextMenuState {
    open: boolean
    items: MenuItemOrSeparator[]
    position: ContextMenuPosition
    options?: OpenContextMenuOptions
}

interface ContextMenuContextValue {
    openContextMenu: (
        items: MenuItemOrSeparator[],
        position: ContextMenuPosition,
        options?: OpenContextMenuOptions,
    ) => void
    closeContextMenu: () => void
    isOpen: boolean
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null)

export function useContextMenu(): ContextMenuContextValue {
    const context = useContext(ContextMenuContext)
    if (!context) {
        throw new Error("useContextMenu must be used within a ContextMenuProvider")
    }
    return context
}

// Null outside a ContextMenuProvider (e.g. test harnesses), instead of throwing.
export function useContextMenuOptional(): ContextMenuContextValue | null {
    return useContext(ContextMenuContext)
}

function MenuItemView({
    item,
    onClose,
    isHighlighted,
    onHighlight,
    onUnhighlight,
    showCheckColumn,
    onToggle,
    testID,
}: {
    item: MenuItem
    onClose: () => void
    isHighlighted: boolean
    onHighlight: () => void
    onUnhighlight: () => void
    showCheckColumn: boolean
    /** A `keepOpen` row's pick: flips its tick, the menu stays. Absent (a
     *  submenu), the row closes the menu as any other. */
    onToggle?: () => void
    testID?: string
}) {
    const menuColors = useMenuColors()

    const handlePress = useCallback(() => {
        if (item.disabled) return
        if (item.keepOpen && onToggle) {
            onToggle()
            item.onSelect()
            return
        }
        onClose()
        item.onSelect()
    }, [item, onClose, onToggle])

    const iconPath = item.icon ? magerie.icons.get(item.icon) : null

    return (
        <Pressable
            testID={testID}
            style={({ hovered }) => [
                {
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                },
                isHighlighted && { backgroundColor: menuColors.backgroundHover },
                !isHighlighted && !item.disabled && hovered && { backgroundColor: menuColors.backgroundHover },
                item.disabled && { opacity: 0.5 },
            ]}
            onPress={handlePress}
            onPointerEnter={onHighlight}
            // Otherwise the last-entered row keeps its hover bg after the cursor
            // leaves. Crossing rows fires leave then enter: at worst a one-frame
            // flicker.
            onPointerLeave={onUnhighlight}
            disabled={item.disabled}
        >
            {({ hovered }) => (
                <>
                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                        {/* Only when some item uses `checked`. */}
                        {showCheckColumn && (
                            <View style={{ width: 18, alignItems: "center", justifyContent: "center" }}>
                                {item.checked && (
                                    <Path
                                        testID={testID ? `${testID}-check` : undefined}
                                        d="M5.25 1.5 2.25 4.25 0.75 2.75"
                                        style={{
                                            width: 12,
                                            height: 12,
                                            stroke: menuColors.text,
                                            strokeWidth: 1.5,
                                            fill: "none",
                                        }}
                                    />
                                )}
                            </View>
                        )}
                        {item.swatch && <MenuSwatch color={item.swatch} testID={testID ? `${testID}-swatch` : undefined} />}
                        {iconPath && (
                            <View style={{ width: 16, height: 16, marginRight: 8 }}>
                                <Path
                                    d={iconPath}
                                    style={{ width: 16, height: 16, fill: item.disabled ? menuColors.textMuted : menuColors.text }}
                                />
                            </View>
                        )}
                        {/* `getText` on the row Pressable is empty: this testID names
                            the row. */}
                        <Text testID={testID ? `${testID}-label` : undefined} style={{ fontSize: 15, color: menuColors.text }}>{item.label}</Text>
                    </View>
                    {item.shortcut && (
                        <Text
                            testID={testID ? `${testID}-shortcut` : undefined}
                            // On the row's hover fill, brighter (#922 H8).
                            style={{ fontSize: 14, color: isHighlighted || (hovered && !item.disabled) ? menuColors.shortcutHighlighted : menuColors.shortcut, marginLeft: 32 }}
                        >
                            {/* Idempotent, so already formatted CommandMenuItem
                                shortcuts pass through. */}
                            {formatShortcutForDisplay(item.shortcut)}
                        </Text>
                    )}
                </>
            )}
        </Pressable>
    )
}

function StepperMenuItemView({
    item,
    testID,
}: {
    item: StepperMenuItem
    testID?: string
}) {
    const menuColors = useMenuColors()
    const [localValue, setLocalValue] = useState(item.value)
    const step = item.step ?? 1
    const min = item.min ?? 0
    const max = item.max ?? 100

    const handleDecrement = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        const next = Math.max(min, localValue - step)
        setLocalValue(next)
        item.onChange(next)
    }, [localValue, min, step, item])

    const handleIncrement = useCallback((e: PointerEvent) => {
        e.stopPropagation()
        const next = Math.min(max, localValue + step)
        setLocalValue(next)
        item.onChange(next)
    }, [localValue, max, step, item])

    return (
        <View
            testID={testID}
            style={{
                paddingHorizontal: 16,
                paddingVertical: 6,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
            }}
        >
            <Text style={{ fontSize: 14, color: menuColors.text }}>
                {item.label}
            </Text>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Pressable
                    testID={testID ? `${testID}-dec` : undefined}
                    onPointerDown={handleDecrement}
                    style={({ hovered }) => ({
                        width: 24,
                        height: 24,
                        borderRadius: 4,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: hovered ? menuColors.backgroundHover : "transparent",
                    })}
                >
                    <Text style={{ fontSize: 16, color: localValue <= min ? menuColors.textMuted : menuColors.text, fontWeight: "bold" }}>
                        −
                    </Text>
                </Pressable>

                <View style={{ width: 28, alignItems: "center" }}>
                    <Text style={{
                        fontSize: 13,
                        color: menuColors.text,
                        fontFamily: MONOSPACE_FONT_FAMILY,
                    }}>
                        {localValue}
                    </Text>
                </View>

                <Pressable
                    testID={testID ? `${testID}-inc` : undefined}
                    onPointerDown={handleIncrement}
                    style={({ hovered }) => ({
                        width: 24,
                        height: 24,
                        borderRadius: 4,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: hovered ? menuColors.backgroundHover : "transparent",
                    })}
                >
                    <Text style={{ fontSize: 16, color: localValue >= max ? menuColors.textMuted : menuColors.text, fontWeight: "bold" }}>
                        +
                    </Text>
                </Pressable>
            </View>
        </View>
    )
}

/** A row of chips: hover fills one, the selected one is ringed. */
function ChipsMenuItemView({ item, testID, onClose, onEnter }: {
    item: ChipsMenuItem
    testID: string
    onClose: () => void
    onEnter: () => void
}) {
    const menuColors = useMenuColors()
    const { colors } = useTheme()
    return (
        <View
            testID={testID}
            style={{ paddingHorizontal: 12, paddingVertical: 3, flexDirection: "row", alignItems: "center", gap: 4 }}
            onPointerEnter={onEnter}
        >
            {item.chips.map((chip, i) => (
                <Pressable
                    key={i}
                    testID={chip.testID ?? `${testID}-${i}`}
                    onPress={() => {
                        onClose()
                        chip.onSelect()
                    }}
                    style={({ hovered }) => ({
                        width: 30,
                        height: 30,
                        borderRadius: 6,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: hovered ? menuColors.backgroundHover : "transparent",
                        borderWidth: chip.selected ? 2 : 0,
                        borderColor: colors.accent,
                        marginLeft: chip.groupStart && i > 0 ? 12 : 0,
                    })}
                >
                    {chip.content}
                </Pressable>
            ))}
            {item.more && (
                <>
                    <View style={{ flex: 1, minWidth: 8 }} />
                    <Pressable
                        testID={`${testID}-more`}
                        onPress={() => {
                            onClose()
                            item.more!()
                        }}
                        style={({ hovered }) => ({
                            width: 30,
                            height: 30,
                            borderRadius: 6,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: hovered ? menuColors.backgroundHover : "transparent",
                        })}
                    >
                        <Text style={{ fontSize: 15, color: menuColors.text }}>…</Text>
                    </Pressable>
                </>
            )}
        </View>
    )
}

/** A row's colour square (MenuItem.swatch). */
function MenuSwatch({ color, testID }: { color: string; testID?: string }) {
    return <View testID={testID} style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: color, marginRight: 8 }} />
}

/** A row that opens a list beside the menu; a chevron says so. */
function SubmenuRowView({ item, testID, isHighlighted, onOpen }: {
    item: SubmenuMenuItem
    testID: string
    isHighlighted: boolean
    onOpen: () => void
}) {
    const menuColors = useMenuColors()
    return (
        <Pressable
            testID={testID}
            style={[
                { paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
                isHighlighted && { backgroundColor: menuColors.backgroundHover },
                item.disabled && { opacity: 0.5 },
            ]}
            onPress={item.disabled ? undefined : onOpen}
            onPointerEnter={item.disabled ? undefined : onOpen}
            disabled={item.disabled}
        >
            <View style={{ flexDirection: "row", alignItems: "center" }}>
                {item.swatch && <MenuSwatch color={item.swatch} testID={`${testID}-swatch`} />}
                <Text testID={`${testID}-label`} style={{ fontSize: 15, color: menuColors.text }}>{item.label}</Text>
            </View>
            <View style={{ marginLeft: 32 }}>
                <Path d="M1 1 5 5 1 9" style={{ width: 6, height: 10, stroke: menuColors.shortcut, strokeWidth: 1.5, fill: "none" }} />
            </View>
        </Pressable>
    )
}

function SeparatorView({ testID }: { testID?: string }) {
    const menuColors = useMenuColors()
    return (
        <View
            testID={testID}
            style={{
                height: 1,
                backgroundColor: menuColors.border,
                marginVertical: 6,
                marginHorizontal: 12,
                opacity: 0.6,
            }}
        />
    )
}

function ContextMenuView({
    items,
    position,
    onClose,
    minWidth = 180,
    placement = "below",
    pickKeys = false,
    initialHighlight = -1,
}: {
    items: MenuItemOrSeparator[]
    position: ContextMenuPosition
    onClose: () => void
    minWidth?: number
    placement?: "below" | "above"
    pickKeys?: boolean
    initialHighlight?: number
}) {
    const menuColors = useMenuColors()
    // -1 (the default): opens with nothing highlighted, so Enter needs a hover
    // or arrow key first and the first item doesn't flash selected.
    const [highlightedIndex, setHighlightedIndex] = useState(initialHighlight)
    // The `keepOpen` rows picked since the menu opened: their ticks flip.
    const [flipped, setFlipped] = useState<ReadonlySet<number>>(() => new Set())
    const flip = useCallback((index: number) => setFlipped(prev => {
        const next = new Set(prev)
        if (!next.delete(index)) next.add(index)
        return next
    }), [])
    // The open submenu: its row, where it sits, and its highlighted item (-1:
    // none, so the keys stay on the parent until the right arrow).
    const [sub, setSub] = useState<{ index: number; x: number; y: number; measured: boolean; height?: number } | null>(null)
    const [subHighlight, setSubHighlight] = useState(-1)

    // The labels state re-renders only on a user remap, not on transient
    // callback registrations, so typing in a number field doesn't rebuild this.
    const commandContext = useCommandsOptional()
    const keybindingsLabels = useKeybindingsLabelsStateOptional()

    const resolvedItems = useMemo(() => {
        return items.map(item => {
            if (isMenuSeparator(item)) {
                return item
            }

            if (!isCommandMenuItem(item)) {
                return item
            }

            if (!commandContext) {
                return null
            }

            const { execute, registry } = commandContext
            const registration = registry.get(item.commandType)

            if (!registration) {
                return null
            }

            let shortcutDisplay: string | undefined
            if (keybindingsLabels) {
                const shortcut = resolveCommandShortcut(keybindingsLabels, item.commandType)
                if (shortcut) {
                    shortcutDisplay = formatShortcutForDisplay(shortcut)
                }
            }

            return {
                label: item.label ?? item.commandType,
                shortcut: shortcutDisplay,
                disabled: item.disabled,
                icon: item.icon,
                onSelect: () => {
                    const cmd = registration.factory({
                        type: item.commandType,
                        id: `menu-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                        label: item.label ?? item.commandType,
                        payload: item.payload ?? {},
                        timestamp: Date.now(),
                    })
                    execute(cmd)
                },
            } as MenuItem
        }).filter(Boolean) as (MenuItem | MenuSeparator | StepperMenuItem | ChipsMenuItem | SubmenuMenuItem)[]
    }, [items, commandContext, keybindingsLabels])

    const hasAnyChecked = useMemo(() =>
        resolvedItems.some(item => !isMenuSeparator(item) && !isStepperMenuItem(item) && !isChipsMenuItem(item) && !isSubmenuMenuItem(item) && (item.checked || item.keepOpen)),
    [resolvedItems])

    // Chip rows and steppers take the pointer only; arrow keys skip them.
    const selectableIndices = useMemo(() => {
        const indices: number[] = []
        resolvedItems.forEach((item, index) => {
            if (!isMenuSeparator(item) && !isStepperMenuItem(item) && !isChipsMenuItem(item) && !item.disabled) {
                indices.push(index)
            }
        })
        return indices
    }, [resolvedItems])

    const openSubmenu = useCallback((index: number, viaKeys: boolean) => {
        setHighlightedIndex(index)
        const row = magerie.findElementByTestId(`context-menu-item-${index}`)?.getScreenRect()
        const menu = magerie.findElementByTestId("context-menu")?.getScreenRect()
        if (!row || !menu) return
        setSub(prev => prev?.index === index ? prev : { index, x: menu.x + menu.width - 4, y: row.y - MENU_PAD_Y, measured: false })
        const entries = (resolvedItems[index] as SubmenuMenuItem).submenu
        setSubHighlight(viaKeys ? entries.findIndex(e => !e.disabled) : -1)
    }, [resolvedItems])
    const closeSubmenu = useCallback(() => {
        setSub(null)
        setSubHighlight(-1)
    }, [])

    // A submenu that would leave the window opens on the parent's other
    // side, and is clamped inside it (menuPlacement.ts). `sub.x` / `sub.y`
    // are screen points until measured, then the layer's. Measured from the
    // submenu's own first layout, as the menu is (handleMenuLayout).
    const handleSubLayout = useCallback(() => {
        if (!sub || sub.measured) return
        const panel = magerie.findElementByTestId("context-menu-submenu")?.getScreenRect()
        const view = magerie.findElementByTestId("context-menu-backdrop")?.getScreenRect()
        const menu = magerie.findElementByTestId("context-menu")?.getScreenRect()
        if (!panel || !view || !menu || !laidOut(panel) || !laidOut(view)) return
        const place = placeSubmenu(
            { x: menu.x - view.x, y: menu.y - view.y, width: menu.width, height: menu.height },
            sub.y - view.y, panel, view,
        )
        setSub(prev => prev && prev.index === sub.index ? { ...prev, ...place, measured: true } : prev)
    }, [sub])

    // The menu self-focuses in the measurement effect, so this only restores.
    useOverlayFocus("context-menu", { selfFocus: false, refreshHover: true })
    useModalKeys()

    // Measured, then flipped or clamped; invisible until then, to avoid
    // flicker. From the menu's own first layout (onLayout), never a timer: a
    // timer after a person's click can run before that frame's layout, when
    // every rect is still zero, and the clamp then put the menu in the
    // window's top-left corner.
    const [adjustedPosition, setAdjustedPosition] = useState<{ x: number; y: number; height?: number }>(position)
    const [measured, setMeasured] = useState(false)
    const placedRef = useRef(false)
    const handleMenuLayout = useCallback(() => {
        if (placedRef.current) return
        const menu = magerie.findElementByTestId("context-menu")?.getScreenRect()
        const view = magerie.findElementByTestId("context-menu-backdrop")?.getScreenRect()
        if (!menu || !view || !laidOut(menu) || !laidOut(view)) return
        placedRef.current = true
        const place = placeMenu(position, menu, view, placement)
        if (place.x !== position.x || place.y !== position.y || place.height !== undefined) {
            setAdjustedPosition(place)
        }
        setMeasured(true)
        magerie.setFocusByTestId("context-menu")
        magerie.refreshHoverState()
    }, [])

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (pickKeys && !sub && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
            const key = e.key.toUpperCase()
            const row = resolvedItems.find(item => !isMenuSeparator(item) && !isStepperMenuItem(item) && !isChipsMenuItem(item) && !isSubmenuMenuItem(item)
                && !item.disabled && item.shortcut?.toUpperCase() === key)
            if (row && !isMenuSeparator(row) && !isStepperMenuItem(row) && !isChipsMenuItem(row) && !isSubmenuMenuItem(row)) {
                e.preventDefault()
                e.stopPropagation()
                onClose()
                row.onSelect()
                return
            }
        }
        if (sub) {
            const entries = (resolvedItems[sub.index] as SubmenuMenuItem).submenu
            const enabled = entries.map((entry, i) => entry.disabled ? -1 : i).filter(i => i >= 0)
            const take = () => {
                e.preventDefault()
                e.stopPropagation()
            }
            if ((e.key === "ArrowDown" || e.key === "ArrowUp") && subHighlight >= 0 && enabled.length > 0) {
                take()
                const pos = enabled.indexOf(subHighlight)
                const next = e.key === "ArrowDown" ? (pos + 1) % enabled.length : (pos - 1 + enabled.length) % enabled.length
                setSubHighlight(enabled[next])
                return
            }
            if (e.key === "ArrowRight" && subHighlight < 0) {
                take()
                setSubHighlight(enabled[0] ?? -1)
                return
            }
            if (e.key === "ArrowLeft" || e.key === "Escape") {
                take()
                closeSubmenu()
                return
            }
            if (e.key === "Enter" && subHighlight >= 0) {
                take()
                onClose()
                entries[subHighlight].onSelect()
                return
            }
        }
        const current = resolvedItems[highlightedIndex]
        if ((e.key === "ArrowRight" || e.key === "Enter") && current && isSubmenuMenuItem(current) && !current.disabled) {
            e.preventDefault()
            e.stopPropagation()
            openSubmenu(highlightedIndex, true)
            return
        }
        if (e.key === "ArrowDown") {
            e.preventDefault()
            e.stopPropagation()
            if (selectableIndices.length > 0) {
                const currentPos = selectableIndices.indexOf(highlightedIndex)
                const nextPos = currentPos < selectableIndices.length - 1 ? currentPos + 1 : 0
                setHighlightedIndex(selectableIndices[nextPos])
            }
        } else if (e.key === "ArrowUp") {
            e.preventDefault()
            e.stopPropagation()
            if (selectableIndices.length > 0) {
                const currentPos = selectableIndices.indexOf(highlightedIndex)
                const nextPos = currentPos > 0 ? currentPos - 1 : selectableIndices.length - 1
                setHighlightedIndex(selectableIndices[nextPos])
            }
        } else if (e.key === "Enter") {
            e.preventDefault()
            e.stopPropagation()
            const item = resolvedItems[highlightedIndex]
            if (item && !isMenuSeparator(item) && !isStepperMenuItem(item) && !isChipsMenuItem(item) && !isSubmenuMenuItem(item) && !item.disabled) {
                if (item.keepOpen) {
                    flip(highlightedIndex)
                    item.onSelect()
                    return
                }
                onClose()
                item.onSelect()
            }
        } else if (e.key === "Escape") {
            e.preventDefault()
            e.stopPropagation()
            onClose()
        }
    }, [selectableIndices, highlightedIndex, resolvedItems, onClose, sub, subHighlight, openSubmenu, closeSubmenu, pickKeys, flip])

    // Keeps parent handlers (board pan) out.
    const handleMenuPointerDown = useCallback((e: PointerEvent) => {
        e.stopPropagation()
    }, [])

    // Close, then re-inject the pointer-down so it reaches what is underneath,
    // as native macOS menus do.
    const handleBackdropPointerDown = useCallback((e: PointerEvent) => {
        const screenX = e.x
        const screenY = e.y
        const button = e.button ?? 0
        onClose()
        // After the backdrop unmounts.
        setTimeout(() => {
            magerie.injectPointerEvent("down", screenX, screenY, { button })
        }, 0)
    }, [onClose])

    return (
        <>
            {/* Catches clicks outside the menu. */}
            <View
                testID="context-menu-backdrop"
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                }}
                onPointerDown={handleBackdropPointerDown}
            />
            <View
                testID="context-menu"
                style={{
                    position: "absolute",
                    backgroundColor: menuColors.background,
                    backdropBlur: 20,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: menuColors.border,
                    paddingVertical: 6,
                    minWidth,
                    overflow: "hidden",
                    left: adjustedPosition.x,
                    top: adjustedPosition.y,
                    height: adjustedPosition.height,
                    opacity: measured ? 1 : 0,
                    boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                }}
                onPointerDown={handleMenuPointerDown}
                onKeyDown={handleKeyDown}
                onLayout={handleMenuLayout}
                focusable={true}
            >
                <MenuRows height={adjustedPosition.height} testID="context-menu-scroll">
                {resolvedItems.map((item, index) => {
                    if (isMenuSeparator(item)) {
                        return <SeparatorView key={`sep-${index}`} testID={`context-menu-separator-${index}`} />
                    }
                    if (isStepperMenuItem(item)) {
                        return <StepperMenuItemView key={`stepper-${index}`} item={item} testID={`context-menu-stepper-${index}`} />
                    }
                    if (isChipsMenuItem(item)) {
                        return (
                            <ChipsMenuItemView
                                key={`chips-${index}`}
                                item={item}
                                testID={item.testID ?? `context-menu-chips-${index}`}
                                onClose={onClose}
                                onEnter={() => {
                                    setHighlightedIndex(-1)
                                    closeSubmenu()
                                }}
                            />
                        )
                    }
                    if (isSubmenuMenuItem(item)) {
                        return (
                            <SubmenuRowView
                                key={`submenu-${index}`}
                                item={item}
                                testID={`context-menu-item-${index}`}
                                isHighlighted={index === highlightedIndex || sub?.index === index}
                                onOpen={() => openSubmenu(index, false)}
                            />
                        )
                    }
                    const isHighlighted = index === highlightedIndex && !item.disabled
                    return (
                        <MenuItemView
                            key={`item-${index}`}
                            item={flipped.has(index) ? { ...item, checked: !item.checked } : item}
                            onToggle={() => flip(index)}
                            onClose={onClose}
                            isHighlighted={isHighlighted}
                            onHighlight={() => {
                                setHighlightedIndex(index)
                                closeSubmenu()
                            }}
                            onUnhighlight={() => setHighlightedIndex(prev => prev === index ? -1 : prev)}
                            showCheckColumn={hasAnyChecked}
                            testID={`context-menu-item-${index}`}
                        />
                    )
                })}
                </MenuRows>
            </View>
            {sub && isSubmenuMenuItem(resolvedItems[sub.index]) && (
                <View
                    key={sub.index}
                    testID="context-menu-submenu"
                    onLayout={handleSubLayout}
                    style={{
                        position: "absolute",
                        backgroundColor: menuColors.background,
                        backdropBlur: 20,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: menuColors.border,
                        paddingVertical: MENU_PAD_Y,
                        minWidth: 160,
                        overflow: "hidden",
                        left: sub.x,
                        top: sub.y,
                        height: sub.height,
                        opacity: sub.measured ? 1 : 0,
                        boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
                    }}
                    onPointerDown={handleMenuPointerDown}
                >
                    <MenuRows height={sub.height} testID="context-menu-submenu-scroll">
                    {(resolvedItems[sub.index] as SubmenuMenuItem).submenu.map((entry, i) => (
                        <MenuItemView
                            key={`sub-${i}`}
                            item={entry}
                            onClose={onClose}
                            isHighlighted={i === subHighlight && !entry.disabled}
                            onHighlight={() => setSubHighlight(i)}
                            onUnhighlight={() => setSubHighlight(prev => prev === i ? -1 : prev)}
                            showCheckColumn={(resolvedItems[sub.index] as SubmenuMenuItem).submenu.some(s => s.checked)}
                            testID={`context-menu-submenu-item-${i}`}
                        />
                    ))}
                    </MenuRows>
                </View>
            )}
        </>
    )
}

/** A menu's rows; with `height` (the menu is taller than the window) they
 *  scroll inside it. */
/** A rect the layout has sized; before the first layout every rect is zero. */
function laidOut(rect: { width: number; height: number }): boolean {
    return rect.width > 0 && rect.height > 0
}

function MenuRows({ height, testID, children }: { height: number | undefined; testID: string; children: React.ReactNode }) {
    if (height === undefined) return <>{children}</>
    return <ScrollView testID={testID} style={{ height: height - 2 * MENU_PAD_Y - 2 }}>{children}</ScrollView>
}

export function ContextMenuProvider({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<ContextMenuState>({
        open: false,
        items: [],
        position: { x: 0, y: 0 },
    })

    const onCloseRef = useRef<(() => void) | undefined>(undefined)
    // Each open mounts a fresh menu, so it is measured anew.
    const opens = useRef(0)

    const openContextMenu = useCallback(
        (
            items: MenuItemOrSeparator[],
            position: ContextMenuPosition,
            options?: OpenContextMenuOptions,
        ) => {
            onCloseRef.current = options?.onClose
            opens.current++
            setState({ open: true, items, position, options })
        },
        []
    )

    const closeContextMenu = useCallback(() => {
        setState((prev) => ({ ...prev, open: false }))
        onCloseRef.current?.()
        onCloseRef.current = undefined
    }, [])

    const contextValue = useMemo(() => ({
        openContextMenu,
        closeContextMenu,
        isOpen: state.open,
    }), [openContextMenu, closeContextMenu, state.open])

    return (
        <ContextMenuContext.Provider value={contextValue}>
            {children}
            {state.open && (
                <AppLayer name="popover">
                    <ContextMenuView
                        key={opens.current}
                        items={state.items}
                        position={state.position}
                        onClose={closeContextMenu}
                        minWidth={state.options?.minWidth}
                        placement={state.options?.placement}
                        pickKeys={state.options?.pickKeys}
                        initialHighlight={state.options?.initialHighlight}
                    />
                </AppLayer>
            )}
        </ContextMenuContext.Provider>
    )
}

export default ContextMenuProvider
