// UI control group: see and drive the running app's UI over the board API.
//
// The board tools (graph_action, paint, ...) cover the DOCUMENT; these cover
// the SCREEN: element tree, clicks, typing, keys, drags, screenshots, pixels.
// They ride on the native injection surface the test suite uses
// (magerie.snapshotElementTree / injectClickOnElement / ...), which the binary
// strips outside `--test` unless launched with `--dev-ui` (or MAGERIE_DEV_UI=1),
// and only a development build honours that flag (CMake MAGERIE_DEV_BUILD;
// release lanes pass OFF). So a shipped build never exposes them, a dev build
// does on request, and the test suite always has them.
//
// Registered only when the surface exists (getAllTools). `magerie ui ...` maps
// positional shell arguments onto these tools server-side (mapUiArgv), so the
// launchers stay dumb pipes.

import type { ToolHandler, ToolCallResult } from "./types"
import { isWindowsPlatform } from "../utils"
import { getRecordState, startTake, stopTake } from "../record"

interface Rect { x: number; y: number; w: number; h: number }
interface Snap {
    type: string
    testId: string | null
    rect: Rect
    opacity: number
    visible: boolean
    hovered: boolean
    pressed: boolean
    text: string | null
    children: Snap[]
}

interface UISurface {
    snapshot(opts?: { depth?: number; testIdOnly?: boolean }): Snap | null
    ids(): string[]
    focused(): string | null
    click(testId: string, opts?: Record<string, unknown>): boolean
    drag(testId: string, dx: number, dy: number, opts?: Record<string, unknown>): boolean
    /** One raw pointer event at window coordinates. */
    /** `buttons`: the held mask; a move holds `button` unless it says 0 (a hover). */
    pointer(type: "down" | "move" | "up", x: number, y: number, opts?: { modifiers?: number; button?: number; buttons?: number; deferred?: boolean }): void
    /** One scroll at window coordinates (wheel: a mouse wheel's notches); true: a handler consumed it. */
    scroll(x: number, y: number, dx: number, dy: number, opts?: { wheel?: boolean; deferred?: boolean }): boolean
    focus(testId: string): boolean
    /** false: some key went to nobody. */
    type(text: string): boolean
    /** Who took the key-down; null: nobody. */
    key(key: string, code: string, opts?: { modifiers?: number }): ReturnType<typeof magerie.injectKey>
    /** One edge of a key, for one held across calls. */
    keyEdge(type: "down" | "up", key: string, code: string, modifiers: number): void
    /** The OS key path (docs/testing-api.md): one key built as the OS builds
     *  it, through the platform's own key routing, run from the OS's main
     *  queue after this call returns (#1067); false: not posted. */
    osKey(code: string, modifiers: number, type: "press" | "down" | "up"): boolean
    /** What switching apps away (false) and back (true) sends; false: not sent. */
    osFocus(focused: boolean): boolean
    flush(): void
    render(): void
    screenshot(path: string): boolean
    pixel(x: number, y: number): { r: number; g: number; b: number; a: number } | null
    /** pixel() at a physical framebuffer pixel (device pixels, not points). */
    devicePixel(px: number, py: number): { r: number; g: number; b: number; a: number } | null
    /** The window as the OS composites it, system frame and titlebar
     *  included: a PNG of it (false where the platform has no capture). */
    windowScreenshot(path: string): boolean
    /** One device pixel of that composited window, and the capture's size;
     *  `unavailable` when the window server is not drawing (locked screen). */
    windowPixel(px: number, py: number): { r: number; g: number; b: number; a: number; width: number; height: number } | { unavailable: string } | null
    /** Pixels of the composited window that show what is behind it. */
    windowCoverage(): ReturnType<typeof magerie.windowCoverage>
    /** Named testIDs on the root→deepest hit chain at a window point. */
    hitPath(x: number, y: number): string[]
    /** Where a press on the element lands, without pressing. */
    press(testId: string, offsets: { offsetX: number; offsetY: number }): ReturnType<typeof magerie.pressReceipt>
    /** OS file drop onto the element's centre (App::OnFileDrop, the platform
     *  drop path once it has the file paths). */
    drop(testId: string, files: string[]): boolean
    /** A document command through the platform's own path (injectDocumentCommand):
     *  run, or false when it will not run. */
    documentCommand(command: "save" | "saveAs" | "openRecent" | "answerSave" | "newWindow" | "close" | "closePrompt" | "appMenu", path?: string): boolean
    /** Activity probe: timer / rAF callbacks run, frames rendered, pending timers. */
    activity(): ReturnType<typeof magerie.getActivityCounters>
    /** Live allocations after a collection (#1276), or null without the probe. */
    memory(): { heapBytes: number; gpuBytes: number } | null
    /** Stale-frame check: turn it on or off, or (no argument) run one check. */
    staleCheck(on?: boolean): ReturnType<typeof magerie.checkStaleFrame> | boolean
    /** The OS cursor the window shows while the pointer is over it, or null
     *  where the platform registered no probe. */
    cursor(): ReturnType<NonNullable<typeof magerie._cursorStateForTests>> | null
    modifier: Record<string, number>
    tempDir: string
}

/** The injection surface, or null when the binary stripped it. */
export function uiSurface(): UISurface | null {
    if (typeof magerie === "undefined") return null
    const m = magerie as unknown as Record<string, unknown>
    if (typeof m.snapshotElementTree !== "function" || typeof m.injectClickOnElement !== "function") return null
    const g = m as unknown as {
        snapshotElementTree: UISurface["snapshot"]
        getRegisteredTestIds: () => string[]
        getFocusedTestId: () => string | null
        injectClickOnElement: UISurface["click"]
        injectDragOnElement: UISurface["drag"]
        injectPointerEvent: UISurface["pointer"]
        injectScroll: (x: number, y: number, dx: number, dy: number, o?: { wheel?: boolean; deferred?: boolean }) => boolean
        setFocusByTestId: (testId: string) => unknown
        injectType: UISurface["type"]
        injectKey: UISurface["key"]
        injectKeyboardEvent: UISurface["keyEdge"]
        _sendOSKeyForTests?: (code: string, modifiers?: number, type?: "press" | "down" | "up", deferred?: boolean) => boolean
        _sendOSFocusForTests?: (focused: boolean) => boolean
        flushLayout: () => void
        forceRender: () => boolean
        captureScreenshot: (path: string) => boolean
        readPixel: UISurface["pixel"]
        readDevicePixel?: UISurface["devicePixel"]
        captureWindow?: (path: string) => boolean
        readWindowPixel?: UISurface["windowPixel"]
        windowCoverage?: UISurface["windowCoverage"]
        hitTestPath?: (x: number, y: number) => string[]
        pressReceipt?: typeof magerie.pressReceipt
        injectFileDrop?: (testId: string, files: string[]) => boolean
        injectDocumentCommand?: (command: "save" | "saveAs" | "openRecent" | "answerSave" | "newWindow" | "close" | "closePrompt" | "appMenu", path?: string) => boolean
        getActivityCounters?: typeof magerie.getActivityCounters
        _liveAllocationsForTests?: typeof magerie._liveAllocationsForTests
        runGC?: typeof magerie.runGC
        setStaleFrameCheck?: typeof magerie.setStaleFrameCheck
        checkStaleFrame?: typeof magerie.checkStaleFrame
        _cursorStateForTests?: typeof magerie._cursorStateForTests
        Modifier: Record<string, number>
        fs?: { tempDir?: string }
    }
    return {
        snapshot: (o) => g.snapshotElementTree(o),
        ids: () => g.getRegisteredTestIds?.() ?? [],
        focused: () => g.getFocusedTestId?.() ?? null,
        click: (id, o) => g.injectClickOnElement(id, o),
        drag: (id, dx, dy, o) => g.injectDragOnElement(id, dx, dy, o),
        pointer: (t, x, y, o) => { g.injectPointerEvent(t, x, y, o) },
        scroll: (x, y, dx, dy, o) => g.injectScroll(x, y, dx, dy, o),
        // Same recipe as the test framework's type(): focus by testID, then
        // key events into the focused element.
        focus: (id) => { g.setFocusByTestId(id); return g.getFocusedTestId?.() === id },
        type: (t) => g.injectType(t),
        key: (k, c, o) => g.injectKey(k, c, o),
        keyEdge: (t, k, c, m) => { g.injectKeyboardEvent(t, k, c, m) },
        osKey: (c, m, t) => g._sendOSKeyForTests?.(c, m, t, true) ?? false,
        osFocus: (f) => g._sendOSFocusForTests?.(f) ?? false,
        flush: () => g.flushLayout?.(),
        render: () => { g.forceRender?.() },
        screenshot: (p) => g.captureScreenshot(p),
        pixel: (x, y) => g.readPixel(x, y),
        devicePixel: (px, py) => g.readDevicePixel?.(px, py) ?? null,
        windowScreenshot: (p) => g.captureWindow?.(p) ?? false,
        windowPixel: (px, py) => g.readWindowPixel?.(px, py) ?? null,
        windowCoverage: () => g.windowCoverage?.() ?? null,
        hitPath: (x, y) => g.hitTestPath?.(x, y) ?? [],
        press: (id, o) => g.pressReceipt?.(id, o) ?? null,
        drop: (id, files) => g.injectFileDrop?.(id, files) ?? false,
        documentCommand: (command, path) => g.injectDocumentCommand?.(command, path) ?? false,
        activity: () => g.getActivityCounters?.() ?? null,
        memory: () => {
            if (!g._liveAllocationsForTests) return null
            g.runGC?.()
            return g._liveAllocationsForTests()
        },
        staleCheck: (on) => (on === undefined ? (g.checkStaleFrame?.() ?? null) : (g.setStaleFrameCheck?.(on) ?? false)),
        cursor: () => g._cursorStateForTests?.() ?? null,
        modifier: g.Modifier ?? {},
        tempDir: g.fs?.tempDir ?? "",
    }
}

