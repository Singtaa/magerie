// react-reconciler host config: how React creates, updates and removes
// native Magerie elements.

import type { HostConfig } from "react-reconciler"
import type { Element, BoxElement, TextElement, TextInputElement, PathElement, ImageElement, IconElement, GridElement, RulerElement, KeyBandElement, KeyBandAction, PixelGridElement, TerminalElement, SpreadsheetElement, MeshViewElement, MeshViewAction, MeshCamera, MeshSnap, MeshSymmetry, MeshSoftSelect, MeshWeightBrush, MeshOrientation, MeshViewPlane, TextStyleRange, MeshShading, MeshLight, MeshControlSpec, MeshControlGroup } from "../magerie"
import type { ViewStyle, TextStyle, PathStyle, ImageStyle, ImageResizeMode, StyleProp, FontWeight, TextTransform, ScrollEvent } from "../styles"
import { flattenStyle, resolveColor } from "../styles"
import { resolveFontWeight, resolveResizeMode } from "./enumResolvers"
import { applyViewStyle, applyTextStyle, applyPathStyle, applyImageStyle, applyIconStyle, applyGridStyle, applyTerminalStyle } from "./styleApply"

// Type Definitions

type Type = "magerie-box" | "magerie-label" | "magerie-text-input" | "magerie-path" | "magerie-image" | "magerie-icon" | "magerie-grid" | "magerie-ruler" | "magerie-keyband" | "magerie-pixel-grid" | "magerie-terminal" | "magerie-spreadsheet" | "magerie-mesh-view"
type Props = Record<string, unknown>
type Container = Element
type Instance = Element
type TextInstance = TextElement
type SuspenseInstance = never
type HydratableInstance = never
type PublicInstance = Element
type HostContext = null
type UpdatePayload = Props
type ChildSet = never
type TimeoutHandle = number
type NoTimeout = -1

// Text Transform Helper

function applyTextTransform(text: string, transform: TextTransform): string {
    switch (transform) {
        case "uppercase": return text.toUpperCase()
        case "lowercase": return text.toLowerCase()
        case "capitalize": return text.replace(/\b\w/g, c => c.toUpperCase())
        default: return text
    }
}

// Commit-scope layout dirty tracking

/**
 * Layout-affecting style keys. A commit that creates or moves elements, or
 * CHANGES one of these, makes resetAfterCommit call markLayoutDirty() once.
 * Any other visible change (color, opacity, transform, an image) calls
 * markRenderDirty() instead: the frame redraws without a Yoga pass (#760
 * phase 1). A layout change that reaches Yoga another way (a text that
 * re-measures, a key missing here) dirties the Yoga tree, which the App's
 * layout phase checks on its own.
 */
const LAYOUT_KEYS = new Set([
    "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "marginHorizontal", "marginVertical",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "paddingHorizontal", "paddingVertical",
    "position", "top", "left", "right", "bottom",
    "flex", "flexGrow", "flexShrink", "flexBasis",
    "flexDirection", "justifyContent", "alignItems", "alignSelf", "flexWrap",
    "gap", "display",
])

let pendingLayoutDirty = false
let pendingRenderDirty = false

function markCommitLayoutDirty(): void {
    pendingLayoutDirty = true
}

function markCommitRenderDirty(): void {
    pendingRenderDirty = true
}

/** A style as one flat object for the layout comparison: a plain style object
 *  as is (no copy, the common case), an array style resolved last-wins with an
 *  `undefined` entry not overriding, layout keys only. Null for no style. */
function layoutView(style: unknown): Record<string, unknown> | null {
    if (!style || typeof style !== "object") return null
    if (!Array.isArray(style)) return style as Record<string, unknown>
    const out: Record<string, unknown> = {}
    collectLayoutKeys(style, out)
    return out
}

function collectLayoutKeys(style: unknown, out: Record<string, unknown>): void {
    if (!style || typeof style !== "object") return
    if (Array.isArray(style)) {
        for (const part of style) collectLayoutKeys(part, out)
        return
    }
    const s = style as Record<string, unknown>
    for (const key in s) {
        if (LAYOUT_KEYS.has(key) && s[key] !== undefined) out[key] = s[key]
    }
}

/** True when the two styles differ in a layout key's value. Walks the keys
 *  each style holds (a handful), not all of LAYOUT_KEYS: this runs for every
 *  element a commit updates with a style, and the full walk was a fifth of the
 *  JS of one graph action on a 160-node board (#793). */
export function layoutKeysChanged(oldStyle: unknown, newStyle: unknown): boolean {
    const a = layoutView(oldStyle)
    const b = layoutView(newStyle)
    if (a === b) return false
    if (a) {
        for (const key in a) {
            if (LAYOUT_KEYS.has(key) && a[key] !== b?.[key]) return true
        }
    }
    if (b) {
        for (const key in b) {
            if (LAYOUT_KEYS.has(key) && b[key] !== a?.[key]) return true
        }
    }
    return false
}

function payloadMightAffectLayout(payload: Props, oldProps: Props, newProps: Props): boolean {
    // Inline style literals are new objects every render: compare what layout
    // reads, not the object.
    if ("style" in payload && layoutKeysChanged(oldProps.style, newProps.style)) return true
    // Text and font changes re-measure under Yoga.
    if ("text" in payload) return true
    if ("fontFamily" in payload || "fontSize" in payload || "fontWeight" in payload) return true
    return false
}

/** False for a payload of event handlers and test ids only: nothing to draw. */
function payloadMightAffectPaint(payload: Props): boolean {
    for (const key in payload) {
        if (key === "testID" || key === "children") continue
        if (key.length > 2 && key.startsWith("on") && key[2] >= "A" && key[2] <= "Z") continue
        return true
    }
    return false
}

// Event priority (for a future concurrent root) — #379

// react-reconciler/constants (0.29.x), hardcoded to avoid a subpath import.
const DiscreteEventPriority = 1
const ContinuousEventPriority = 4
const DefaultEventPriority = 16

// getCurrentEventPriority reports the priority of the event being
// dispatched, so a concurrent root keeps discrete input (click, key) ahead of
// continuous input (pointermove, scroll). Inert under the current LegacyRoot.
let currentEventPriority = DefaultEventPriority

function withEventPriority<T>(priority: number, fn: () => T): T {
    const prev = currentEventPriority
    currentEventPriority = priority
    try {
        return fn()
    } finally {
        currentEventPriority = prev
    }
}

