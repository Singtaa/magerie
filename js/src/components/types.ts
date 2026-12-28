// Type-only view of the public API, without the .tsx side effects. Prop
// types live beside their components and are re-exported here; the other
// public types are declared here.

import type { ReactNode } from "react"
import type { StyleProp, ViewStyle } from "../styles"
import type { StepperMenuItem } from "./ContextMenu"

export type { ViewProps } from "../primitives"
export type { PressableProps } from "./Pressable"
export type { TextProps } from "../primitives"
export type { TextInputProps } from "./TextInput"
import type { TextInputProps } from "./TextInput"
export type { CodeEditorProps } from "../editor"
export type { PathProps } from "./Path"
export type { SvgProps, ParsedSvg, SvgPathData, SvgViewBox } from "./Svg"
export type { ScrollViewProps } from "./ScrollView"
export type { FlatListProps } from "./FlatList"
export type { ImageProps } from "./Image"

// An Image's transparency checker, drawn natively under its texture (#1274).
export interface TransparencyChecker {
    /** Cell side in texture pixels: cells scale with the image, as a
     *  checkerboard at the texture's resolution under it would. */
    cellSize: number
    /** RGBA 0-1; CHECKER_LIGHT_RGBA when absent. */
    lightColor?: { r: number; g: number; b: number; a: number }
    /** RGBA 0-1; CHECKER_DARK_RGBA when absent. */
    darkColor?: { r: number; g: number; b: number; a: number }
}
export type { ConfirmDialogProps } from "./ConfirmDialog"
export type { TooltipProps } from "../tooltip"
export type { ShortcutHintProps } from "./ShortcutHint"
export type { KeycapProps, KeycapSize } from "../keycap"
export type { KeyboardHintsProps, InlineHintsProps } from "./KeyboardHints"
export type { IconProps } from "./Icon"
export type { SliderProps } from "./Slider"
export type { VerticalSliderProps } from "./VerticalSlider"
export type { ButtonProps } from "./Button"

/** NodeGraph and tests read it to drive overlay activation. */
export type DesignTool = "pointer" | "pen" | "laser-pointer" | "lasso" | "path" | "rect" | "ellipse" | "polygon" | "star" | "line" | "arrow" | "pen-path" | "text"

export type {
    ReorderableListProps,
    ScrollableReorderableListProps,
    ReorderableRenderItemInfo,
    DragHandleProps,
} from "./reorderable-list"
export type { ImagePreviewProps } from "./ImagePreview"
export type { CheckerboardProps } from "./Checkerboard"
export type { HSVColorPickerProps } from "./HSVColorPicker"
export type { ColorPickerPanelProps } from "./ColorPickerPanel"
export type { ColorPickerPopoverProps } from "./ColorPickerPopover"
export type {
    StyledTextEditProps,
    StyledTextEditAction,
    Pos,
    Selection as TextSelection,
} from "./styled-text-edit"
export type { MarkdownRendererProps } from "./MarkdownRenderer"

/** ColorPickerPanel's recent colours and where it records a picked one.
 *  SettingsProvider supplies them (#926 A9). */
export interface RecentColorsValue {
    readonly recentColors: readonly string[]
    setRecentColors(next: string[]): void
}

export interface ListRenderItemInfo<T> {
    item: T
    index: number
    separators: {
        highlight: () => void
        unhighlight: () => void
        updateProps: (select: "leading" | "trailing", newProps: object) => void
    }
}

export interface ViewToken<T> {
    item: T
    key: string
    index: number | null
    isViewable: boolean
}

export interface ViewableItemsChangedInfo<T> {
    viewableItems: ViewToken<T>[]
    changed: ViewToken<T>[]
}

export interface ItemLayout {
    length: number
    offset: number
    index: number
}

export interface NoiseParams {
    type: "perlin" | "simplex" | "voronoi" | "white"
    width: number
    height: number
    /** Frequency: higher is more detail. */
    scale?: number
    seed?: number
    /** 1-8 */
    octaves?: number
    /** Amplitude decay per octave, 0-1. */
    persistence?: number
}

export interface GradientParams {
    type: "linear" | "radial" | "angular"
    width: number
    height: number
    /** Degrees: the linear direction, or the angular offset. */
    angle?: number
    /** 0-1, default 0.5. */
    centerX?: number
    /** 0-1, default 0.5. */
    centerY?: number
    /** Ignored when `stops` is given. */
    startColor?: string
    /** Ignored when `stops` is given. */
    endColor?: string
    /** Flat [pos, r, g, b, a] x N, straight colours and sorted positions in
     *  0..1 (the native ABI's shape). Up to 16 stops. */
    stops?: number[]
}