export const UI_UNAVAILABLE =
    "UI surface not available in this run. It needs a development build launched with --dev-ui (./run.sh --dev-ui, .\\run.ps1 -DevUI, or MAGERIE_DEV_UI=1), or a --test run. A release build never has it."

function text(t: string): ToolCallResult { return { content: [{ type: "text", text: t }] } }
function fail(t: string): ToolCallResult { return { content: [{ type: "text", text: t }], isError: true } }
function str(args: Record<string, unknown>, key: string): string {
    const v = args[key]
    return typeof v === "string" ? v : ""
}
function num(args: Record<string, unknown>, key: string, fallback: number): number {
    const v = args[key]
    return typeof v === "number" && Number.isFinite(v) ? v : fallback
}

function findNode(node: Snap, testId: string): Snap | null {
    if (node.testId === testId) return node
    for (const c of node.children) {
        const hit = findNode(c, testId)
        if (hit) return hit
    }
    return null
}

function similarIds(ui: UISurface, wanted: string): string {
    const needle = wanted.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)[0] ?? wanted.toLowerCase()
    const hits = ui.ids().filter(id => id.toLowerCase().includes(needle)).slice(0, 12)
    return hits.length ? ` Similar testIDs: ${hits.join(", ")}.` : ` ${ui.ids().length} testIDs registered; run ui_tree to see them.`
}

const MAX_TREE_LINES = 400

function formatTree(node: Snap, depth: number, focus: string | null, lines: string[]): void {
    if (lines.length >= MAX_TREE_LINES) return
    const r = node.rect
    const flags: string[] = []
    if (!node.visible) flags.push("hidden")
    if (node.hovered) flags.push("hover")
    if (node.pressed) flags.push("pressed")
    if (focus && node.testId === focus) flags.push("focus")
    const t = node.text ? ` "${node.text.replace(/\s+/g, " ").slice(0, 60)}"` : ""
    lines.push(`${"  ".repeat(depth)}${node.testId ?? "-"} [${node.type}] ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)}${t}${flags.length ? ` (${flags.join(",")})` : ""}`)
    for (const c of node.children) formatTree(c, depth + 1, focus, lines)
}

/** Parse "shift,cmd" / "alt+shift" into the native modifier bitmask. */
export function parseModifiers(ui: UISurface, spec: unknown): number {
    if (typeof spec === "number") return spec
    if (typeof spec !== "string" || !spec) return 0
    const M = ui.modifier
    let mask = 0
    for (const part of spec.toLowerCase().split(/[\s,+]+/).filter(Boolean)) {
        if (part === "shift") mask |= M.Shift ?? 0
        else if (part === "ctrl" || part === "control") mask |= M.Ctrl ?? M.Control ?? 0
        else if (part === "alt" || part === "option") mask |= M.Alt ?? M.Option ?? 0
        // cmd is the platform's command key, as "Cmd+S" is in the app: Ctrl on
        // Windows, where Meta is the Windows key (#1067). meta / win name Meta.
        else if (part === "cmd" || part === "command") mask |= isWindowsPlatform() ? (M.Ctrl ?? M.Control ?? 0) : (M.Meta ?? M.Cmd ?? 0)
        else if (part === "meta" || part === "win" || part === "super") mask |= M.Meta ?? M.Cmd ?? 0
    }
    return mask
}

const MODIFIER_NAMES = ["shift", "ctrl", "control", "alt", "option", "cmd", "command", "meta", "win", "super"]

/** "Cmd+Alt+1" as key "1" and modifiers "cmd,alt" (#1340): the last part is
 *  the key, so "Shift++" is Shift and +. A key with no "+" before its end
 *  is itself. A part that names no modifier is refused. */
function splitKeyChord(chord: string): { key: string; modifiers: string } | { error: string } {
    const m = /^((?:[A-Za-z]+\+)+)(.+)$/.exec(chord)
    if (!m) return { key: chord, modifiers: "" }
    const parts = m[1].split("+").filter(Boolean)
    const bad = parts.find(p => !MODIFIER_NAMES.includes(p.toLowerCase()))
    if (bad) return { error: `ui_key: "${bad}" is not a modifier (cmd, ctrl, alt, shift, meta). A chord is modifiers then the key: Cmd+Alt+1, or key 1 with modifiers cmd,alt.` }
    return { key: m[2], modifiers: parts.join(",") }
}

function withSurface(fn: (ui: UISurface, args: Record<string, unknown>) => ToolCallResult): (args: Record<string, unknown>) => ToolCallResult {
    return (args) => {
        const ui = uiSurface()
        if (!ui) return fail(UI_UNAVAILABLE)
        try {
            return fn(ui, args)
        } catch (e) {
            return fail(`ui: ${e instanceof Error ? e.message : String(e)}`)
        }
    }
}

/** Where a press at the element's centre (plus offset) lands when that is not
 *  the element; "" when it reaches it. The test framework's click uses the
 *  same receipt (#922 H6). */
function pressLandsElsewhere(ui: UISurface, node: Snap, offsetX = 0, offsetY = 0): string {
    if (!node.testId) return ""
    const r = ui.press(node.testId, { offsetX: node.rect.w / 2 + offsetX, offsetY: node.rect.h / 2 + offsetY })
    if (!r || r.reachedTarget) return ""
    return r.landedOn ?? (r.hit ? "an element with no testID" : "nothing (no element there takes a press)")
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required })

const uiTreeTool: ToolHandler = {
    definition: {
        name: "ui_tree",
        title: "UI element tree",
        description: "The running app's on-screen element tree: one line per element with testID, type, screen rect, text and state flags (hidden/hover/pressed/focus). Start here before ui_click. `root` narrows to a subtree; `all` includes elements without a testID.",
        inputSchema: obj({
            root: { type: "string", description: "testID of the subtree root (default: the window)" },
            depth: { type: "number", description: "Max depth below the root" },
            all: { type: "boolean", description: "Include elements that have no testID (default false)" },
        }),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui, args) => {
        ui.flush()
        const tree = ui.snapshot({ testIdOnly: args.all !== true, depth: typeof args.depth === "number" ? args.depth : undefined })
        if (!tree) return fail("ui_tree: no element tree (no window?)")
        const rootId = str(args, "root")
        const root = rootId ? findNode(tree, rootId) : tree
        if (!root) return fail(`ui_tree: no element with testID "${rootId}".${similarIds(ui, rootId)}`)
        const focus = ui.focused()
        const lines: string[] = []
        lines.push(`window ${Math.round(tree.rect.w)}x${Math.round(tree.rect.h)}${focus ? ` | focus: ${focus}` : ""}`)
        formatTree(root, 0, focus, lines)
        if (lines.length >= MAX_TREE_LINES) lines.push(`(truncated at ${MAX_TREE_LINES} lines; pass root to narrow)`)
        return text(lines.join("\n"))
    }),
}