// Runs a handler at the given priority, forwarding every argument (scroll and
// magnify pass several) and the return value: onScroll's `return false`
// decline must reach the native binding. Null for no handler.
function wrapEventPriority(
    handler: ((...args: unknown[]) => unknown) | undefined | null,
    priority: number
): ((...args: unknown[]) => unknown) | null {
    if (!handler) return null
    return (...args: unknown[]) => withEventPriority(priority, () => handler(...args))
}

// Commits since launch (#784). The input dispatch runner (renderer.ts) reads
// it around each native dispatch to count that dispatch's renders; tests read
// it through getCommitCount() to pin one render per dispatch.
let commitCount = 0
export function getCommitCount(): number {
    return commitCount
}

// Host elements updated since launch (#793): one per commitUpdate, i.e. per
// element a commit re-rendered with a changed prop. A test reads it around a
// graph change to pin that unchanged node cards did not re-render.
let commitUpdateCount = 0
export function getCommitUpdateCount(): number {
    return commitUpdateCount
}

// Pointer handler refs (prevents closure alloc per handler swap)

/**
 * One wrapper closure per pointer-handler slot per element. The wrappers read
 * the latest JS handler from the refs in this WeakMap, so a handler swap in a
 * commit only sets `.current`: no new closure, no `setOn*` bridge call.
 */
interface PointerHandlerRefs {
    /** Installed on the native down slot only while onPointerDown is set
     *  (see applyProps). */
    down: (e: unknown) => void
    /** The same, for the native move-capture and down-capture slots. */
    moveCapture: (e: unknown) => void
    downCapture: (e: unknown) => void
    onPointerDown: { current: ((e: unknown) => void) | null }
    onPointerMove: { current: ((e: unknown) => void) | null }
    onPointerMoveCapture: { current: ((e: unknown) => void) | null }
    onPointerDownCapture: { current: ((e: unknown) => void) | null }
    onPointerUp: { current: ((e: unknown) => void) | null }
    onPointerEnter: { current: ((e: unknown) => void) | null }
    onPointerLeave: { current: ((e: unknown) => void) | null }
    onLostPointerCapture: { current: ((e: unknown) => void) | null }
}

const pointerHandlerRefs = new WeakMap<Element, PointerHandlerRefs>()

function installPointerHandlerWrappers(element: Element): PointerHandlerRefs {
    const refs: PointerHandlerRefs = {
        down: () => {},
        moveCapture: () => {},
        downCapture: () => {},
        onPointerDown: { current: null },
        onPointerMove: { current: null },
        onPointerMoveCapture: { current: null },
        onPointerDownCapture: { current: null },
        onPointerUp: { current: null },
        onPointerEnter: { current: null },
        onPointerLeave: { current: null },
        onLostPointerCapture: { current: null },
    }
    pointerHandlerRefs.set(element, refs)

    // currentTarget is set here so capture handlers downstream work; the
    // handler is read from the ref at invoke time.
    //
    // down/move/up can be spike-timed. A native dispatch runs in one React
    // batch (#784: App::RunInputDispatch -> renderer.ts), so this times the
    // handler's own JS; the dispatch's single render lands after the last
    // handler, still inside the native call (MAGERIE_INPUT_STATS counts those
    // commits per dispatch kind). Healthy handlers are well under 1ms.
    //
    // Off by default: it would log at every gesture start and end. Turn it on
    // from the JS console to diagnose pointer-dispatch hitches:
    //     magerie.__debugPointerSpikes = true   // log dispatches >= 5ms
    //     magerie.__debugPointerSpikes = 16     // or a custom ms threshold
    // Off, it takes no Date.now(): no cost on the hot path.
    const POINTER_SPIKE_MS = 5
    const pointerSpikeThreshold = (): number => {
        const flag = typeof magerie !== "undefined"
            ? (magerie as { __debugPointerSpikes?: boolean | number }).__debugPointerSpikes
            : undefined
        if (!flag) return Infinity
        return typeof flag === "number" ? flag : POINTER_SPIKE_MS
    }
    const invokeTimed = (kind: string, h: (e: unknown) => void, e: unknown) => {
        const threshold = pointerSpikeThreshold()
        if (threshold === Infinity) { h(e); return }
        const t0 = Date.now()
        h(e)
        const ms = Date.now() - t0
        if (ms >= threshold) {
            const id = element.getTestId?.() || "(no testID)"
            console.log(`[POINTER-SPIKE] ${kind}=${ms}ms element=${id}`)
        }
    }
    // down/up are discrete input; move/enter/leave are continuous. Priority is
    // inert under LegacyRoot but lets a future concurrent root deprioritize a
    // pointermove storm in favor of a click (#379).
    refs.down = (e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerDown.current
        if (h) withEventPriority(DiscreteEventPriority, () => invokeTimed("down", h, e))
    }
    element.setOnPointerMove((e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerMove.current
        if (h) withEventPriority(ContinuousEventPriority, () => invokeTimed("move", h, e))
    })
    refs.moveCapture = (e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerMoveCapture.current
        if (h) withEventPriority(ContinuousEventPriority, () => invokeTimed("moveCapture", h, e))
    }
    refs.downCapture = (e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerDownCapture.current
        if (h) withEventPriority(DiscreteEventPriority, () => invokeTimed("downCapture", h, e))
    }
    element.setOnPointerUp((e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerUp.current
        if (h) withEventPriority(DiscreteEventPriority, () => invokeTimed("up", h, e))
    })
    element.setOnPointerEnter((e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerEnter.current
        if (h) withEventPriority(ContinuousEventPriority, () => h(e))
    })
    element.setOnPointerLeave((e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        const h = refs.onPointerLeave.current
        if (h) withEventPriority(ContinuousEventPriority, () => h(e))
    })
    element.setOnLostPointerCapture((e: unknown) => {
        (e as Record<string, unknown>).currentTarget = element
        refs.onLostPointerCapture.current?.(e)
    })

    return refs
}

// Props Application