export interface ShortcutHintItem {
    /** "Tab", "Cmd+Z" */
    shortcut: string
    label: string
}

export interface PressableStateCallbackType {
    pressed: boolean
    hovered: boolean
}

export type PressableStyle =
    | StyleProp<ViewStyle>
    | ((state: PressableStateCallbackType) => StyleProp<ViewStyle>)

export interface UseOverlayFocusOptions {
    // Call magerie.refreshHoverState() after focus changes.
    refreshHover?: boolean
    // False: capture and restore only, for overlays that focus themselves
    // (ContextMenu, in its measurement effect).
    selfFocus?: boolean
}

export interface MenuItem {
    label: string
    onSelect: () => void
    disabled?: boolean
    /** Platform-neutral words ("Cmd+Shift+I"); shown as ⇧⌘I on Mac,
     *  Ctrl+Shift+I on Windows. */
    shortcut?: string
    icon?: string  // magerie.icons name
    /** A colour square before the label (a material slot's swatch, "#rrggbb"). */
    swatch?: string
    checked?: boolean
    /** A toggle: picking it runs `onSelect` and flips its tick in place, and
     *  the menu stays open (a chooser's "Don't Ask Again"). */
    keepOpen?: boolean
}

export interface MenuSeparator {
    separator: true
}

/** Backed by a registered command: the shortcut fills in, and the action goes
 *  through command history. */
export interface CommandMenuItem {
    commandType: string
    /** Defaults to the command type. */
    label?: string
    payload?: Record<string, unknown>
    disabled?: boolean
    icon?: string
}

/** One press target in a menu's chip row. The caller draws it (a swatch, a
 *  letter in a colour, an icon); the row gives it the hover and the ring. */
export interface MenuChip {
    content: ReactNode
    /** Ringed: the value the selection has now. */
    selected?: boolean
    /** Starts a group: a wider gap before it (B I U, then alignment). */
    groupStart?: boolean
    testID?: string
    onSelect: () => void
}

/** A row of chips. Choosing one closes the menu, as an item does. `more`
 *  adds a trailing "…" (a fuller chooser, opened after the menu closes). */
export interface ChipsMenuItem {
    chips: MenuChip[]
    more?: () => void
    testID?: string
}

/** A row that opens a second list beside the menu, on hover, a press, Enter
 *  or the right arrow. Its items close the whole menu. */
export interface SubmenuMenuItem {
    label: string
    submenu: MenuItem[]
    /** As MenuItem's. */
    swatch?: string
    disabled?: boolean
}

export type MenuItemOrSeparator = MenuItem | MenuSeparator | CommandMenuItem | StepperMenuItem | ChipsMenuItem | SubmenuMenuItem

export interface ContextMenuPosition {
    x: number
    y: number
}

/** SearchField: a magnifier, the text and a clear (X) while it has text. */
export interface SearchFieldProps {
    /** The text input's; the X is `${testID}-clear`. */
    testID: string
    value: string
    onChangeText: (text: string) => void
    placeholder?: string
    /** Keys the field does not take itself (Escape on an empty field). */
    onKeyDown?: TextInputProps["onKeyDown"]
    autoFocus?: boolean
    fontSize?: number
    fontWeight?: TextInputStyle["fontWeight"]
    /** The row's height; default sizing.controlHeight. */
    height?: number
    /** Default iconSizeSm (14). */
    iconSize?: number
    /** Icon to text, and text to the X; default spacing.xs (the icon-to-label gap). */
    gap?: number
    textColor?: string
    placeholderColor?: string
    /** The magnifier and the X; default the placeholder's colour. */
    iconColor?: string
}

export interface TextInputStyle {
    width?: number
    height?: number
    flex?: number
    flexGrow?: number
    flexShrink?: number
    margin?: number
    marginTop?: number
    marginRight?: number
    marginBottom?: number
    marginLeft?: number
    fontSize?: number
    fontFamily?: string
    fontWeight?: "thin" | "light" | "normal" | "medium" | "semibold" | "bold" | "black" | number
    fontStyle?: "normal" | "italic"
    letterSpacing?: number
    /** 0 = from font metrics. Also sets the single-line caret height. */
    lineHeight?: number
    /** Single-line only; overflowing text falls back to left-aligned scroll. */
    textAlign?: "left" | "center" | "right"
    color?: string
    /** @deprecated Use `color`. */
    textColor?: string
    placeholderColor?: string
    cursorColor?: string
    selectionColor?: string
    backgroundColor?: string
    focusedBorderColor?: string
    borderRadius?: number
    paddingHorizontal?: number
    paddingVertical?: number
    /** Multiline auto-sizing. */
    minHeight?: number
    /** Multiline scrolls beyond it. */
    maxHeight?: number
}