const uiElementTool: ToolHandler = {
    definition: {
        name: "ui_element",
        title: "Describe one UI element",
        description: "Rect, visibility, text and direct children of the element with this testID.",
        inputSchema: obj({ testId: { type: "string" } }, ["testId"]),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui, args) => {
        const id = str(args, "testId")
        if (!id) return fail("ui_element: testId is required")
        ui.flush()
        const tree = ui.snapshot({ testIdOnly: false })
        const node = tree ? findNode(tree, id) : null
        if (!node) return fail(`ui_element: no element with testID "${id}".${similarIds(ui, id)}`)
        const r = node.rect
        const kids = node.children.map(c => `${c.testId ?? "-"} [${c.type}]`).slice(0, 40)
        return text([
            `${id} [${node.type}]`,
            `rect ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)}  center ${Math.round(r.x + r.w / 2)},${Math.round(r.y + r.h / 2)}`,
            `visible ${node.visible}  opacity ${node.opacity}  hovered ${node.hovered}  pressed ${node.pressed}${ui.focused() === id ? "  FOCUSED" : ""}`,
            (() => { const top = pressLandsElsewhere(ui, node); return top ? `covered: a press at its center lands on ${top}` : "" })(),
            node.text !== null ? `text "${node.text}"` : "",
            `children ${node.children.length}${kids.length ? ": " + kids.join(", ") : ""}`,
        ].filter(Boolean).join("\n"))
    }),
}

const uiClickTool: ToolHandler = {
    definition: {
        name: "ui_click",
        title: "Click a UI element",
        description: "Click the center of the element with this testID, or window point x, y (pointer down + up through the real hit-testing path), then flush layout and render. `modifiers`: \"shift,cmd,alt,ctrl\". `button`: 0 left (default), 2 right (a context menu: a node's, a wire's, the board's).",
        inputSchema: obj({
            testId: { type: "string" },
            modifiers: { type: "string" },
            button: { type: "number" },
            offsetX: { type: "number", description: "Offset from the element center" },
            offsetY: { type: "number" },
            x: { type: "number", description: "A window point instead of an element" },
            y: { type: "number" },
        }, []),
    },
    handle: withSurface((ui, args) => {
        const id = str(args, "testId")
        const button = num(args, "button", 0)
        const modifiers = parseModifiers(ui, args.modifiers)
        if (!id) {
            if (typeof args.x !== "number" || typeof args.y !== "number") return fail("ui_click: pass a testId, or x and y")
            const { x, y } = args as { x: number; y: number }
            ui.flush()
            const over = ui.hitPath(x, y)
            ui.pointer("down", x, y, { modifiers, button })
            ui.pointer("up", x, y, { modifiers, button })
            ui.flush(); ui.render()
            return text(`clicked at ${Math.round(x)},${Math.round(y)}${over.length ? `, on ${over[over.length - 1]}` : ""}`)
        }
        ui.flush()
        const tree = ui.snapshot({ testIdOnly: false })
        const node = tree ? findNode(tree, id) : null
        const ox = num(args, "offsetX", 0)
        const oy = num(args, "offsetY", 0)
        const top = node ? pressLandsElsewhere(ui, node, ox, oy) : ""
        if (top) {
            return fail(`ui_click: "${id}" is covered at that point: the press would land on ${top}. Nothing was clicked. Close or move what covers it, or pass offsetX/offsetY to a part that shows.`)
        }
        // This tool's offsets are from the centre. The native click reads a
        // passed offset from the element's TOP-LEFT and presses the centre only
        // when none is passed, so a centre click passes none.
        const off = (ox !== 0 || oy !== 0) && node ? { offsetX: node.rect.w / 2 + ox, offsetY: node.rect.h / 2 + oy } : {}
        const ok = ui.click(id, { modifiers, button, ...off })
        if (!ok) return fail(`ui_click: no element with testID "${id}".${similarIds(ui, id)}`)
        ui.flush(); ui.render()
        return text(`clicked ${id}`)
    }),
}

const uiHoverTool: ToolHandler = {
    definition: {
        name: "ui_hover",
        title: "Move the pointer over an element",
        description: "Move the pointer, with no button down, to the center of the element with this testID (plus offsetX/offsetY), or to window point x, y, through the real hit-testing path: what hovering shows (enter / leave, cursor styles, the brush ring) without a click. Then flush layout and render. Read the result with ui_cursor or ui_element.",
        inputSchema: obj({
            testId: { type: "string" },
            offsetX: { type: "number", description: "Offset from the element center" },
            offsetY: { type: "number" },
            x: { type: "number", description: "A window point instead of an element" },
            y: { type: "number" },
        }, []),
    },
    handle: withSurface((ui, args) => {
        const id = str(args, "testId")
        let x: number, y: number
        if (id) {
            ui.flush()
            const tree = ui.snapshot({ testIdOnly: false })
            const node = tree ? findNode(tree, id) : null
            if (!node) return fail(`ui_hover: no element with testID "${id}".${similarIds(ui, id)}`)
            x = node.rect.x + node.rect.w / 2 + num(args, "offsetX", 0)
            y = node.rect.y + node.rect.h / 2 + num(args, "offsetY", 0)
        } else if (typeof args.x === "number" && typeof args.y === "number") {
            x = args.x; y = args.y
        } else {
            return fail("ui_hover: pass a testId, or x and y")
        }
        ui.pointer("move", x, y, { buttons: 0 })
        ui.flush(); ui.render()
        const over = ui.hitPath(x, y)
        return text(`pointer at ${Math.round(x)},${Math.round(y)}${over.length ? `, over ${over[over.length - 1]}` : ""}`)
    }),
}

const uiCursorTool: ToolHandler = {
    definition: {
        name: "ui_cursor",
        title: "Read the OS cursor",
        description: "The OS cursor the window shows while the pointer is over it, as the platform resolves it now: \"custom\" (the brush ring, with its bitmap size), \"none\", or a style (arrow, crosshair, pointer, text, move, ...). Move the pointer first with ui_hover; the real pointer need not be over the window.",
        inputSchema: obj({}, []),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui) => {
        ui.flush(); ui.render()
        const c = ui.cursor()
        if (!c) return fail("ui_cursor: this platform registered no cursor probe")
        const shown = c.cursor === "custom" ? `custom ${c.width}x${c.height}` : c.cursor
        return text(`${shown} (override "${c.override}", hover style "${c.hoverStyle}", custom cursor ${c.hasCustom ? "set" : "none"})`)
    }),
}

const uiDragTool: ToolHandler = {
    definition: {
        name: "ui_drag",
        title: "Drag from a UI element",
        description: "Pointer down at the element center, move by (dx, dy) in `steps` moves, pointer up.",
        inputSchema: obj({ testId: { type: "string" }, dx: { type: "number" }, dy: { type: "number" }, steps: { type: "number" }, modifiers: { type: "string" } }, ["testId", "dx", "dy"]),
    },
    handle: withSurface((ui, args) => {
        const id = str(args, "testId")
        if (!id) return fail("ui_drag: testId is required")
        ui.flush()
        const tree = ui.snapshot({ testIdOnly: false })
        const node = tree ? findNode(tree, id) : null
        const top = node ? pressLandsElsewhere(ui, node) : ""
        if (top) return fail(`ui_drag: "${id}" is covered at its center: the drag would start on ${top}. Nothing was dragged.`)
        const ok = ui.drag(id, num(args, "dx", 0), num(args, "dy", 0), { steps: num(args, "steps", 10), modifiers: parseModifiers(ui, args.modifiers) })
        if (!ok) return fail(`ui_drag: no element with testID "${id}".${similarIds(ui, id)}`)
        ui.flush(); ui.render()
        return text(`dragged ${id} by ${num(args, "dx", 0)},${num(args, "dy", 0)}`)
    }),
}

/** Most moves a ui_path call makes, interpolation included: one call is one
 *  synchronous gesture on the main thread. */
const MAX_PATH_MOVES = 2000

const uiPathTool: ToolHandler = {
    definition: {
        name: "ui_path",
        title: "Drag along a path",
        description: "One continuous press-move-release through window points: pointer down at the first, moves through each later one, up at the last. For gestures ui_drag cannot make: a lasso loop, a curve, a drag that starts away from an element's centre (a node's edge, a clip's end, a layer row's thumbnail). Points are in the space ui_element and ui_tree report rects in. `steps` interpolates that many moves per segment (default 4), so a few corners make a smooth path. `modifiers`: \"shift,cmd,alt,ctrl\", held for the whole gesture.",
        inputSchema: obj({
            points: {
                type: "array",
                items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] },
                description: "Two or more {x, y} window points, in order",
            },
            steps: { type: "number", description: "Moves per segment (default 4)" },
            modifiers: { type: "string" },
        }, ["points"]),
    },
    handle: withSurface((ui, args) => {
        const raw = Array.isArray(args.points) ? args.points as Array<{ x?: unknown; y?: unknown }> : []
        const pts = raw.filter((p): p is { x: number; y: number } =>
            typeof p?.x === "number" && typeof p?.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y))
        if (pts.length < 2 || pts.length !== raw.length) return fail("ui_path: points must be two or more {x, y} numbers")
        const steps = Math.max(1, Math.round(num(args, "steps", 4)))
        if ((pts.length - 1) * steps > MAX_PATH_MOVES) return fail(`ui_path: at most ${MAX_PATH_MOVES} moves per call (segments x steps)`)
        const modifiers = parseModifiers(ui, args.modifiers)
        ui.pointer("down", pts[0].x, pts[0].y, { modifiers })
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1]
            const b = pts[i]
            for (let s = 1; s <= steps; s++) {
                const t = s / steps
                ui.pointer("move", a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, { modifiers })
            }
        }
        const last = pts[pts.length - 1]
        ui.pointer("up", last.x, last.y, { modifiers })
        ui.flush(); ui.render()
        return text(`path of ${pts.length} points, ${Math.round(pts[0].x)},${Math.round(pts[0].y)} to ${Math.round(last.x)},${Math.round(last.y)}`)
    }),
}