function applyProps(element: Element, props: Props, type: Type): void {
    const isBox = type === "magerie-box"
    const isLabel = type === "magerie-label"
    const isTextInput = type === "magerie-text-input"
    const isPath = type === "magerie-path"
    const isImage = type === "magerie-image"
    const isIcon = type === "magerie-icon"
    const isGrid = type === "magerie-grid"
    const isRuler = type === "magerie-ruler"
    const isKeyBand = type === "magerie-keyband"
    const isPixelGrid = type === "magerie-pixel-grid"
    const isTerminal = type === "magerie-terminal"
    const isSpreadsheet = type === "magerie-spreadsheet"
    const isMeshView = type === "magerie-mesh-view"

    // First, so a style warning can name the element.
    if ("testID" in props) {
        element.setTestId((props.testID as string) ?? "")
    } else if ("testId" in props) {
        // testId (lowercase d) is a common typo the engine ignores: warn now,
        // not with a confusing missing-testID failure later.
        const value = (props as { testId?: unknown }).testId
        const label = typeof value === "string" ? `"${value}"` : "(non-string)"
        console.warn(
            `Magerie reconciler: prop \`testId\` ${label} is ignored - use \`testID\` (capital ID).`
        )
    }

    // A removed style applies {}, so every key resets.
    if ("style" in props) {
        if (isBox) {
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<ViewStyle>) : {}
            if (style) applyViewStyle(element as BoxElement, style)
        } else if (isLabel) {
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<TextStyle>) : {}
            if (style) applyTextStyle(element as TextElement, style)
        } else if (isPath) {
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<PathStyle>) : {}
            if (style) applyPathStyle(element as PathElement, style)
        } else if (isImage) {
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<ImageStyle>) : {}
            if (style) applyImageStyle(element as ImageElement, style)
        } else if (isIcon) {
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<ViewStyle>) : {}
            if (style) applyIconStyle(element, style)
        } else if (isGrid || isRuler || isKeyBand || isPixelGrid) {
            // The ruler and pixel grid take the grid's layout subset: none
            // has a box.
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<ViewStyle>) : {}
            if (style) applyGridStyle(element, style)
        } else if (isTerminal || isSpreadsheet || isMeshView) {
            // The spreadsheet and the 3D viewport take the terminal's layout
            // subset: each is natively painted with no box.
            const style = props.style !== undefined ? flattenStyle(props.style as StyleProp<ViewStyle>) : {}
            if (style) applyTerminalStyle(element, style)
        }
    }

    if (isLabel && "segments" in props && props.segments !== undefined && props.segments !== null) {
        // textTransform is JS-only: applied before native sees the text.
        const style = props.style ? flattenStyle(props.style as StyleProp<TextStyle>) : undefined
        const textTransform = style?.textTransform
        let segments = props.segments as Array<{ text: string; r: number; g: number; b: number; a: number; fontWeight?: number; fontSize?: number; fontStyle?: number; bgR?: number; bgG?: number; bgB?: number; bgA?: number; bgRadius?: number; bgPaddingX?: number; bgPaddingY?: number; bgEdge?: number }>
        if (textTransform && textTransform !== "none") {
            segments = segments.map(s => ({ ...s, text: applyTextTransform(s.text, textTransform) }))
        }
        (element as TextElement).setSegments(segments)
    } else if (isLabel && "text" in props) {
        let text = (props.text as string) ?? ""
        const style = props.style ? flattenStyle(props.style as StyleProp<TextStyle>) : undefined
        const textTransform = style?.textTransform
        if (textTransform && textTransform !== "none") {
            text = applyTextTransform(text, textTransform)
        }
        (element as TextElement).setText(text)
    }
    if (isLabel && "selectable" in props) {
        (element as TextElement).setSelectable((props.selectable as boolean) ?? false)
    }

    // <Text numberOfLines> is a top-level prop, as in React Native, but the
    // style path reads only style.numberOfLines: without this the prop is
    // dropped and the text wraps freely.
    if (isLabel && "numberOfLines" in props && props.numberOfLines !== undefined) {
        (element as TextElement).setNumberOfLines(props.numberOfLines as number)
    }

    if (isPath && "d" in props) {
        (element as PathElement).setPath((props.d as string) ?? "")
    }

    // TerminalElement (#561): session binding + cell font size + focus
    // notifications (the Terminal node toggles keybinding suppression).
    if (isTerminal) {
        const term = element as TerminalElement
        if ("sessionId" in props) {
            term.setSessionId((props.sessionId as string) ?? "")
        }
        if ("fontSize" in props && props.fontSize !== undefined) {
            term.setFontSize(props.fontSize as number)
        }
        if ("onFocus" in props) {
            term.setOnFocus((props.onFocus as (() => void)) ?? null)
        }
        if ("onBlur" in props) {
            term.setOnBlur((props.onBlur as (() => void)) ?? null)
        }
    }

    // SpreadsheetElement (#1088): which workbook it shows, its text size and
    // its theme colours. The selection and scroll live in the workbook.
    if (isSpreadsheet) {
        const sheet = element as SpreadsheetElement
        if ("sheetId" in props) sheet.setSheetId((props.sheetId as string) ?? "")
        if (props.fontSize !== undefined) sheet.setFontSize(props.fontSize as number)
        if ("onFocus" in props) sheet.setOnFocus((props.onFocus as (() => void)) ?? null)
        if ("onBlur" in props) sheet.setOnBlur((props.onBlur as (() => void)) ?? null)
        const colors: Array<[string, (c: NonNullable<ReturnType<typeof resolveColor>>) => void]> = [
            ["backgroundColor", c => sheet.setBackgroundColor(c)],
            ["textColor", c => sheet.setTextColor(c)],
            ["gridColor", c => sheet.setGridColor(c)],
            ["headerColor", c => sheet.setHeaderColor(c)],
            ["headerTextColor", c => sheet.setHeaderTextColor(c)],
            ["accentColor", c => sheet.setAccentColor(c)],
        ]
        for (const [key, set] of colors) {
            if (!(key in props)) continue
            const c = resolveColor(props[key] as string)
            if (c) set(c)
        }
    }

    // MeshViewElement: the 3D editor's viewport (mesh-editor/). The camera
    // prop is read once per change of object; the viewport owns it after.
    if (isMeshView) {
        const view = element as MeshViewElement
        if ("meshId" in props) view.setMeshId((props.meshId as string) ?? "")
        // Before the camera: a new scene resets the camera, so a camera given with it is kept.
        if ("sceneId" in props) view.setSceneId((props.sceneId as string) ?? "")
        if ("mode" in props) view.setMode((props.mode as string) ?? "object")
        if ("tool" in props) view.setTool((props.tool as string) ?? "select")
        if ("paintMode" in props) view.setPaintMode(props.paintMode === true)
        if ("xray" in props) view.setXray(props.xray === true)
        if ("snap" in props) view.setSnap((props.snap as MeshSnap) ?? "none")
        if ("symmetry" in props) view.setSymmetry((props.symmetry as MeshSymmetry) ?? "none")
        if ("skeleton" in props) view.setSkeleton((props.skeleton as string) ?? "")
        if ("jointTool" in props) view.setJointTool(props.jointTool === true)
        if ("skeletonNode" in props) view.setSkeletonNode((props.skeletonNode as string) ?? "")
        if ("controlDefaults" in props) view.setControlDefaults((props.controlDefaults as MeshControlSpec[] | undefined) ?? [])
        if ("hiddenGroups" in props) view.setHiddenGroups((props.hiddenGroups as MeshControlGroup[] | undefined) ?? [])
        if ("overlaySize" in props) view.setOverlaySize(props.overlaySize === "screen" ? "screen" : "world")
        if ("overlayScale" in props) view.setOverlayScale(typeof props.overlayScale === "number" ? props.overlayScale : 1)
        if ("frameInsets" in props) {
            const insets = props.frameInsets as { top: number; bottom: number } | undefined
            view.setFrameInsets(insets?.top ?? 0, insets?.bottom ?? 0)
        }
        if ("posing" in props) view.setPosing(props.posing === true)
        if ("showJoints" in props) view.setShowJoints(props.showJoints === true)
        if ("weightBrush" in props) view.setWeightBrush((props.weightBrush as MeshWeightBrush | undefined) ?? { on: false, mode: "add", radius: 40, strength: 0.5, value: 1 })
        if ("softSelect" in props) view.setSoftSelect((props.softSelect as MeshSoftSelect | undefined) ?? { on: false, radius: 0.5, falloff: "smooth", connected: false })
        if ("orientation" in props) view.setOrientation((props.orientation as MeshOrientation) ?? "global")
        if ("grid" in props) view.setGrid(props.grid !== false)
        if ("bare" in props) view.setBare(props.bare === true)
        if ("uvView" in props) view.setUVView(props.uvView === true)
        if ("uvSlots" in props) view.setUVSlots((props.uvSlots as number[] | undefined) ?? null)
        if ("meshRevision" in props) view.setMeshRevision((props.meshRevision as number) ?? 0)
        if ("camera" in props && props.camera) view.setCamera(props.camera as Partial<MeshCamera>)
        if ("marks" in props) view.setMarks((props.marks as number[] | undefined) ?? [])
        if ("keptMarks" in props) view.setKeptMarks((props.keptMarks as number[] | undefined) ?? [])
        if ("planes" in props) view.setPlanes((props.planes as MeshViewPlane[] | undefined) ?? [])
        if ("albedo" in props) view.setAlbedo((props.albedo as string | undefined) ?? null)
        if ("slotAlbedos" in props) view.setSlotAlbedos(((props.slotAlbedos as Array<string | undefined> | undefined) ?? []).map(t => t ?? null))
        if ("slotGlows" in props) view.setSlotGlows(((props.slotGlows as Array<string | undefined> | undefined) ?? []).map(t => t ?? null))
        if ("liveCanvas" in props) view.setLiveCanvas((props.liveCanvas as string | null | undefined) ?? null)
        if ("shading" in props) view.setShading((props.shading as MeshShading | undefined) ?? "lit")
        if ("pixels" in props) view.setPixels(props.pixels === true)
        if ("light" in props) view.setLight((props.light as MeshLight | undefined) ?? null)
        if ("sceneSelection" in props) view.setSceneSelection((props.sceneSelection as number[] | undefined) ?? [])
        if ("onAction" in props) view.setOnAction((props.onAction as ((a: MeshViewAction) => void)) ?? null)
    }

    // GridElement: dimensional + color props (non-style, because they describe
    // grid content rather than the element's box).
    if (isGrid) {
        const grid = element as GridElement
        if ("baseSpacing" in props && props.baseSpacing !== undefined) {
            grid.setBaseSpacing(props.baseSpacing as number)
        }
        if ("majorEvery" in props && props.majorEvery !== undefined) {
            grid.setMajorEvery(props.majorEvery as number)
        }
        if ("minorColor" in props) {
            const c = resolveColor(props.minorColor as string)
            if (c) grid.setMinorColor(c)
        }
        if ("majorColor" in props) {
            const c = resolveColor(props.majorColor as string)
            if (c) grid.setMajorColor(c)
        }
        if ("strokeWidthPx" in props && props.strokeWidthPx !== undefined) {
            grid.setStrokeWidthPx(props.strokeWidthPx as number)
        }
        if ("minScreenSpacing" in props && props.minScreenSpacing !== undefined) {
            grid.setMinScreenSpacing(props.minScreenSpacing as number)
        }
    }

    if (isPixelGrid) {
        const grid = element as PixelGridElement
        if ("color" in props) {
            const c = resolveColor(props.color as string)
            if (c) grid.setColor(c)
        }
        if (props.minScale !== undefined) grid.setMinScale(props.minScale as number)
        if (props.strokeWidthPx !== undefined) grid.setStrokeWidthPx(props.strokeWidthPx as number)
    }

    // KeyBandElement: the shared timeline's keys (js/src/timeline). Each
    // row's key arrays go through the element's setKeys from the component.
    if (isKeyBand) {
        const band = element as KeyBandElement
        if (props.rows) band.setRows(props.rows as Parameters<KeyBandElement["setRows"]>[0])
        if (props.view) {
            const [first, last, playhead] = props.view as [number, number, number]
            band.setView(first, last, playhead)
        }
        if (props.viewIds) {
            const [first, last, playhead] = props.viewIds as [number, number, number]
            band.setViewIds(first, last, playhead)
        }
        if (props.rowLayout) {
            const [h, scroll, padX] = props.rowLayout as [number, number, number]
            band.setRowLayout(h, scroll, padX)
        }
        if (props.colors) {
            const c = (props.colors as string[]).map(v => resolveColor(v))
            if (c.every(Boolean)) band.setColors(c[0]!, c[1]!, c[2]!, c[3]!, c[4]!, c[5]!, c[6]!)
        }
        if ("onAction" in props) band.setOnAction((props.onAction as ((a: KeyBandAction) => void)) ?? null)
    }

    // RulerElement: what it draws and where the view is; see components/Ruler.
    if (isRuler) {
        const ruler = element as RulerElement
        if ("vertical" in props) ruler.setVertical(!!props.vertical)
        if (props.viewportIds) {
            const [x, y, s] = props.viewportIds as [number, number, number]
            ruler.setViewportIds(x, y, s)
        }
        if (props.boardOffset) {
            const [x, y] = props.boardOffset as [number, number]
            ruler.setBoardOffset(x, y)
        }
        if ("origin" in props) ruler.setOrigin((props.origin as number) ?? 0)
        if (props.highlight) {
            const [from, to] = props.highlight as [number, number]
            ruler.setHighlight(from, to)
        }
        // One tuple each: an update carries only the props that changed.
        if (props.colors) {
            const [tick, label, band] = (props.colors as [string, string, string]).map(c => resolveColor(c))
            if (tick && label && band) ruler.setColors(tick, label, band)
        }
        if (props.font) {
            const [size, family] = props.font as [number, string]
            ruler.setFont(size, family)
        }
    }

    if (isImage) {
        const imageElement = element as ImageElement
        if ("source" in props) {
            imageElement.setSource((props.source as string) ?? "")
        }
        if (props.noise !== undefined) {
            const noise = props.noise as {
                type: "perlin" | "simplex" | "voronoi" | "white"
                width: number
                height: number
                scale?: number
                seed?: number
                octaves?: number
                persistence?: number
            }
            const noiseTypeMap = { perlin: 0, simplex: 1, voronoi: 2, white: 3 }
            const noiseType = noiseTypeMap[noise.type] ?? 0
            imageElement.generateNoise(
                noise.width,
                noise.height,
                noiseType,
                noise.scale ?? 4,
                noise.seed ?? 0,
                noise.octaves ?? 4,
                noise.persistence ?? 0.5
            )
        }
        if (props.gradient !== undefined) {
            const gradient = props.gradient as {
                type: "linear" | "radial" | "angular"
                width: number
                height: number
                angle?: number
                centerX?: number
                centerY?: number
                startColor?: string
                endColor?: string
                stops?: number[]
            }
            const gradientTypeMap = { linear: 0, radial: 1, angular: 2 }
            const gradientType = gradientTypeMap[gradient.type] ?? 0
            const angleRadians = ((gradient.angle ?? 0) * Math.PI) / 180
            // Multi-stop native ABI (#575): a flat [pos, r, g, b, a, ...]
            // array. `stops` passes straight through (#639 A4); startColor and
            // endColor build the two-stop case.
            let stops: number[] | undefined
            if (gradient.stops && gradient.stops.length >= 5) {
                stops = gradient.stops
            } else {
                const startColor = resolveColor(gradient.startColor ?? "")
                const endColor = resolveColor(gradient.endColor ?? "")
                if (startColor && endColor) {
                    stops = [0, startColor.r, startColor.g, startColor.b, startColor.a,
                             1, endColor.r, endColor.g, endColor.b, endColor.a]
                }
            }
            if (stops) {
                imageElement.generateGradient(
                    gradient.width,
                    gradient.height,
                    gradientType,
                    angleRadians,
                    gradient.centerX ?? 0.5,
                    gradient.centerY ?? 0.5,
                    stops
                )
            }
        }
        if ("transparencyChecker" in props) {
            // Absent clears it (a removed prop arrives as undefined).
            const tc = props.transparencyChecker as {
                cellSize: number
                lightColor: { r: number; g: number; b: number; a: number }
                darkColor: { r: number; g: number; b: number; a: number }
            } | undefined
            if (tc && tc.cellSize > 0) imageElement.setTransparencyChecker(tc.cellSize, tc.lightColor, tc.darkColor)
            else imageElement.setTransparencyChecker(0)
        }
        if ("textureId" in props) {
            imageElement.setTextureId((props.textureId as string) ?? "")
        }
        if ("resizeMode" in props) {
            if (props.resizeMode !== undefined) {
                const mode = resolveResizeMode(props.resizeMode as ImageResizeMode)
                if (mode !== undefined) imageElement.setResizeMode(mode)
            } else {
                imageElement.setResizeMode(magerie.ImageResizeMode.Cover)
            }
        }
    }

    if (isIcon) {
        const iconElement = element as IconElement
        if ("name" in props) {
            iconElement.setName((props.name as string) ?? "")
        }
        if ("color" in props) {
            if (props.color !== undefined && props.color !== null) {
                const color = resolveColor(props.color as string)
                if (color) iconElement.setColor(color)
            } else {
                // Removed: back to the default white.
                iconElement.setColor({ r: 1, g: 1, b: 1, a: 1 })
            }
        }
        if ("size" in props) {
            iconElement.setSize((props.size as number) ?? 16)
        }
        if ("accessibilityLabel" in props) {
            iconElement.setAccessibilityLabel((props.accessibilityLabel as string) ?? "")
        }
        if ("shadow" in props) {
            const shadow = props.shadow as { offsetX: number; offsetY: number; color: string } | undefined
            if (shadow) {
                const color = resolveColor(shadow.color)
                if (color) iconElement.setShadow(shadow.offsetX, shadow.offsetY, color)
            } else {
                iconElement.clearShadow()
            }
        }
    }

    if (isTextInput) {
        const textInput = element as TextInputElement
        // setTextSilent, not setText: a controlled value update is
        // programmatic, and setText would fire onChangeText, which must fire
        // only for user input (native HandleKeyDown -> NotifyChange).
        if ("value" in props) textInput.setTextSilent((props.value as string) ?? "")
        if ("placeholder" in props) textInput.setPlaceholder((props.placeholder as string) ?? "")
        if ("fontSize" in props) textInput.setFontSize((props.fontSize as number) ?? 14)
        if ("fontFamily" in props) textInput.setFontFamily((props.fontFamily as string) ?? "")
        if ("fontStyle" in props) {
            const fs = props.fontStyle as "normal" | "italic" | undefined
            textInput.setFontStyle(fs === "italic" ? 1 : 0)
        }
        if ("letterSpacing" in props) textInput.setLetterSpacing((props.letterSpacing as number) ?? 0)
        if ("lineHeight" in props) textInput.setLineHeight((props.lineHeight as number) ?? 0)
        if ("textAlign" in props) textInput.setTextAlign((props.textAlign as "left" | "center" | "right" | undefined) ?? "left")
        if ("fontWeight" in props) {
            const fontWeight = resolveFontWeight(props.fontWeight as FontWeight | undefined)
            textInput.setFontWeight(fontWeight ?? magerie.FontWeight.Regular)
        }
        if ("textColor" in props) {
            const textColor = resolveColor(props.textColor as string | undefined)
            if (textColor) textInput.setTextColor(textColor)
            else textInput.setTextColor(magerie.Color.white())
        }
        if ("placeholderColor" in props) {
            const placeholderColor = resolveColor(props.placeholderColor as string | undefined)
            if (placeholderColor) textInput.setPlaceholderColor(placeholderColor)
            else textInput.setPlaceholderColor(magerie.Color.fromRGBA(128, 128, 128, 255))
        }
        if ("cursorColor" in props) {
            const cursorColor = resolveColor(props.cursorColor as string | undefined)
            if (cursorColor) textInput.setCursorColor(cursorColor)
            else textInput.setCursorColor(magerie.Color.white())
        }
        if ("selectionColor" in props) {
            const selectionColor = resolveColor(props.selectionColor as string | undefined)
            if (selectionColor) textInput.setSelectionColor(selectionColor)
            else textInput.setSelectionColor(magerie.Color.fromRGBA(0, 100, 255, 128))
        }
        if ("inputBackgroundColor" in props) {
            const bgColor = resolveColor(props.inputBackgroundColor as string | undefined)
            if (bgColor) textInput.setInputBackgroundColor(bgColor)
            else textInput.setInputBackgroundColor(magerie.Color.fromRGBA(0, 0, 0, 0))
        }
        if ("focusedBorderColor" in props) {
            const focusedBorderColor = resolveColor(props.focusedBorderColor as string | undefined)
            if (focusedBorderColor) textInput.setFocusedBorderColor(focusedBorderColor)
            else textInput.setFocusedBorderColor(magerie.Color.fromRGBA(0, 0, 0, 0))
        }
        if ("borderRadius" in props) textInput.setInputBorderRadius((props.borderRadius as number) ?? 0)
        if ("paddingHorizontal" in props || "paddingVertical" in props) {
            textInput.setInputPadding(
                (props.paddingHorizontal as number) ?? 0,
                (props.paddingVertical as number) ?? 0
            )
        }
        if ("focused" in props) textInput.setFocused((props.focused as boolean) ?? false)
        if ("cursorVisible" in props) textInput.setCursorVisible((props.cursorVisible as boolean) ?? true)
        if ("secureTextEntry" in props) textInput.setSecureTextEntry((props.secureTextEntry as boolean) ?? false)
        if ("multiline" in props) textInput.setMultiline((props.multiline as boolean) ?? false)
        if ("newlineOnAltEnter" in props) textInput.setNewlineOnAltEnter((props.newlineOnAltEnter as boolean) ?? false)
        if ("showLineNumbers" in props) textInput.setShowLineNumbers((props.showLineNumbers as boolean) ?? false)
        if ("styleRanges" in props) textInput.setStyleRanges((props.styleRanges as TextStyleRange[]) ?? [])
        if ("rendererMode" in props) textInput.setRendererMode((props.rendererMode as boolean) ?? false)

        if ("width" in props) textInput.setWidth((props.width as number) ?? 0)
        if ("height" in props) textInput.setHeight((props.height as number) ?? 0)
        if ("minHeight" in props && props.minHeight !== undefined) textInput.setMinHeight(props.minHeight as number)
        if ("maxHeight" in props && props.maxHeight !== undefined) textInput.setMaxHeight(props.maxHeight as number)
        if ("flex" in props) textInput.setFlexGrow((props.flex as number) ?? 0)
        if ("flexGrow" in props) textInput.setFlexGrow((props.flexGrow as number) ?? 0)
        if ("flexShrink" in props) textInput.setFlexShrink((props.flexShrink as number) ?? 0)

        if ("margin" in props) textInput.setMargin(magerie.Edge.All, (props.margin as number) ?? 0)
        if ("marginTop" in props) textInput.setMargin(magerie.Edge.Top, (props.marginTop as number) ?? 0)
        if ("marginRight" in props) textInput.setMargin(magerie.Edge.Right, (props.marginRight as number) ?? 0)
        if ("marginBottom" in props) textInput.setMargin(magerie.Edge.Bottom, (props.marginBottom as number) ?? 0)
        if ("marginLeft" in props) textInput.setMargin(magerie.Edge.Left, (props.marginLeft as number) ?? 0)
        if ("marginHorizontal" in props) textInput.setMargin(magerie.Edge.Horizontal, (props.marginHorizontal as number) ?? 0)
        if ("marginVertical" in props) textInput.setMargin(magerie.Edge.Vertical, (props.marginVertical as number) ?? 0)

        if ("position" in props && props.position !== undefined) {
            const posValue = props.position === "absolute" ? magerie.Position.Absolute : magerie.Position.Relative
            textInput.setPosition(posValue)
        }
        if ("left" in props && props.left !== undefined) textInput.setPositionValue(magerie.Edge.Left, props.left as number)
        if ("top" in props && props.top !== undefined) textInput.setPositionValue(magerie.Edge.Top, props.top as number)
        if ("right" in props && props.right !== undefined) textInput.setPositionValue(magerie.Edge.Right, props.right as number)
        if ("bottom" in props && props.bottom !== undefined) textInput.setPositionValue(magerie.Edge.Bottom, props.bottom as number)

        // undefined clears the handler.
        if ("onChange" in props) {
            textInput.setOnChange(props.onChange as ((text: string) => void) ?? null)
        }
        if ("onFocus" in props) {
            textInput.setOnFocus(props.onFocus as (() => void) ?? null)
        }
        if ("onBlur" in props) {
            textInput.setOnBlur(props.onBlur as (() => void) ?? null)
        }
    }

    // onPress and onClick both set the click handler; undefined clears it.
    if ("onPress" in props) {
        element.setOnClick(props.onPress as (() => void) ?? null)
    }
    if ("onClick" in props) {
        element.setOnClick(props.onClick as (() => void) ?? null)
    }

    // Pointer wrappers install on an element's first handler: most elements
    // (labels, icons, backgrounds) never get one, and six setOn* bridge calls
    // each at mount added hundreds of ms to a populated scene's first render.
    let handlerRefs = pointerHandlerRefs.get(element)
    const ensureRefs = (): PointerHandlerRefs => handlerRefs ?? (handlerRefs = installPointerHandlerWrappers(element))
    if ("onPointerDown" in props) {
        if (props.onPointerDown !== undefined || handlerRefs) {
            const refs = ensureRefs()
            const next = (props.onPointerDown as ((e: unknown) => void) | undefined) ?? null
            // The native down slot holds the wrapper only while there is a
            // handler: native reads it as "this element takes a press"
            // (Element::HasClickHandler), what a press reaches first and so
            // where the brush ring shows (#912). An element with only hover
            // handlers takes none.
            if ((next === null) !== (refs.onPointerDown.current === null)) element.setOnPointerDown(next ? refs.down : null)
            refs.onPointerDown.current = next
        }
    }
    if ("onPointerMove" in props) {
        if (props.onPointerMove !== undefined || handlerRefs) {
            ensureRefs().onPointerMove.current = (props.onPointerMove as ((e: unknown) => void) | undefined) ?? null
        }
    }
    if ("onPointerMoveCapture" in props) {
        if (props.onPointerMoveCapture !== undefined || handlerRefs) {
            const refs = ensureRefs()
            const next = (props.onPointerMoveCapture as ((e: unknown) => void) | undefined) ?? null
            // Native walks every ancestor of a move's target for this slot:
            // it holds the wrapper only while there is a handler.
            if ((next === null) !== (refs.onPointerMoveCapture.current === null)) element.setOnPointerMoveCapture(next ? refs.moveCapture : null)
            refs.onPointerMoveCapture.current = next
        }
    }
    if ("onPointerDownCapture" in props) {
        if (props.onPointerDownCapture !== undefined || handlerRefs) {
            const refs = ensureRefs()
            const next = (props.onPointerDownCapture as ((e: unknown) => void) | undefined) ?? null
            if ((next === null) !== (refs.onPointerDownCapture.current === null)) element.setOnPointerDownCapture(next ? refs.downCapture : null)
            refs.onPointerDownCapture.current = next
        }
    }
    if ("onPointerUp" in props) {
        if (props.onPointerUp !== undefined || handlerRefs) {
            ensureRefs().onPointerUp.current = (props.onPointerUp as ((e: unknown) => void) | undefined) ?? null
        }
    }
    if ("onPointerEnter" in props) {
        if (props.onPointerEnter !== undefined || handlerRefs) {
            ensureRefs().onPointerEnter.current = (props.onPointerEnter as ((e: unknown) => void) | undefined) ?? null
        }
    }
    if ("onPointerLeave" in props) {
        if (props.onPointerLeave !== undefined || handlerRefs) {
            ensureRefs().onPointerLeave.current = (props.onPointerLeave as ((e: unknown) => void) | undefined) ?? null
        }
    }
    if ("onLostPointerCapture" in props) {
        if (props.onLostPointerCapture !== undefined || handlerRefs) {
            ensureRefs().onLostPointerCapture.current = (props.onLostPointerCapture as ((e: unknown) => void) | undefined) ?? null
        }
    }

    // Keyboard event handlers (discrete input; priority inert under LegacyRoot)
    if ("onKeyDown" in props) {
        element.setOnKeyDown(wrapEventPriority(props.onKeyDown as ((...a: unknown[]) => void) | undefined, DiscreteEventPriority))
    }
    if ("onKeyUp" in props) {
        element.setOnKeyUp(wrapEventPriority(props.onKeyUp as ((...a: unknown[]) => void) | undefined, DiscreteEventPriority))
    }

    // Scroll event handler (continuous input). The wrapper forwards the
    // handler's return value (the `false` = decline convention), so narrow the
    // generic wrapper type back to setOnScroll's declared signature.
    if ("onScroll" in props) {
        element.setOnScroll(wrapEventPriority(props.onScroll as ((...a: unknown[]) => void) | undefined, ContinuousEventPriority) as ((event: ScrollEvent) => void | boolean) | null)
    }

    // Magnify (pinch zoom) event handler (continuous input)
    if ("onMagnify" in props) {
        element.setOnMagnify(wrapEventPriority(props.onMagnify as ((...a: unknown[]) => void) | undefined, ContinuousEventPriority))
    }

    if ("scrollEnabled" in props) {
        element.setScrollEnabled((props.scrollEnabled as boolean) ?? false)
    }
    if ("contentSize" in props) {
        if (props.contentSize) {
            const size = props.contentSize as { width: number; height: number }
            element.setContentSize(size.width, size.height)
        } else {
            element.setContentSize(0, 0)
        }
    }

    if ("onLayout" in props) {
        element.setOnLayout(props.onLayout as ((event: unknown) => void) ?? null)
    }

    if ("focusable" in props) {
        element.setFocusable((props.focusable as boolean) ?? false)
    }

    // Window-drag regions for a custom titlebar.
    if ("windowDraggable" in props) {
        element.setWindowDraggable((props.windowDraggable as boolean) ?? false)
    }

    // SharedValue ids; -1 leaves a channel unbound.
    if ("sharedTransform" in props) {
        if (props.sharedTransform) {
            const st = props.sharedTransform as { translateX?: number; translateY?: number; scale?: number }
            element.setSharedTransform(
                st.translateX ?? -1,
                st.translateY ?? -1,
                st.scale ?? -1
            )
        } else {
            element.setSharedTransform(-1, -1, -1)
        }
    }

    // Skips offscreen children in the native render.
    if ("viewportCull" in props) {
        const margin = props.viewportCull as number | undefined
        if (margin !== undefined && margin >= 0) {
            element.setViewportCull(true, margin)
        } else {
            element.setViewportCull(false)
        }
    }

    // Pass-through wrappers inside a viewportCull container adopt its cull
    // bounds for their own children (zero-size grouping wrappers, e.g.
    // node-graph slot wrappers carrying a zIndex).
    if ("inheritViewportCull" in props) {
        element.setInheritViewportCull(!!props.inheritViewportCull)
    }

    // The subtree's text keeps its authored size whatever the OS text size
    // (#889): node-graph-world, so board text follows the board's zoom.
    if ("osTextScaleExempt" in props) {
        element.setOsTextScaleExempt(!!props.osTextScaleExempt)
    }

    // The subtree draws from a kept picture while nothing under it changed
    // (#1116): the board, so a clock tick elsewhere does not redraw it.
    if ("retainLayer" in props) {
        element.setRetainLayer(!!props.retainLayer)
    }

    // A disabled control (Pressable): its text is exempt from the contrast
    // audit, as WCAG exempts inactive controls (#922 H8).
    if ("inactive" in props) {
        element.setInactive(!!props.inactive)
    }
}

// Host Config

export const hostConfig: HostConfig<
    Type,
    Props,
    Container,
    Instance,
    TextInstance,
    SuspenseInstance,
    HydratableInstance,
    PublicInstance,
    HostContext,
    UpdatePayload,
    ChildSet,
    TimeoutHandle,
    NoTimeout
> = {
    // Required methods

    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,

    createInstance(type: Type, props: Props): Instance {
        let element: Element

        if (type === "magerie-box") {
            element = magerie.createBoxElement()
        } else if (type === "magerie-label") {
            element = magerie.createTextElement()
        } else if (type === "magerie-text-input") {
            element = magerie.createTextInputElement()
        } else if (type === "magerie-path") {
            element = magerie.createPathElement()
        } else if (type === "magerie-image") {
            element = magerie.createImageElement()
        } else if (type === "magerie-icon") {
            element = magerie.createIconElement()
        } else if (type === "magerie-grid") {
            element = magerie.createGridElement()
        } else if (type === "magerie-ruler") {
            element = magerie.createRulerElement()
        } else if (type === "magerie-keyband") {
            element = magerie.createKeyBandElement()
        } else if (type === "magerie-pixel-grid") {
            element = magerie.createPixelGridElement()
        } else if (type === "magerie-terminal") {
            element = magerie.createTerminalElement()
        } else if (type === "magerie-spreadsheet") {
            element = magerie.createSpreadsheetElement()
        } else if (type === "magerie-mesh-view") {
            element = magerie.createMeshViewElement()
        } else {
            throw new Error(`Unknown element type: ${type}. Supported: magerie-box, magerie-label, magerie-text-input, magerie-path, magerie-image, magerie-icon, magerie-grid, magerie-ruler, magerie-keyband, magerie-pixel-grid, magerie-terminal, magerie-spreadsheet, magerie-mesh-view. To add a new type, update reconciler/hostConfig.ts createInstance() and applyProps().`)
        }

        applyProps(element, props, type)
        markCommitLayoutDirty()
        return element
    },

    createTextInstance(text: string): TextInstance {
        const element = magerie.createTextElement()
        element.setText(text)
        return element
    },

    appendInitialChild(parentInstance: Instance, child: Instance): void {
        parentInstance.addChild(child)
    },

    finalizeInitialChildren(): boolean {
        return false
    },

    prepareUpdate(
        _instance: Instance,
        _type: Type,
        oldProps: Props,
        newProps: Props
    ): UpdatePayload | null {
        const updatePayload: Props = {}
        let hasChanges = false

        for (const key in newProps) {
            if (oldProps[key] !== newProps[key]) {
                updatePayload[key] = newProps[key]
                hasChanges = true
            }
        }

        // A removed prop comes through as undefined, which resets it.
        for (const key in oldProps) {
            if (key !== "children" && !(key in newProps)) {
                updatePayload[key] = undefined
                hasChanges = true
            }
        }

        return hasChanges ? updatePayload : null
    },

    shouldSetTextContent(): boolean {
        return false
    },

    getRootHostContext(): HostContext {
        return null
    },

    getChildHostContext(): HostContext {
        return null
    },

    getPublicInstance(instance: Instance): PublicInstance {
        return instance
    },

    prepareForCommit(): null {
        return null
    },

    resetAfterCommit(): void {
        commitCount++
        if (pendingLayoutDirty) {
            // Marks the frame dirty too.
            magerie.markLayoutDirty()
        } else if (pendingRenderDirty) {
            magerie.markRenderDirty()
        }
        pendingLayoutDirty = false
        pendingRenderDirty = false
    },

    preparePortalMount(): void { },

    scheduleTimeout: (_fn: () => void, _delay: number) => {
        return -1 as TimeoutHandle
    },

    cancelTimeout: (_id: TimeoutHandle) => { },

    noTimeout: -1 as NoTimeout,

    isPrimaryRenderer: true,

    getCurrentEventPriority: () => currentEventPriority,

    getInstanceFromNode: () => null,

    beforeActiveInstanceBlur: () => { },

    afterActiveInstanceBlur: () => { },

    prepareScopeUpdate: () => { },

    getInstanceFromScope: () => null,

    detachDeletedInstance: () => { },

    // Mutation methods

    appendChild(parentInstance: Instance, child: Instance): void {
        parentInstance.addChild(child)
        markCommitLayoutDirty()
    },

    appendChildToContainer(container: Container, child: Instance): void {
        container.addChild(child)
        markCommitLayoutDirty()
    },

    insertBefore(parentInstance: Instance, child: Instance, beforeChild: Instance): void {
        parentInstance.insertChildBefore(child, beforeChild)
        markCommitLayoutDirty()
    },

    insertInContainerBefore(container: Container, child: Instance, beforeChild: Instance): void {
        container.insertChildBefore(child, beforeChild)
        markCommitLayoutDirty()
    },

    removeChild(parentInstance: Instance, child: Instance): void {
        parentInstance.removeChild(child)
        markCommitLayoutDirty()
    },

    removeChildFromContainer(container: Container, child: Instance): void {
        container.removeChild(child)
        markCommitLayoutDirty()
    },

    commitUpdate(
        instance: Instance,
        updatePayload: UpdatePayload,
        type: Type,
        oldProps: Props,
        newProps: Props
    ): void {
        commitUpdateCount++
        applyProps(instance, updatePayload, type)
        if (payloadMightAffectLayout(updatePayload, oldProps, newProps)) {
            markCommitLayoutDirty()
        } else if (payloadMightAffectPaint(updatePayload)) {
            markCommitRenderDirty()
        }
    },

    commitTextUpdate(textInstance: TextInstance, _oldText: string, newText: string): void {
        textInstance.setText(newText)
        markCommitLayoutDirty()
    },

    clearContainer(container: Container): void {
        container.removeAllChildren()
        markCommitLayoutDirty()
    },

    resetTextContent(): void { },

    // Offscreen / Suspense: React keeps the subtree mounted (state survives)
    // but expects it hidden; without these it keeps painting and taking layout
    // space. setHidden skips the native render and sets Yoga display:none, so
    // it needs a relayout.
    hideInstance(instance: Instance): void {
        instance.setHidden(true)
        markCommitLayoutDirty()
    },

    hideTextInstance(textInstance: TextInstance): void {
        textInstance.setHidden(true)
        markCommitLayoutDirty()
    },

    unhideInstance(instance: Instance): void {
        instance.setHidden(false)
        markCommitLayoutDirty()
    },

    unhideTextInstance(textInstance: TextInstance): void {
        textInstance.setHidden(false)
        markCommitLayoutDirty()
    },
}