const uiPointerTool: ToolHandler = {
    definition: {
        name: "ui_pointer",
        title: "One pointer event",
        description: "One pointer event at window point x, y: `down` (the button stays held until an `up`), `move` or `up`. Each call is its own dispatch, and the app's frames and work run between calls, so a drag made of calls has a person's timing: a pause before the release, a hold. ui_drag and ui_path make a whole gesture in one call. Points are in the space ui_element and ui_tree report rects in. `modifiers`: \"shift,cmd,alt,ctrl\". `button`: \"left\" (default) or \"right\". `os`: true runs the event from the OS's main queue right after this call returns, between frames, where a person's event arrives (without it, it runs inside this request's frame, whose layout follows at once): read its result with the next call.",
        inputSchema: obj({
            type: { type: "string", enum: ["down", "move", "up"] },
            x: { type: "number" },
            y: { type: "number" },
            modifiers: { type: "string" },
            button: { type: "string", enum: ["left", "right"] },
            os: { type: "boolean" },
        }, ["type", "x", "y"]),
    },
    handle: withSurface((ui, args) => {
        const type = str(args, "type")
        if (type !== "down" && type !== "move" && type !== "up") return fail("ui_pointer: type is down, move or up")
        if (typeof args.x !== "number" || typeof args.y !== "number" || !Number.isFinite(args.x) || !Number.isFinite(args.y)) return fail("ui_pointer: x and y are numbers")
        const right = args.button === "right"
        const os = args.os === true
        ui.pointer(type, args.x, args.y, { modifiers: parseModifiers(ui, args.modifiers), ...(right ? { button: 2 } : {}), ...(os ? { deferred: true } : {}) })
        if (!os) { ui.flush(); ui.render() }
        return text(`pointer ${type}${right ? " (right)" : ""} at ${Math.round(args.x)},${Math.round(args.y)}${os ? ", runs between frames" : ""}`)
    }),
}

const uiWheelTool: ToolHandler = {
    definition: {
        name: "ui_wheel",
        title: "One wheel or trackpad scroll",
        description: "One scroll at window point x, y through the app's own scroll path (App::OnScroll), as a mouse wheel's notches by default (trackpad: true for a two-finger scroll). dy is in the platform's points: a Windows wheel notch is 40, up positive. Sent between ui_pointer calls it lands mid-drag, as a person's wheel turned while the button is held. Says whether a handler took it: one not taken zooms the board on Windows. `os`: true runs it from the OS's main queue right after this call returns, between frames, where a person's wheel arrives (as ui_pointer's os).",
        inputSchema: obj({
            x: { type: "number" },
            y: { type: "number" },
            dy: { type: "number" },
            dx: { type: "number" },
            trackpad: { type: "boolean" },
            os: { type: "boolean" },
        }, ["x", "y", "dy"]),
    },
    handle: withSurface((ui, args) => {
        if (typeof args.x !== "number" || typeof args.y !== "number" || typeof args.dy !== "number") return fail("ui_wheel: x, y and dy are numbers")
        const trackpad = args.trackpad === true
        if (args.os === true) {
            const posted = ui.scroll(args.x, args.y, num(args, "dx", 0), args.dy, { wheel: !trackpad, deferred: true })
            return posted ? text(`${trackpad ? "trackpad scroll" : "wheel"} ${args.dy} at ${Math.round(args.x)},${Math.round(args.y)}, runs between frames`) : fail("ui_wheel: could not post to the OS queue")
        }
        const consumed = ui.scroll(args.x, args.y, num(args, "dx", 0), args.dy, { wheel: !trackpad })
        ui.flush(); ui.render()
        return text(`${trackpad ? "trackpad scroll" : "wheel"} ${args.dy} at ${Math.round(args.x)},${Math.round(args.y)}: ${consumed ? "taken" : "not taken (Windows zooms the board)"}`)
    }),
}

const uiTypeTool: ToolHandler = {
    definition: {
        name: "ui_type",
        title: "Type text",
        description: "Type text as individual key events. With `testId`, focuses that element first; without it, types into the focused element.",
        inputSchema: obj({ text: { type: "string" }, testId: { type: "string" } }, ["text"]),
    },
    handle: withSurface((ui, args) => {
        const t = str(args, "text")
        const id = str(args, "testId")
        if (id && !ui.focus(id)) return fail(`ui_type: could not focus "${id}" (missing, or not focusable).${similarIds(ui, id)}`)
        const ok = ui.type(t)
        if (!ok) return fail(`ui_type: some keys reached nothing (focus: ${ui.focused() ?? "none"}, no shortcut or key handler took them); pass the testId of a text field`)
        ui.flush(); ui.render()
        return text(`typed ${JSON.stringify(t)}${id ? ` into ${id}` : ""}`)
    }),
}

const uiKeyTool: ToolHandler = {
    definition: {
        name: "ui_key",
        title: "Press a key",
        description: "One key press into the focused element: `key` like \"Enter\", \"Escape\", \"Tab\", \"ArrowLeft\", \"a\", or a chord like \"Cmd+Alt+1\" (modifiers, then the key); `modifiers` \"cmd,shift\" (cmd is the platform's command key, Ctrl on Windows; meta or win is the Meta key). `code` defaults to the key. `type` \"down\" or \"up\" sends that half alone, to hold a key while other calls run.",
        inputSchema: obj({ key: { type: "string" }, code: { type: "string" }, modifiers: { type: "string" }, type: { type: "string", enum: ["press", "down", "up"] } }, ["key"]),
    },
    handle: withSurface((ui, args) => {
        const k = str(args, "key")
        if (!k) return fail("ui_key: key is required")
        const chord = splitKeyChord(k)
        if ("error" in chord) return fail(chord.error)
        const mods = [chord.modifiers, typeof args.modifiers === "string" ? args.modifiers : ""].filter(Boolean).join(",")
        const code = str(args, "code") || chord.key, modifiers = parseModifiers(ui, mods), type = str(args, "type") || "press"
        if (type === "down" || type === "up") {
            ui.keyEdge(type, chord.key, code, modifiers)
            ui.flush(); ui.render()
            return text(`${k} ${type}`)
        }
        if (type !== "press") return fail(`ui_key: type is press, down or up, not "${type}"`)
        const took = ui.key(chord.key, code, { modifiers })
        ui.flush(); ui.render()
        if (!took) return text(`pressed ${k}: nothing took it (no shortcut, no key handler on the focus chain; focus: ${ui.focused() ?? "none"})`)
        return text(`pressed ${k}: taken by ${took.to === "shortcut" ? "the shortcut handler" : took.testId ?? "an element with no testID"}`)
    }),
}

const uiOSKeyTool: ToolHandler = {
    definition: {
        name: "ui_os_key",
        title: "Press a key the OS's way",
        description: "One key built as the OS builds it from `code` (a KeyboardEvent.code: \"KeyA\", \"Space\", \"Enter\"), its characters from the keyboard layout, and routed by the platform itself: the Mac's menu shortcuts and keyDown:, the Windows window procedure. Unlike ui_key it runs the platform's key handling. `modifiers` \"cmd,shift\" (cmd is the platform's command key, Ctrl on Windows; meta or win is the Meta key); `type` \"press\" (default), \"down\" or \"up\". The key runs right after this call returns, so a key whose handler waits for the app (Cmd+Q and its save prompt) cannot hang it: read the result with the next call. Answers { sent, deferred: true }.",
        inputSchema: obj({ code: { type: "string" }, modifiers: { type: "string" }, type: { type: "string" } }, ["code"]),
    },
    handle: withSurface((ui, args) => {
        const code = str(args, "code")
        if (!code) return fail("ui_os_key: code is required")
        const t = str(args, "type") || "press"
        if (t !== "press" && t !== "down" && t !== "up") return fail(`ui_os_key: type is press, down or up, not "${t}"`)
        // The key runs from the OS's main queue after this call (#1067), so
        // there is nothing to flush here.
        const sent = ui.osKey(code, parseModifiers(ui, args.modifiers), t)
        return text(JSON.stringify({ sent, deferred: true }))
    }),
}

const uiOSFocusTool: ToolHandler = {
    definition: {
        name: "ui_os_focus",
        title: "Switch apps away and back",
        description: "What Cmd+Tab or Alt+Tab away (`focused: false`) and back (`focused: true`) sends, app and window, through the platform's own handlers, without switching apps. Answers { sent }.",
        inputSchema: obj({ focused: { type: "boolean" } }, ["focused"]),
    },
    handle: withSurface((ui, args) => {
        if (typeof args.focused !== "boolean") return fail("ui_os_focus: focused (true or false) is required")
        const sent = ui.osFocus(args.focused)
        ui.flush(); ui.render()
        return text(JSON.stringify({ sent }))
    }),
}

const uiScreenshotTool: ToolHandler = {
    definition: {
        name: "ui_screenshot",
        annotations: { readOnlyHint: true },
        title: "Screenshot the window",
        description: "Render and write a PNG of the whole window. Returns the file path (default: a timestamped file in the temp directory). Open it with an image viewer or the Read tool. `window: true` captures the window as the OS composites it instead, the system's frame and titlebar drawing included, at device pixels.",
        inputSchema: obj({ path: { type: "string" }, window: { type: "boolean" } }),
    },
    handle: withSurface((ui, args) => {
        let path = str(args, "path")
        if (!path) {
            // Keep the separator the directory already uses. A Windows
            // tempDir then yields C:\...\magerie-ui-N.png instead of the mixed
            // C:\...\Temp/magerie-ui-N.png some Windows tools reject.
            const dir = ui.tempDir.replace(/[\\/]+$/, "")
            const slash = dir.includes("\\") && !dir.includes("/") ? "\\" : "/"
            path = `${dir}${dir ? slash : ""}magerie-ui-${Date.now()}.png`
        }
        ui.flush(); ui.render()
        if (args.window === true) {
            if (!ui.windowScreenshot(path)) return captureFailed("window capture failed", path)
            return text(path)
        }
        if (!ui.screenshot(path)) return captureFailed("capture failed", path)
        return text(path)
    }),
}

/** Why a capture to `path` failed. The native capture answers only false,
 *  and its usual cause is a folder that is not there yet: the message blamed
 *  the drawable, and an agent went looking for a window problem. */
function captureFailed(what: string, path: string): ToolCallResult {
    const dir = magerie.fs.dirname(path)
    if (dir && !magerie.fs.exists(dir)) return fail(`ui_screenshot: the folder ${dir} does not exist. Make it first, or pass another path`)
    return fail(`ui_screenshot: ${what}: ${path} could not be written, or no frame was drawn (is a window open?)`)
}

const uiPixelTool: ToolHandler = {
    definition: {
        name: "ui_pixel",
        title: "Read a framebuffer pixel",
        description: "RGBA (0-255) of the rendered pixel at window coordinates. Use for numeric checks of what is on screen. `device: true` reads a physical framebuffer pixel instead (device pixels, the coordinates ui_window_pixel uses).",
        inputSchema: obj({ x: { type: "number" }, y: { type: "number" }, device: { type: "boolean" } }, ["x", "y"]),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui, args) => {
        ui.flush(); ui.render()
        const x = num(args, "x", 0), y = num(args, "y", 0)
        const p = args.device === true ? ui.devicePixel(x, y) : ui.pixel(x, y)
        if (!p) return fail("ui_pixel: no drawable (is a window open?)")
        return text(`rgba(${p.r}, ${p.g}, ${p.b}, ${p.a})`)
    }),
}

const uiWindowPixelTool: ToolHandler = {
    definition: {
        name: "ui_window_pixel",
        title: "Read a pixel of the composited window",
        description: "RGBA (0-255) of one DEVICE pixel of the window as the OS composites it, the system's frame and titlebar drawing included (ui_pixel reads only the app's own framebuffer), (0, 0) the window's top-left, plus the capture's size in device pixels. Refuses with the reason while the screen is locked or the display asleep (every capture is empty then).",
        inputSchema: obj({ x: { type: "number" }, y: { type: "number" } }, ["x", "y"]),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui, args) => {
        ui.flush(); ui.render()
        const p = ui.windowPixel(num(args, "x", 0), num(args, "y", 0))
        if (!p) return fail("ui_window_pixel: no capture (the point must be inside the window)")
        if ("unavailable" in p) return fail(`ui_window_pixel: unavailable: ${p.unavailable}`)
        return text(`rgba(${p.r}, ${p.g}, ${p.b}, ${p.a}) of ${p.width}x${p.height}`)
    }),
}

const uiWindowCoverageTool: ToolHandler = {
    definition: {
        name: "ui_window_coverage",
        title: "Is the whole window painted",
        description: "Counts the device pixels of the window, as the OS composites it, that show what is behind it (alpha below 255) where the window's shape is solid: everywhere but outside the rounded corners' arcs. 0 means the app paints all of its window. Refuses with the reason while the screen is locked, the display asleep, or the window not wholly on a display.",
        inputSchema: obj({}, []),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui) => {
        ui.flush(); ui.render()
        const c = ui.windowCoverage()
        if (!c) return fail("ui_window_coverage: no capture")
        if ("unavailable" in c) return fail(`ui_window_coverage: unavailable: ${c.unavailable}`)
        return text(`unpainted ${c.unpainted} of ${c.width}x${c.height}, corner radius ${c.cornerRadius}${c.unpainted ? `, first at (${c.firstX},${c.firstY})` : ""}${c.opaque ? "" : ", window not opaque"}`)
    }),
}

const uiActivityTool: ToolHandler = {
    definition: {
        name: "ui_activity",
        title: "Timers, frames and stale frames since launch",
        description: "Cumulative counts since the app started: timer callbacks run (timerFires), requestAnimationFrame callbacks run, frames rendered, stale frames the stale-frame check found; plus the timers waiting to fire (id, interval, delayMs, function name). Read it twice over a quiet stretch: an idle board adds nothing to any count, and every timer that fires repaints the whole board (#760).",
        inputSchema: obj({}, []),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui) => {
        const a = ui.activity()
        if (!a) return fail("ui_activity: the activity probe is not in this build")
        return text(JSON.stringify(a))
    }),
}

const uiMemoryTool: ToolHandler = {
    definition: {
        name: "ui_memory",
        title: "What the process holds now: heap and GPU",
        description: "Live allocations after a garbage collection: heapBytes (macOS malloc in use, Windows private bytes) and gpuBytes (Metal's allocated size, D3D's dedicated video memory in use; -1 with no renderer). Unlike a footprint, freed blocks malloc keeps and the GPU's texture compression do not move it (#1276). Read it before and after a step: the difference is what the step keeps (#1279).",
        inputSchema: obj({}, []),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface((ui) => {
        const m = ui.memory()
        if (!m) return fail("ui_memory: the live-allocation probe is not in this build")
        return text(JSON.stringify(m))
    }),
}

const uiStaleCheckTool: ToolHandler = {
    definition: {
        name: "ui_stale_check",
        annotations: { readOnlyHint: true },
        title: "Check the screen against the scene",
        description: "Stale-frame check (#760). enable: true reads back every rendered frame from then on (each frame then waits on the GPU; turn it off with false). With no argument: compare the frame on screen with the scene redrawn as it is now, without advancing anything. stale = the scene changed and nothing marked the frame for a redraw; pending = a redraw is already due; baseline false = no frame read back since it was enabled; resident = with nothing drawn since the last check, the screen read again differed from that check's redraw (the GPU or its driver, not drawing code). The box is in physical pixels.",
        inputSchema: obj({ enable: { type: "boolean" } }, []),
    },
    handle: withSurface((ui, args) => {
        if (typeof args.enable === "boolean") {
            ui.staleCheck(args.enable)
            if (args.enable) { ui.flush(); ui.render() }   // the first frame to compare against
            return text(`stale-frame check ${args.enable ? "on" : "off"}`)
        }
        ui.flush()
        const r = ui.staleCheck()
        if (!r || typeof r === "boolean") return fail("ui_stale_check: the check is not in this build")
        return text(JSON.stringify(r))
    }),
}

const uiDropTool: ToolHandler = {
    definition: {
        name: "ui_drop",
        title: "Drop files from the OS",
        description: "Drop files onto the centre of the element with this testID (default the board, \"node-graph\") the way an OS drag ends: the platform drop entry point with the file paths, then everything a real drop runs. Absolute paths.",
        inputSchema: obj({ files: { type: "array", items: { type: "string" } }, testId: { type: "string" } }, ["files"]),
    },
    handle: withSurface((ui, args) => {
        const files = Array.isArray(args.files) ? args.files.filter((f): f is string => typeof f === "string") : []
        if (files.length === 0) return fail("ui_drop: files is required (absolute paths)")
        const id = str(args, "testId") || "node-graph"
        ui.flush()
        if (!ui.drop(id, files)) return fail(`ui_drop: no element with testID "${id}".${similarIds(ui, id)}`)
        ui.flush(); ui.render()
        return text(`dropped ${files.length} file(s) on ${id}`)
    }),
}

const uiMenuTool: ToolHandler = {
    definition: {
        name: "ui_menu",
        title: "Run a File or app menu command",
        description: "Run File > Save (\"save\"), a Save As to a path (\"save-as\") through the platform's own document path, as the menu and the save panel do (macOS: NSDocument; Windows: the title bar's File menu, with the save dialog answering the path), or the File > Open Recent item for a path (\"open-recent\"; the path must be in recents, and unsaved changes bring up the in-app Unsaved Changes dialog), or File > New Window (\"new-window\"; the new window has its own agent server and id, magerie list shows it, and on Windows it is a new process). Asynchronous like a menu action: poll the board for the result. Save on an untitled document would open the save panel, so Save As first. \"app\" with a `title` presses that item of the macOS app menu (Magerie > Connect Claude Code to Magerie) in this app, as a click on it would; no OS input. \"record\" begins a take that can be replayed (docs/design/record-mode.md), or ends the one that runs: no menu or key does.",
        inputSchema: obj({ item: { type: "string", enum: ["save", "save-as", "open-recent", "new-window", "app", "record"] }, path: { type: "string" }, title: { type: "string" } }, ["item"]),
    },
    handle: withSurface((ui, args) => {
        const item = str(args, "item")
        if (item === "app") {
            // The real NSMenuItem's action, sent in the app: no OS input, so it
            // reaches only this app (an AX press finds an app by its name).
            const title = str(args, "title")
            if (!title) return fail("ui_menu app: title is required")
            if (isWindowsPlatform()) return fail("ui_menu app: Windows has no app menu")
            if (!ui.documentCommand("appMenu", title)) return fail(`ui_menu app: the app menu has no item "${title}", or nothing took its action`)
            return text(`Magerie > ${title} sent`)
        }
        if (item === "record") {
            if (getRecordState().recording) {
                stopTake()
                return text("the take ended")
            }
            return startTake() ? text("a take began") : fail(`ui_menu record: ${getRecordState().error || "no take can be recorded here"}`)
        }
        if (item === "new-window") {
            if (!ui.documentCommand("newWindow")) return fail("ui_menu: new-window could not open a window")
            return text("File > New Window sent")
        }
        if (item !== "save" && item !== "save-as" && item !== "open-recent") return fail("ui_menu: item must be \"save\", \"save-as\", \"open-recent\" or \"new-window\"")
        const path = str(args, "path")
        if (item !== "save" && !path) return fail(`ui_menu ${item}: path is required`)
        if (isWindowsPlatform()) {
            // Windows has no native File menu: the title bar's own menu is
            // the platform path, so press its items. Save As first arms the
            // save dialog's answer, the one piece JS cannot reach (WinMain).
            if (item === "save-as" && !ui.documentCommand("answerSave", path)) return fail("ui_menu: save-as could not arm the save dialog's answer")
            pressTitleBarMenu(ui, titleBarMenuSteps(item, path))
        } else if (!ui.documentCommand(item === "save" ? "save" : item === "save-as" ? "saveAs" : "openRecent", path || undefined)) {
            return fail(`ui_menu: ${item} did not run (no document window, or Open Recent does not list the path)`)
        }
        return text(item === "save" ? "File > Save sent" : item === "save-as" ? `Save As ${path} sent` : `Open Recent ${path} sent`)
    }),
}

const CLOSE_PROMPT_ANSWERS: Record<string, string> = { save: "save", "dont-save": "dontSave", cancel: "cancel" }

const uiClosePromptTool: ToolHandler = {
    definition: {
        name: "ui_close_prompt",
        title: "Read or answer the save prompt on close",
        description: "The \"save changes?\" prompt a close of an edited document brings up (#711): with no answer, whether it is up; with \"save\", \"dont-save\" or \"cancel\", press that button as a click would. The app keeps running while it is up, so the board can still be read and edited. On macOS an untitled document asks with the Save panel, where \"dont-save\" (its Delete) is out of reach: to close without keeping the work, cancel, Save As to a scratch path (ui_menu), then close again. \"close\": true closes the window first, as its title bar does.",
        inputSchema: obj({ answer: { type: "string", enum: ["save", "dont-save", "cancel"] }, close: { type: "boolean" } }, []),
    },
    handle: withSurface((ui, args) => {
        if (args.close === true) {
            if (!ui.documentCommand("close")) return fail("ui_close_prompt: the window did not close")
            return text("close sent; an edited document brings up the save prompt")
        }
        const answer = typeof args.answer === "string" ? args.answer : ""
        if (!answer) return text(JSON.stringify({ open: ui.documentCommand("closePrompt") }))
        const native = CLOSE_PROMPT_ANSWERS[answer]
        if (!native) return fail("ui_close_prompt: answer must be \"save\", \"dont-save\" or \"cancel\"")
        if (!ui.documentCommand("closePrompt", native)) {
            if (!ui.documentCommand("closePrompt")) return fail(`ui_close_prompt: no prompt is up to answer ${answer}`)
            // The prompt is up, and the button is out of reach: on macOS an
            // untitled document asks with the Save panel, whose Delete is
            // NSDocument's own.
            return fail("ui_close_prompt: this prompt is the Save panel of a document never saved (macOS), and its Delete cannot be pressed. To close without keeping the work: answer cancel, give the document a scratch path (ui_menu save-as), then close again; it closes without asking. To keep the work: answer save.")
        }
        return text(`${answer} pressed`)
    }),
}

/** One press in a title-bar menu walk: find the element in a fresh snapshot,
 *  then hover or click it. */
interface MenuStep { what: string; hover?: boolean; find(tree: Snap): Snap | null }

const byId = (id: string): MenuStep["find"] => (tree) => findNode(tree, id)

function titleBarMenuSteps(item: string, path: string): MenuStep[] {
    // A menu already open would be closed by the button, so it only opens one.
    const open: MenuStep = { what: "titlebar-menu-button", find: (tree) => findNode(tree, "titlebar-menu") ? tree : findNode(tree, "titlebar-menu-button") }
    if (item === "save") return [open, { what: "titlebar-menu-item-save", find: byId("titlebar-menu-item-save") }]
    if (item === "save-as") return [open, { what: "titlebar-menu-item-saveAs", find: byId("titlebar-menu-item-saveAs") }]
    // Open Recent: hovering the parent opens the submenu (a press toggles it),
    // then the row whose label is the document's name.
    const base = path.replace(/^.*[\\/]/, "")
    const names = new Set([base, base.replace(/\.mage$/i, "")])
    const recent: MenuStep = {
        what: `the Open Recent row for ${base}`,
        find: (tree) => {
            const menu = findNode(tree, "titlebar-submenu")
            if (!menu) return null
            const hasName = (n: Snap): boolean => (n.text !== null && names.has(n.text.trim())) || n.children.some(hasName)
            return menu.children.find(c => c.testId?.startsWith("titlebar-submenu-item-") && hasName(c)) ?? null
        },
    }
    return [open, { what: "titlebar-menu-item-open-recent", hover: true, find: byId("titlebar-menu-item-open-recent") }, recent]
}

const MENU_STEP_MS = 40
const MENU_STEP_TRIES = 75

/** Run the steps asynchronously, one per frame or so: each waits for the
 *  React commit that the previous press caused, as a person's next press
 *  waits for the menu to draw. */
function pressTitleBarMenu(ui: UISurface, steps: MenuStep[]): void {
    let i = 0
    let tries = 0
    const tick = () => {
        if (i >= steps.length) return
        const step = steps[i]
        ui.flush()
        const tree = ui.snapshot({ testIdOnly: false })
        const node = tree ? step.find(tree) : null
        if (!node) {
            if (++tries >= MENU_STEP_TRIES) { console.warn(`ui_menu: ${step.what} never appeared; the menu walk stopped`); return }
            setTimeout(tick, MENU_STEP_MS)
            return
        }
        // The open step resolves to the root when the menu is already open.
        if (node !== tree) {
            if (step.hover) ui.pointer("move", node.rect.x + node.rect.w / 2, node.rect.y + node.rect.h / 2, { buttons: 0 })
            else if (node.testId) ui.click(node.testId)
            ui.flush(); ui.render()
        }
        i++
        tries = 0
        setTimeout(tick, MENU_STEP_MS)
    }
    tick()
}

/** The bundle id js/build.js writes on an app bundle's first line, or null. */
export function bundleIdOf(text: string): string | null {
    const m = /^\/\*magerie-bundle-id:([^*]+)\*\//.exec(text)
    return m ? m[1] : null
}

export interface VersionFacts {
    /** __BUNDLE_ID__ of the running bundle; "" outside the app bundle. */
    bundleId: string
    /** __SOURCE_STAMP__: the native sources the bundle was built against. */
    bundleStamp: string
    /** magerie.sourceStamp: the native sources the binary was built from. */
    binaryStamp: string
    /** App bundles on disk: the app's Resources copy and js/dist. */
    files: Array<{ path: string; id: string | null }>
}

/** `magerie ui version`: which bundle runs, and whether it is the one on disk. */
export function versionReport(f: VersionFacts): string {
    const lines = [`running bundle  ${f.bundleId || "none: not the app bundle (a test, bench or example build)"}`]
    lines.push(f.binaryStamp === f.bundleStamp
        ? `native sources  ${f.binaryStamp}, the binary and the bundle agree`
        : `native sources  binary ${f.binaryStamp || "unstamped"}, bundle built against ${f.bundleStamp}: one of them is stale; rebuild with ./run.sh or .\\run.ps1`)
    for (const file of f.files) {
        const what = file.id === null ? "no bundle id"
            : file.id === f.bundleId ? `${file.id}, the running bundle`
            : `${file.id}, not the running bundle: relaunch with ./run.sh or .\\run.ps1 to run it`
        lines.push(`${file.path}  ${what}`)
    }
    return lines.join("\n")
}

/** The app bundles on disk: Resources/bundle.js, and js/dist/bundle.js in
 *  the checkout a development build sits in (build/ is below the repo root). */
function bundleFilesOnDisk(): VersionFacts["files"] {
    const fs = magerie.fs
    const paths: string[] = []
    const resources = fs.bundleResourceDir
    if (resources) {
        paths.push(fs.join(resources, "bundle.js"))
        let dir = resources
        for (let i = 0; i < 5; i++) {
            dir = fs.dirname(dir)
            const dist = fs.join(dir, "js", "dist", "bundle.js")
            if (fs.exists(dist)) { paths.push(dist); break }
        }
    }
    return paths.filter(p => fs.exists(p)).map(path => {
        const r = fs.readFile(path)
        return { path, id: r.ok ? bundleIdOf(r.value) : null }
    })
}

const uiVersionTool: ToolHandler = {
    definition: {
        name: "ui_version",
        title: "Which bundle the app runs",
        description: "The running JS bundle's id and the native sources it and the binary were built from (they must agree), then each app bundle on disk (the app's Resources copy, the checkout's js/dist) and whether it is the running one. A bare `npm run build` updates js/dist only; ./run.sh or .\\run.ps1 copies it into the app.",
        inputSchema: obj({}, []),
        annotations: { readOnlyHint: true },
    },
    handle: withSurface(() => text(versionReport({
        bundleId: __BUNDLE_ID__,
        bundleStamp: __SOURCE_STAMP__,
        binaryStamp: magerie.sourceStamp,
        files: bundleFilesOnDisk(),
    }))),
}

/** How long after its answer `ui reload` reloads: the answer goes out
 *  over this script's agent server, which the reload takes down. */
const RELOAD_AFTER_MS = 100

const uiReloadTool: ToolHandler = {
    definition: {
        name: "ui_reload",
        title: "Reload the script",
        description: "Reload this window's script as a changed bundle does in a hot-reload dev run (run.sh --dev), in any dev build: the board crosses over, dirty or not, with its file (#1028). It runs about 100 ms after this answers; the app logs \"Hot reload: Done!\" and its agent server comes back.",
        inputSchema: obj({}, []),
    },
    handle: withSurface(() => {
        const request = magerie.document?._requestReloadForTests
        if (typeof request !== "function") return fail("ui_reload: the reload request is not in this build")
        setTimeout(() => request(), RELOAD_AFTER_MS)
        return text("reloading")
    }),
}

export function getUiTools(): ToolHandler[] {
    return [uiTreeTool, uiElementTool, uiClickTool, uiHoverTool, uiCursorTool, uiDragTool, uiPathTool, uiPointerTool, uiWheelTool, uiTypeTool, uiKeyTool, uiOSKeyTool, uiOSFocusTool, uiScreenshotTool, uiPixelTool, uiWindowPixelTool, uiWindowCoverageTool, uiDropTool, uiMenuTool, uiClosePromptTool, uiActivityTool, uiMemoryTool, uiStaleCheckTool, uiVersionTool, uiReloadTool]
}

const UI_USAGE = [
    "magerie ui tree [root] [depth]        Element tree (testID, type, rect, text, flags). Start here.",
    "magerie ui element <testId>            One element: rect, center, visibility, text, children",
    "magerie ui click <testId> [modifiers]  Click its center; modifiers like shift,cmd",
    "magerie ui rightclick <testId> [modifiers] | <x> <y>   Right-click it or a window point (a node's, a wire's or the board's menu)",
    "magerie ui hover <testId>|<x> <y>      Move the pointer there, no button down (enter / leave, cursor styles)",
    "magerie ui cursor                      The OS cursor the window shows: custom WxH (the brush ring), arrow, crosshair, move ...",
    "magerie ui drag <testId> <dx> <dy>     Press at its center, move by dx,dy, release",
    "magerie ui path <x,y> <x,y> ...        One drag through window points (a lasso loop, an off-centre drag)",
    "magerie ui pointer <down|move|up> <x> <y> [modifiers] [--right] [--os]   One pointer event; a drag of these has a person's timing (--os: it arrives between frames, as a person's does)",
    "magerie ui wheel <x> <y> <dy> [dx] [--trackpad] [--os]   One mouse wheel turn there (40 = a Windows notch, up positive); between ui pointer calls, mid-drag",
    "magerie ui type <testId|-> <text...>   Type into an element (or - for the focused one)",
    "magerie ui key <key> [modifiers] [down|up]   Press a key: Enter, Escape, Tab, ArrowLeft, a ..., or a chord: Cmd+Alt+1; down or up: that half alone",
    "magerie ui oskey <code> [mods] [press|down|up]   A key the OS's way: KeyA, Space ...",
    "magerie ui osfocus <on|off>            What switching apps back (on) or away (off) sends",
    "magerie ui screenshot [--window] [path]  Write a PNG of the window; prints the path (--window: as the OS composites it, system titlebar included; macOS)",
    "magerie ui pixel [--device] <x> <y>    RGBA at window coordinates (--device: a physical framebuffer pixel)",
    "magerie ui window-pixel <px> <py>      RGBA of a device pixel of the window as the OS composites it (macOS)",
    "magerie ui window-coverage             Device pixels of the window that show what is behind it; 0 = all painted (macOS)",
    "magerie ui drop <testId> <file...>     Drop files from the OS onto an element (node-graph: the board)",
    "magerie ui menu save | save-as <path> | open-recent <path>  File > Save, Save As to a path, or File > Open Recent, through the platform's document path",
    "magerie ui menu record                 Begin a take that can be replayed, or end the one that runs",
    "magerie ui menu app <title>            Press the app menu's item with this title (macOS: Magerie > Connect Claude Code to Magerie), in the app, no OS input",
    "magerie ui close-prompt [save|dont-save|cancel|--close]  Whether the save prompt on close is up, or press its answer (--close: close the window first)",
    "magerie ui activity                    Timers / frames run since launch, and the timers waiting (an idle board adds nothing)",
    "magerie ui stale-check [on|off]        Compare the screen with the scene redrawn now; on/off reads back every frame",
    "magerie ui version                     The running bundle's id, whether the binary matches it, and the bundles on disk",
    "magerie ui reload                      Reload the script as a changed bundle does in a dev run; the board crosses over",
    "",
    "Needs the injection surface: ./run.sh --dev-ui or .\\run.ps1 -DevUI (or MAGERIE_DEV_UI=1). Every verb is also a tool (ui_tree, ui_click, ...).",
].join("\n")

/** Map `magerie ui <verb> [args]` positional arguments onto a tool call. */
export function mapUiArgv(argv: string[]): { tool: string; args: Record<string, unknown> } | { error: string } {
    const [verb, ...rest] = argv
    const n = (s: string | undefined, what: string): number | { error: string } => {
        const v = Number(s)
        return s !== undefined && Number.isFinite(v) ? v : { error: `magerie ui: ${what} must be a number` }
    }
    switch (verb) {
        case "tree": {
            const args: Record<string, unknown> = {}
            if (rest[0]) args.root = rest[0]
            if (rest[1]) { const d = n(rest[1], "depth"); if (typeof d !== "number") return d; args.depth = d }
            return { tool: "ui_tree", args }
        }
        case "element":
            if (!rest[0]) return { error: "magerie ui element needs a testId" }
            return { tool: "ui_element", args: { testId: rest[0] } }
        case "click":
            if (!rest[0]) return { error: "magerie ui click needs a testId" }
            return { tool: "ui_click", args: { testId: rest[0], ...(rest[1] ? { modifiers: rest[1] } : {}) } }
        case "rightclick": {
            if (!rest[0]) return { error: "magerie ui rightclick needs a testId, or x y" }
            if (rest.length >= 2 && Number.isFinite(Number(rest[0])) && Number.isFinite(Number(rest[1]))) return { tool: "ui_click", args: { x: Number(rest[0]), y: Number(rest[1]), button: 2 } }
            return { tool: "ui_click", args: { testId: rest[0], button: 2, ...(rest[1] ? { modifiers: rest[1] } : {}) } }
        }
        case "hover": {
            if (!rest[0]) return { error: "magerie ui hover needs a testId, or x y" }
            if (rest.length >= 2 && Number.isFinite(Number(rest[0])) && Number.isFinite(Number(rest[1]))) return { tool: "ui_hover", args: { x: Number(rest[0]), y: Number(rest[1]) } }
            return { tool: "ui_hover", args: { testId: rest[0] } }
        }
        case "cursor":
            return { tool: "ui_cursor", args: {} }
        case "drag": {
            if (!rest[0]) return { error: "magerie ui drag needs a testId, dx, dy" }
            const dx = n(rest[1], "dx"); if (typeof dx !== "number") return dx
            const dy = n(rest[2], "dy"); if (typeof dy !== "number") return dy
            return { tool: "ui_drag", args: { testId: rest[0], dx, dy } }
        }
        case "path": {
            const points: Array<{ x: number; y: number }> = []
            for (const p of rest) {
                const [x, y] = p.split(",").map(Number)
                if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: `magerie ui path: "${p}" is not x,y` }
                points.push({ x, y })
            }
            if (points.length < 2) return { error: "magerie ui path needs two or more x,y points" }
            return { tool: "ui_path", args: { points } }
        }
        case "pointer": {
            const flags = rest.filter(r => r.startsWith("--"))
            const bad = flags.find(f => f !== "--right" && f !== "--os")
            if (bad) return { error: `magerie ui pointer: unknown flag ${bad} (--right, --os)` }
            const [type, xs, ys, mods] = rest.filter(r => !r.startsWith("--"))
            if (type !== "down" && type !== "move" && type !== "up") return { error: "magerie ui pointer needs down, move or up, then x y" }
            const x = n(xs, "x"); if (typeof x !== "number") return x
            const y = n(ys, "y"); if (typeof y !== "number") return y
            return { tool: "ui_pointer", args: { type, x, y, ...(mods ? { modifiers: mods } : {}), ...(flags.includes("--right") ? { button: "right" } : {}), ...(flags.includes("--os") ? { os: true } : {}) } }
        }
        case "wheel": {
            const flags = rest.filter(r => r.startsWith("--") && !Number.isFinite(Number(r)))
            const bad = flags.find(f => f !== "--trackpad" && f !== "--os")
            if (bad) return { error: `magerie ui wheel: unknown flag ${bad} (--trackpad, --os)` }
            const trackpad = flags.includes("--trackpad")
            const [xs, ys, dys, dxs] = rest.filter(r => !flags.includes(r))
            const x = n(xs, "x"); if (typeof x !== "number") return x
            const y = n(ys, "y"); if (typeof y !== "number") return y
            const dy = n(dys, "dy"); if (typeof dy !== "number") return dy
            const dx = dxs === undefined ? 0 : n(dxs, "dx"); if (typeof dx !== "number") return dx
            return { tool: "ui_wheel", args: { x, y, dy, ...(dx ? { dx } : {}), ...(trackpad ? { trackpad: true } : {}), ...(flags.includes("--os") ? { os: true } : {}) } }
        }
        case "type": {
            if (rest.length < 2) return { error: "magerie ui type needs a testId (or -) and text" }
            const [target, ...words] = rest
            return { tool: "ui_type", args: { text: words.join(" "), ...(target === "-" ? {} : { testId: target }) } }
        }
        case "key":
            if (!rest[0]) return { error: "magerie ui key needs a key name" }
            {
                const half = rest.slice(1).find(r => r === "down" || r === "up")
                const mods = rest.slice(1).find(r => r !== half)
                return { tool: "ui_key", args: { key: rest[0], ...(mods ? { modifiers: mods } : {}), ...(half ? { type: half } : {}) } }
            }
        case "oskey": {
            if (!rest[0]) return { error: "magerie ui oskey needs a code, like KeyA or Space" }
            const kind = rest.find(r => r === "press" || r === "down" || r === "up")
            const mods = rest.slice(1).find(r => r !== kind)
            return { tool: "ui_os_key", args: { code: rest[0], ...(mods ? { modifiers: mods } : {}), ...(kind ? { type: kind } : {}) } }
        }
        case "osfocus":
            if (rest[0] !== "on" && rest[0] !== "off") return { error: "magerie ui osfocus needs on or off" }
            return { tool: "ui_os_focus", args: { focused: rest[0] === "on" } }
        case "screenshot": {
            const window = rest[0] === "--window"
            const file = window ? rest[1] : rest[0]
            return { tool: "ui_screenshot", args: { ...(file ? { path: file } : {}), ...(window ? { window: true } : {}) } }
        }
        case "window-coverage":
            return { tool: "ui_window_coverage", args: {} }
        case "window-pixel": {
            const x = n(rest[0], "px"); if (typeof x !== "number") return x
            const y = n(rest[1], "py"); if (typeof y !== "number") return y
            return { tool: "ui_window_pixel", args: { x, y } }
        }
        case "pixel": {
            const device = rest[0] === "--device"
            const at = device ? rest.slice(1) : rest
            const x = n(at[0], "x"); if (typeof x !== "number") return x
            const y = n(at[1], "y"); if (typeof y !== "number") return y
            return { tool: "ui_pixel", args: { x, y, ...(device ? { device: true } : {}) } }
        }
        case "drop":
            if (rest.length < 2) return { error: "magerie ui drop needs a testId and one or more files" }
            return { tool: "ui_drop", args: { testId: rest[0], files: rest.slice(1) } }
        case "menu":
            if (rest[0] === "save" || rest[0] === "new-window" || rest[0] === "record") return { tool: "ui_menu", args: { item: rest[0] } }
            if ((rest[0] === "save-as" || rest[0] === "open-recent") && rest[1]) return { tool: "ui_menu", args: { item: rest[0], path: rest[1] } }
            if (rest[0] === "app" && rest.length > 1) return { tool: "ui_menu", args: { item: "app", title: rest.slice(1).join(" ") } }
            return { error: "magerie ui menu needs save, save-as <path>, open-recent <path>, new-window, record, or app <title>" }
        case "close-prompt":
            if (rest[0] === "--close") return { tool: "ui_close_prompt", args: { close: true } }
            if (rest[0] === undefined) return { tool: "ui_close_prompt", args: {} }
            if (rest[0] in CLOSE_PROMPT_ANSWERS) return { tool: "ui_close_prompt", args: { answer: rest[0] } }
            return { error: "magerie ui close-prompt takes save, dont-save, cancel, --close, or nothing (is it up)" }
        case "activity":
            return { tool: "ui_activity", args: {} }
        case "memory":
            return { tool: "ui_memory", args: {} }
        case "stale-check":
            if (rest[0] === "on" || rest[0] === "off") return { tool: "ui_stale_check", args: { enable: rest[0] === "on" } }
            if (rest[0]) return { error: "magerie ui stale-check takes on, off, or nothing (run one check)" }
            return { tool: "ui_stale_check", args: {} }
        case "version":
            return { tool: "ui_version", args: {} }
        case "reload":
            return { tool: "ui_reload", args: {} }
        default:
            return { error: (verb ? `magerie ui: unknown verb '${verb}'\n` : "") + UI_USAGE }
    }
}
