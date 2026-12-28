// Test utilities for UI testing

import { render, unmount, flushSync, flushPassiveEffects } from "magerie-react"
import type { Element } from "magerie-react"
import { captureFrame, diffFrames } from "../../src/frame-debugger"
import type { FrameDiff, CaptureOptions } from "../../src/frame-debugger"
import { testShardDefine } from "./shard-plan"
import { gesture, FRAME_MS } from "./gesture"
import { releaseUnmountedPaintEntries } from "../../src/canvas"
import type { Element as NativeElement, TextElement, TextInputElement } from "../../src/magerie"
import { isWindowsPlatform } from "../../src/utils"

/**
 * The app's Cmd: Meta on the Mac, Ctrl on Windows. Inject this for a Cmd-click, a Cmd-drag or a
 * Cmd+key, never a bare `magerie.Modifier.Meta`: that is the Windows key on Windows, where a
 * Cmd-drag reads Ctrl, so the test fails there; and keybindings take the Windows key too, so a key
 * test on Meta passes there without ever pressing Ctrl.
 */
export function primaryModifier(): number {
    return isWindowsPlatform() ? magerie.Modifier.Ctrl : magerie.Modifier.Meta   // bare Meta: the Mac's Cmd
}

/** The app's Cmd as a click option or a mock key event's flag: `{ metaKey: true }` on the Mac,
 *  `{ ctrlKey: true }` on Windows. */
export function primaryKeyFlag(): { metaKey?: boolean; ctrlKey?: boolean } {
    return isWindowsPlatform() ? { ctrlKey: true } : { metaKey: true }   // bare Meta: the Mac's Cmd
}

// Store the root element for test harness mounting
let testRoot: Element | null = null

// Set the root element (called from test index after bootstrap)
export function setTestRoot(root: Element): void {
    testRoot = root
}

export function getTestRoot(): Element | null {
    return testRoot
}

// Flush both React updates and native layout
// This ensures state changes are fully processed and reflected in the element tree
export function flushAll(): void {
    // Flush passive effects first (useEffect callbacks that may queue state updates)
    flushPassiveEffects()
    // Then flush synchronous updates
    flushSync(() => {})
    // Process again in case passive effects queued more updates
    flushPassiveEffects()
    flushSync(() => {})
    // Finally flush native layout
    magerie.flushLayout()
}

// flushAll plus a forced render pass, for perf benches that measure the full
// draw cost (the D2D / Metal submit), not only React + layout. Regular tests
// stay on flushAll: a render there slows every test for no behaviour-test
// value. Without it a bench iteration exits before D2D runs and is blind to
// renderer regressions: a 30x D2D slowdown landed in the Windows port with
// bench.ps1 green.
export function flushAndRender(): void {
    flushAll()
    magerie.forceRender()
}

/** Unmount the harness and release the native canvases it orphaned, every
 *  one but those in `keep`. mountTestHarness runs it before each mount, and
 *  the runner after each top-level suite, keeping the canvases that were
 *  live before the suite (made at import time). */
export function releaseTestHarness(keep?: ReadonlySet<string>): void {
    if (testRoot) unmount(testRoot)
    // Flush the unmount cleanup effects, then release any native canvases the
    // just-torn-down tree orphaned. Image-node paint canvases are NATIVE
    // resources that React unmount does not reclaim, so without this they
    // accumulate across the whole suite (75+ live by mid-run) and the GPU-memory
    // pressure makes paint/readback e2e (e.g. upstream-override) flaky on
    // memory-constrained machines while passing on roomier ones (#412). Bounds
    // live canvases to the current test.
    flushPassiveEffects()
    // The unmount handed the board's sessions over in the paint-session
    // directory (a same-document remount, as far as the board knows):
    // released through it, so the next test's same-id node can't adopt a
    // dead one.
    releaseUnmountedPaintEntries()
    if (magerie.canvas?.list) {
        for (const id of magerie.canvas.list()) if (!keep?.has(id)) magerie.canvas.release?.(id)
    }
}

export function mountTestHarness(element: React.ReactNode): void {
    if (!testRoot) {
        throw new Error("Test root not set. Ensure setTestRoot is called after bootstrap.")
    }
    // Unmount any existing content first to reset component state
    // This ensures each test starts with fresh component instances
    releaseTestHarness()
    // Render new component tree — the single flushAll processes both
    // cleanup effects from unmount and mount effects from the new tree
    render(element, testRoot)
    flushAll()
}

/** Options for waitForStable. */
export interface WaitForStableOptions {
    /** Overall timeout in ms before throwing. Default: 2000 */
    timeout?: number
    /** Frame advance interval in ms. Default: 16 */
    frameInterval?: number
    /** Number of consecutive stable frames required to consider the tree settled. Default: 2 */
    stableFrames?: number
    /** Check that animations are idle. Default: true */
    checkAnimations?: boolean
    /** Check that rect snapshots stop changing. Default: true */
    checkLayout?: boolean
}

/**
 * Wait until the UI has fully settled — no running animations and no
 * rect, opacity, visibility, transform or text changes across consecutive
 * frames. Useful for async flows where
 * `waitForAnimations` alone isn't enough (e.g., layout thrashing from
 * passive effects, staged transitions, or chained state updates).
 *
 * Throws on timeout with the set of testIDs whose rect changed last,
 * so the failure message points at the element that's still settling.
 *
 * @example
 * click("open-panel")
 * await waitForStable({ timeout: 1000 })
 * expectElement("panel-content").toBeVisible()
 */
export async function waitForStable(options: WaitForStableOptions = {}): Promise<void> {
    const {
        timeout = 2000,
        frameInterval = 16,
        stableFrames = 2,
        checkAnimations = true,
        checkLayout = true,
    } = options

    const maxIterations = Math.ceil(timeout / frameInterval)
    let previousSnapshot = snapshotStable(checkLayout)
    let stableCount = 0
    let lastChangedIds: string[] = []

    for (let i = 0; i < maxIterations; i++) {
        magerie.advanceTime(frameInterval)
        flushAll()

        // Animations gate
        if (checkAnimations && magerie.hasActiveAnimations()) {
            stableCount = 0
            previousSnapshot = snapshotStable(checkLayout)
            continue
        }

        const currentSnapshot = snapshotStable(checkLayout)
        const changed = diffSnapshots(previousSnapshot, currentSnapshot)
        if (changed.length === 0) {
            stableCount++
            if (stableCount >= stableFrames) return
        } else {
            stableCount = 0
            lastChangedIds = changed
        }
        previousSnapshot = currentSnapshot
    }

    const changedPreview = lastChangedIds.slice(0, 10).join(", ")
    const suffix = lastChangedIds.length > 10 ? ` (+${lastChangedIds.length - 10} more)` : ""
    throw new Error(
        `waitForStable timed out after ${timeout}ms` +
        (lastChangedIds.length > 0 ? `. Still changing: ${changedPreview}${suffix}` : "")
    )
}

type StableSnapshot = Record<string, string>

function snapshotStable(checkLayout: boolean): StableSnapshot {
    if (!checkLayout) return {}
    const tree = magerie.snapshotElementTree() as import("../../src/frame-debugger/types").ElementSnapshot | null
    if (!tree) return {}
    const out: StableSnapshot = {}
    walkForStable(tree, out)
    return out
}

function walkForStable(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    out: StableSnapshot,
): void {
    if (node.testId) {
        // A fade or slide moves opacity / transform, not the rect.
        const r = node.rect
        const t = node.transform
        out[node.testId] = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`
            + `|${node.opacity.toFixed(3)}|${node.visible ? 1 : 0}`
            + (t ? `|${t.tx.toFixed(1)},${t.ty.toFixed(1)},${t.sx.toFixed(3)},${t.sy.toFixed(3)},${t.rot.toFixed(3)}` : "")
            + `|${node.text ?? ""}`
    }
    for (const child of node.children ?? []) {
        walkForStable(child, out)
    }
}

function diffSnapshots(a: StableSnapshot, b: StableSnapshot): string[] {
    const changed: string[] = []
    for (const key of Object.keys(a)) {
        if (a[key] !== b[key]) changed.push(key)
    }
    for (const key of Object.keys(b)) {
        if (!(key in a)) changed.push(key)
    }
    return changed
}

// Wait for a specific number of frames
export function advanceFrames(count: number, frameTime = 16): void {
    for (let i = 0; i < count; i++) {
        magerie.advanceTime(frameTime)
        flushAll()
    }
}

/**
 * Compute Levenshtein edit distance between two strings. Used by getElement()
 * to suggest "did you mean" testIDs on failure. Iterative and O(m*n) — fine
 * for short testID strings.
 */
function editDistance(a: string, b: string): number {
    const m = a.length
    const n = b.length
    if (m === 0) return n
    if (n === 0) return m
    let prev = new Array(n + 1)
    let curr = new Array(n + 1)
    for (let j = 0; j <= n; j++) prev[j] = j
    for (let i = 1; i <= m; i++) {
        curr[0] = i
        for (let j = 1; j <= n; j++) {
            const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
        }
        const tmp = prev
        prev = curr
        curr = tmp
    }
    return prev[n]
}

/** Pick the closest testID from `candidates` under a tolerance threshold. */
function closestTestId(target: string, candidates: readonly string[]): string | null {
    if (candidates.length === 0) return null
    let bestId: string | null = null
    let bestDist = Infinity
    for (const cand of candidates) {
        const d = editDistance(target, cand)
        if (d < bestDist) {
            bestDist = d
            bestId = cand
        }
    }
    // Suggest only when the edit distance is under a threshold relative to target length.
    // Short targets need a tighter cutoff so we don't suggest unrelated strings.
    const threshold = Math.max(2, Math.floor(target.length / 3))
    return bestDist <= threshold ? bestId : null
}

/** A testID lookup that found nothing. The runner prints every registered
 *  testID under it, and under no other failure (#922 H4). */
export class TestIdNotFoundError extends Error {
    constructor(message: string) {
        super(message)
        this.name = "TestIdNotFoundError"
    }
}

/** Throws, naming the nearest registered id, when none has the testID. */
export function getElement(testId: string): NativeElement {
    const element = magerie.findElementByTestId(testId)
    if (!element) {
        const registered = magerie.getRegisteredTestIds?.() ?? []
        const parts: string[] = [`Element with testID "${testId}" not found.`]

        const suggestion = closestTestId(testId, registered)
        if (suggestion) {
            parts.push(`Did you mean "${suggestion}"?`)
        }

        if (registered.length > 0) {
            const preview = registered.slice(0, 30).join(", ")
            const more = registered.length > 30 ? ` (+${registered.length - 30} more)` : ""
            parts.push(`Available testIDs: ${preview}${more}`)
        }

        throw new TestIdNotFoundError(parts.join("\n"))
    }
    return element
}

// Check if element exists
export function elementExists(testId: string): boolean {
    return magerie.findElementByTestId(testId) !== undefined
}

// Get screen rect of element
export function getRect(testId: string): { x: number; y: number; width: number; height: number } {
    const element = getElement(testId)
    return element.getScreenRect()
}

function asTextElement(testId: string, element: NativeElement, caller: string): TextElement {
    if (typeof (element as Partial<TextElement>).getText !== "function") {
        throw new Error(`${caller}("${testId}"): the element has no text (only Text and TextInput do)`)
    }
    return element as TextElement
}

/** Text or TextInput, typed for text and selection methods; throws otherwise. */
export function getTextElement(testId: string): TextElement {
    return asTextElement(testId, getElement(testId), "getTextElement")
}

/** TextInput, typed for cursor and selection; throws otherwise. */
export function getTextInputElement(testId: string): TextInputElement {
    const element = getElement(testId)
    if (typeof (element as Partial<TextInputElement>).setTextSilent !== "function") { // TextInput-only
        throw new Error(`getTextInputElement("${testId}"): the element is not a TextInput`)
    }
    return element as TextInputElement
}

export function getText(testId: string): string {
    return asTextElement(testId, getElement(testId), "getText").getText()
}

/** getText for a readout that may not be mounted: null when none has the testID. */
export function findText(testId: string): string | null {
    const element = magerie.findElementByTestId(testId)
    return element ? asTextElement(testId, element, "findText").getText() : null
}

/**
 * Get the bounding box of a Path/Icon element via the native getPathBounds API.
 * Returns null if the element is not a path or has no bounds.
 *
 * The painted bounds (the geometry grown by half the stroke and a 1 px fringe)
 * in the element's LOCAL space, not on screen: under a panned or zoomed board
 * they stay put. For a screen point to press, use pathScreenPoint (paths.ts).
 */
export function getPathBounds(testId: string): { x: number; y: number; width: number; height: number } | null {
    const bounds = (magerie as { getPathBounds?: (id: string) => { x: number; y: number; width: number; height: number } | undefined }).getPathBounds?.(testId)
    return bounds ?? null
}

/**
 * Get the most useful rect for an element: path bounds for Path/Icon (which
 * report a 0×0 layout rect), screen rect otherwise. Use this when you don't
 * know the element type — `getRect` is correct only for layout-driven elements.
 */
export function getEffectiveRect(testId: string): { x: number; y: number; width: number; height: number } {
    const screen = getRect(testId)
    if (screen.width > 0 && screen.height > 0) return screen
    const path = getPathBounds(testId)
    return path ?? screen
}

// Simulate user interaction patterns

/** `allowMiss`: a gesture that lands elsewhere returns false instead of throwing. */
export interface GestureOptions {
    allowMiss?: boolean
}

/** Whether a gesture on the element reaches it (#922 H6). Throws on a missing
 *  element or a miss, unless allowMiss. */
function reaches(verb: string, testId: string, allowMiss = false): boolean {
    const receipt = magerie.pressReceipt(testId)
    if (!receipt) {
        if (allowMiss) return false
        getElement(testId)
        throw new Error(`${verb}("${testId}"): no element`)
    }
    if (receipt.reachedTarget || allowMiss) return receipt.reachedTarget
    const where = receipt.landedOn ? `on "${receipt.landedOn}"` : receipt.hit ? "on an element with no testID" : "on nothing"
    const path = receipt.hitPath.length ? ` (path: ${receipt.hitPath.join(" > ")})` : ""
    throw new Error(`${verb}("${testId}") landed ${where}${path} at ${Math.round(receipt.x)},${Math.round(receipt.y)}. Pass { allowMiss: true } if a miss is the point.`)
}

export type PressReceipt = NonNullable<ReturnType<typeof magerie.pressReceipt>>

/** Where a gesture on the element lands, without pressing. */
export function pressReceipt(testId: string): PressReceipt {
    const receipt = magerie.pressReceipt(testId)
    if (receipt) return receipt
    getElement(testId)
    throw new Error(`pressReceipt("${testId}"): no element`)
}

// Click and wait for updates
export function click(testId: string, options?: GestureOptions): boolean {
    const reached = reaches("click", testId, options?.allowMiss)
    magerie.injectClickOnElement(testId)
    flushAll()
    return reached
}

export function doubleClick(testId: string, options?: GestureOptions): boolean {
    const reached = reaches("doubleClick", testId, options?.allowMiss)
    magerie.injectClickOnElement(testId)
    magerie.injectClickOnElement(testId)
    flushAll()
    return reached
}

// Right-click on element (button 2)
export function rightClick(testId: string, options?: GestureOptions): boolean {
    const reached = reaches("rightClick", testId, options?.allowMiss)
    magerie.injectClickOnElement(testId, { button: 2 })
    flushAll()
    return reached
}

// Right-click at screen coordinates (button 2)
export function rightClickAt(x: number, y: number): void {
    magerie.injectClick(x, y, { button: 2 })
    flushAll()
}

// Click at screen coordinates (no testId required). Auto-flushes.
export function clickAt(
    x: number,
    y: number,
    options?: { button?: number; modifiers?: number }
): boolean {
    const result = magerie.injectClick(x, y, options)
    flushAll()
    return result
}

// Move pointer to a screen coordinate (single "move" event). Auto-flushes.
// For multi-step gestures, prefer pointerSequence.
export function moveTo(
    x: number,
    y: number,
    options?: { button?: number; buttons?: number; modifiers?: number }
): boolean {
    const result = magerie.injectPointerEvent("move", x, y, options)
    flushAll()
    return result
}

// A hover: a move with no button held, as the OS sends one. A bare moveTo
// holds the left button (an injected move carries its `button` in
// `buttons`), which code that tells a drag from a hover (the Action Bar's
// rise, a Frame member's hover) reads as a drag. Auto-flushes.
export function hoverAt(x: number, y: number, modifiers?: number): boolean {
    return moveTo(x, y, { buttons: 0, ...(modifiers === undefined ? {} : { modifiers }) })
}

// Drag from one screen point to another (down + intermediate moves + up).
// Auto-flushes. Use this when you don't have a testId or need precise endpoints.
export function dragFromTo(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    options?: { steps?: number; button?: number; modifiers?: number }
): boolean {
    const result = magerie.injectDrag(fromX, fromY, toX, toY, options)
    flushAll()
    return result
}

export interface PointerSequenceEvent {
    type: "down" | "move" | "up" | "cancel"
    x: number
    y: number
    button?: number
    /** The held-buttons mask, when it is not just `button`. */
    buttons?: number
    modifiers?: number
    pointerType?: "mouse" | "pen"
    pressure?: number
    tiltX?: number
    tiltY?: number
    twist?: number
    eraser?: boolean
    /** Seconds (#488). */
    timestamp?: number
}

// Drive an arbitrary sequence of pointer events, then one flush. Use this for
// hover-and-click, multi-segment drags, or gestures that drag()/click() can't
// express. `flush`: "all" (flushAll, the default), "layout" (native layout
// only, no React effects), or "none" (a mid-gesture check of what the events
// alone did) (#922 M15b).
export function pointerSequence(events: PointerSequenceEvent[], options?: { flush?: "all" | "layout" | "none" }): void {
    for (const { type, x, y, ...fields } of events) {
        const opts = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
        magerie.injectPointerEvent(type, x, y, Object.keys(opts).length > 0 ? opts : undefined)
    }
    const flush = options?.flush ?? "all"
    if (flush === "all") flushAll()
    else if (flush === "layout") magerie.flushLayout()
}

// Drag element and wait for updates
export function drag(
    testId: string,
    deltaX: number,
    deltaY: number,
    options?: { steps?: number; button?: number; modifiers?: number; frameMs?: number | null } & GestureOptions
): boolean {
    const reached = reaches("drag", testId, options?.allowMiss)
    const r = getRect(testId)
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    const steps = options?.steps !== undefined && options.steps > 0 ? options.steps : 10
    // A frame between samples, as under a hand (#922 M15c); frameMs: null is the old burst.
    gesture({ button: options?.button, modifiers: options?.modifiers, frameMs: options?.frameMs === undefined ? FRAME_MS : options.frameMs })
        .down(x, y).moveTo(x + deltaX, y + deltaY, { steps }).up().run()
    return reached
}

// Type text into element. Throws when focus does not stay on it or a key
// reaches nothing (#922 H6).
export function type(testId: string, text: string): boolean {
    getElement(testId)
    magerie.setFocusByTestId(testId)
    const focused = magerie.getFocusedTestId() ?? null
    if (focused !== testId) throw new Error(`type("${testId}"): focus went to ${focused ? `"${focused}"` : "nothing"}`)
    if (!magerie.injectType(text)) throw new Error(`type("${testId}", ${JSON.stringify(text)}): some keys reached nothing (no text input, key handler or shortcut took them)`)
    flushAll()
    return true
}

// Clear text input (select all + delete)
export function clearInput(testId: string): void {
    magerie.setFocusByTestId(testId)
    // Select all (Cmd+A)
    magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
    // Delete
    magerie.injectKey("Backspace", "Backspace")
    flushAll()
}

// Scroll element
// Scroll element. Returns whether a handler consumed the wheel.
export function scroll(testId: string, deltaX: number, deltaY: number, options?: GestureOptions): boolean {
    reaches("scroll", testId, options?.allowMiss)
    const result = magerie.injectScrollOnElement(testId, deltaX, deltaY)
    flushAll()
    return result
}

// Hover over element
export function hover(testId: string, options?: GestureOptions): boolean {
    const reached = reaches("hover", testId, options?.allowMiss)
    magerie.injectHoverOnElement(testId)
    flushAll()
    return reached
}

/** Press a key. Returns whether anything took the key-down: the shortcut
 *  handler, a key handler on the focus chain, or the focused text input.
 *  `expectTaken` throws when nothing did (#922 H6). */
export function pressKey(
    key: string,
    code: string,
    modifiers?: number,
    options?: { expectTaken?: boolean; repeat?: number }
): boolean {
    const keyOptions = {
        ...(modifiers ? { modifiers } : {}),
        ...(options?.repeat ? { repeat: options.repeat } : {}),
    }
    const took = magerie.injectKey(key, code, Object.keys(keyOptions).length > 0 ? keyOptions : undefined)
    flushAll()
    if (!took && options?.expectTaken) {
        throw new Error(`pressKey("${key}"): nothing took it (no shortcut, no key handler on the focus chain; focus: ${magerie.getFocusedTestId() ?? "none"})`)
    }
    return took !== null
}

// Simulate file drop on element
/** Drops files at a screen point (#922 M15). */
export function fileDropAt(x: number, y: number, filePaths: string[]): void {
    magerie.injectFileDrop(null, filePaths, { x, y })
    flushAll()
}

// Simulate file drop on element
export function fileDrop(testId: string, filePaths: string[], options?: GestureOptions): boolean {
    const reached = reaches("fileDrop", testId, options?.allowMiss)
    magerie.injectFileDrop(testId, filePaths)
    flushAll()
    return reached
}

// Get computed layout and style info for an element
export function getComputedLayout(testId: string): {
    x: number; y: number; width: number; height: number;
    opacity: number;
    backgroundColor: string | null;
    borderWidth: number;
    borderRadius: number;
    visible: boolean;
} {
    const el = getElement(testId)
    const rect = el.getScreenRect()
    return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        opacity: el.getOpacity?.() ?? (el.getStyle("opacity") as number) ?? 1,
        backgroundColor: (el.getStyle("backgroundColor") as string) ?? null,
        borderWidth: (el.getStyle("borderWidth") as number) ?? 0,
        borderRadius: (el.getStyle("borderRadius") as number) ?? 0,
        visible: rect.width > 0 && rect.height > 0,
    }
}

// Frame debugger integration
export function captureAndDiff(action: () => void, opts?: CaptureOptions): FrameDiff {
    const before = captureFrame(opts)
    action()
    flushAll()
    const after = captureFrame(opts)
    return diffFrames(before, after)
}

// Visibility Inspection (Item 1)

export interface VisibilityResult {
    /** Whether the element is practically visible to a user */
    visible: boolean
    /** Reasons the element is not visible (empty if visible) */
    reasons: string[]
    /** Product of opacity through the parent chain (0-1) */
    effectiveOpacity: number
    /** True if a parent with overflow:hidden clips this element out of view */
    isClipped: boolean
    /** True if entirely outside the viewport */
    isOffScreen: boolean
    /** True if hitTestAt the element center returns a different element */
    isOccluded: boolean
    /** TestID of the occluding element, if any */
    occludedBy: string | null
}

/**
 * Determine whether an element is actually visible to the user.
 * Checks: zero dimensions, opacity chain, off-screen position, overflow clipping, and occlusion.
 */
export function getVisibility(testId: string): VisibilityResult {
    const reasons: string[] = []
    let effectiveOpacity = 1
    let isClipped = false
    let isOffScreen = false
    let isOccluded = false
    let occludedBy: string | null = null

    const el = getElement(testId)
    const rect = el.getScreenRect()

    // 1. Zero dimensions
    if (rect.width <= 0 || rect.height <= 0) {
        reasons.push("zero dimensions")
    }

    // 2. Opacity — walk the snapshot tree to compute effective opacity
    const snapshot = magerie.snapshotElementTree() as import("../../src/frame-debugger/types").ElementSnapshot
    if (snapshot) {
        const parentChain = findParentChain(snapshot, testId)
        for (const node of parentChain) {
            effectiveOpacity *= node.opacity
        }
    }
    if (effectiveOpacity <= 0) {
        reasons.push("zero opacity in parent chain")
    } else if (effectiveOpacity < 0.01) {
        reasons.push(`near-zero effective opacity (${effectiveOpacity.toFixed(4)})`)
    }

    // 3. Off-screen — compare against viewport (root element rect)
    if (snapshot) {
        const viewW = snapshot.rect.w
        const viewH = snapshot.rect.h
        if (rect.x + rect.width < 0 || rect.x > viewW ||
            rect.y + rect.height < 0 || rect.y > viewH) {
            isOffScreen = true
            reasons.push("off-screen")
        }
    }

    // 4. Overflow clipping — an ancestor hides the element only when it
    //    ACTUALLY clips (`overflow: "hidden"`, reported as `clipsChildren`) AND
    //    the element falls entirely outside it. This used to assume every
    //    non-containing ancestor clipped, because the snapshot carried no
    //    overflow information; `visible` is the default, so that
    //    false-negatived every below-node panel - title pills, the timeline
    //    inspector, the material light panel - which all hang outside a
    //    non-clipping positioned parent by design (#582).
    if (snapshot && rect.width > 0 && rect.height > 0) {
        const parentChain = findParentChain(snapshot, testId)
        for (const ancestor of parentChain) {
            if (ancestor.testId === testId) continue
            // Older snapshots (and any mock) omit the flag. Treat that as
            // non-clipping: a false "visible" is a weaker failure than a false
            // "hidden", which blocks a correct assertion outright.
            if (ancestor.clipsChildren !== true) continue
            const ar = ancestor.rect
            // Check if element is completely outside this ancestor's bounds
            if (rect.x + rect.width <= ar.x || rect.x >= ar.x + ar.w ||
                rect.y + rect.height <= ar.y || rect.y >= ar.y + ar.h) {
                if (ar.w > 0 && ar.h > 0) {
                    isClipped = true
                    reasons.push(`clipped by ancestor${ancestor.testId ? ` "${ancestor.testId}"` : ""}`)
                    break
                }
            }
        }
    }

    // 5. Occlusion: what a press at the centre lands on (#922 H6, H7), named
    //    even when the deepest hit is not. An element that takes no press is
    //    drawn over whatever the press reaches, so hit testing cannot judge
    //    it, nor a translucent cover: toBePainted reads the pixels.
    if (rect.width > 0 && rect.height > 0 && effectiveOpacity > 0 && !isOffScreen && !isClipped) {
        const receipt = magerie.pressReceipt(testId)
        if (receipt && receipt.hit && !receipt.reachedTarget && !receipt.passesThrough) {
            isOccluded = true
            occludedBy = receipt.landedOn
            reasons.push(`occluded by ${receipt.landedOn ? `"${receipt.landedOn}"` : "an element with no testID"}`)
        }
    }

    return {
        visible: reasons.length === 0,
        reasons,
        effectiveOpacity,
        isClipped,
        isOffScreen,
        isOccluded,
        occludedBy,
    }
}

/** Walk the snapshot tree to find the chain of ancestors from root to the target testId. */
function findParentChain(
    tree: import("../../src/frame-debugger/types").ElementSnapshot,
    targetTestId: string
): import("../../src/frame-debugger/types").ElementSnapshot[] {
    const chain: import("../../src/frame-debugger/types").ElementSnapshot[] = []

    function walk(node: import("../../src/frame-debugger/types").ElementSnapshot): boolean {
        chain.push(node)
        if (node.testId === targetTestId) return true
        for (const child of node.children) {
            if (walk(child)) return true
        }
        chain.pop()
        return false
    }

    walk(tree)
    return chain
}

// Text Readability (Item 4)

type RGB = { r: number; g: number; b: number }
type Snapshot = import("../../src/frame-debugger/types").ElementSnapshot

export interface TextReadabilityResult {
    /** WCAG contrast ratio (1.0 to 21.0); 0 when the ground is unknown or the text invisible */
    contrastRatio: number
    /** Meets WCAG AA (>= 4.5:1 normal text, >= 3:1 large text); false when unknown or invisible */
    meetsAA: boolean
    /** Meets WCAG AAA (>= 7:1 normal text, >= 4.5:1 large text); false when unknown or invisible */
    meetsAAA: boolean
    /** Whether text qualifies as "large" (>= 18pt or >= 14pt bold) */
    isLargeText: boolean
    /** No letter or digit (✕, ▶): held to 3:1 at either level, as textContrastOf does */
    isIconGlyph: boolean
    /** The text colour as it reaches the screen, every opacity above it included (0-255) */
    textColor: RGB
    /** The ground under it, composited in paint order (0-255); meaningless when `groundUnknown` */
    backgroundColor: RGB
    /** What the fill model cannot reduce to one colour ("gradient", "image", "backdrop blur", ...):
     *  neither a pass nor a failure (#922 H8) */
    groundUnknown: string | null
    /** Nothing of the text reaches the screen: zero opacity above it, or clipped away */
    invisible: boolean
    /** Inside an inactive control (a disabled Pressable): exempt, as WCAG has it */
    inactive: boolean
    /** Font size in points */
    fontSize: number
    /** Whether text extends beyond its container bounds */
    isClipped: boolean
}

/** WCAG contrast ratio of two opaque colours (0-255). */
export function contrastRatio(a: RGB, b: RGB): number {
    const la = relativeLuminance(a.r / 255, a.g / 255, a.b / 255)
    const lb = relativeLuminance(b.r / 255, b.g / 255, b.b / 255)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

export interface TextContrast {
    verdict: "pass" | "fail" | "unknown" | "invisible" | "inactive"
    /** The deciding run's ratio; 0 when unknown or invisible */
    ratio: number
    ink: RGB
    ground: RGB
    unknown: string | null
    isLargeText: boolean
}

/** A Text with no letter or digit (✕, ▶, ⌘) is an icon glyph: WCAG holds it to
 *  the 3:1 of graphical objects, not to text's 4.5:1 (#922 H8). */
export function isIconGlyph(text: string): boolean {
    return text.trim().length > 0 && !/[\p{L}\p{N}]/u.test(text)
}

/** A snapshot Text node's composited colours (snapshotElementTree({ colors: true }),
 *  #922 H8) against WCAG `level`. The worst run decides: a failing run fails the
 *  text; otherwise an unknown ground makes it unknown; otherwise it passes. An
 *  icon glyph needs 3:1 at either level; an inactive control is exempt. Null when
 *  the node carries no colours (not a Text, or colours not asked for). */
export function textContrastOf(node: Snapshot, level: "AA" | "AAA" = "AA"): TextContrast | null {
    const colors = node.colors
    if (!colors) return null
    const isLargeText = colors.fontSize >= 18 || (colors.fontSize >= 14 && colors.fontWeight >= 700)
    const threshold = node.text && isIconGlyph(node.text) ? 3
        : level === "AA" ? (isLargeText ? 3 : 4.5) : (isLargeText ? 4.5 : 7)
    const none = { r: 0, g: 0, b: 0 }
    const invisible: TextContrast = { verdict: "invisible", ratio: 0, ink: none, ground: none, unknown: null, isLargeText }
    if (colors.invisible) return invisible
    if (colors.inactive) return { ...invisible, verdict: "inactive" }
    let worst: TextContrast | null = null
    let unknown: TextContrast | null = null
    for (const run of colors.runs) {
        if (run.unknown || !run.ground) {
            unknown ??= { verdict: "unknown", ratio: 0, ink: run.ink, ground: none, unknown: run.unknown ?? "unknown", isLargeText }
            continue
        }
        const ratio = contrastRatio(run.ink, run.ground)
        if (!worst || ratio < worst.ratio) {
            worst = { verdict: ratio >= threshold ? "pass" : "fail", ratio, ink: run.ink, ground: run.ground, unknown: null, isLargeText }
        }
    }
    if (worst?.verdict === "fail") return worst
    return unknown ?? worst ?? invisible
}

/**
 * Compute WCAG contrast ratio and readability metrics for a text element.
 *
 * Without `bgTestId` the colours are what reaches the screen: the text colour and
 * the ground under it, composited natively in paint order with every opacity on
 * the way down (#922 H8). A ground the model cannot reduce to one colour comes
 * back as `groundUnknown`, never as a guess.
 *
 * @param testId - TestID of a Text element
 * @param bgTestId - Optional testID of the background element: compares the text's
 *                   own colour with that element's backgroundColor, uncomposited.
 */
export function getTextReadability(testId: string, bgTestId?: string): TextReadabilityResult {
    const el = getElement(testId) as NativeElement & Partial<TextElement>
    const rect = el.getScreenRect()

    // Get font size — use native getFontSize() if available
    const fontSize = typeof el.getFontSize === "function" ? el.getFontSize() : ((el.getStyle("fontSize") as number) ?? 14)

    // Determine if "large text" — 18pt+ or 14pt+ bold
    const fontWeight = typeof el.getFontWeight === "function" ? el.getFontWeight() : ((el.getStyle("fontWeight") as number) ?? 400)
    const isBold = typeof fontWeight === "number" ? fontWeight >= 700 : fontWeight === "bold"
    const isLargeText = fontSize >= 18 || (fontSize >= 14 && isBold)

    const snapshot = magerie.snapshotElementTree({ colors: !bgTestId })
    const chain = snapshot ? findParentChain(snapshot, testId) : []

    let textColor: RGB
    let bgColor: RGB
    let groundUnknown: string | null = null
    let invisible = false
    let inactive = false
    if (bgTestId) {
        // The caller names the ground: the element's own colour against it.
        if (typeof el.getTextColor === "function") {
            const tc = el.getTextColor()
            textColor = { r: Math.round(tc.r * 255), g: Math.round(tc.g * 255), b: Math.round(tc.b * 255) }
        } else {
            const textColorRaw = el.getStyle("textColor") as string | null
            textColor = textColorRaw ? parseHexColor(textColorRaw) : { r: 255, g: 255, b: 255 }
        }
        const bgHex = getElement(bgTestId).getStyle("backgroundColor") as string | null
        bgColor = bgHex ? parseHexColor(bgHex) : { r: 0, g: 0, b: 0 }
    } else {
        const node = chain.length > 0 ? chain[chain.length - 1] : null
        const read = node ? textContrastOf(node) : null
        if (!read) throw new Error(`getTextReadability: "${testId}" is not a Text, so the snapshot has no colours for it`)
        textColor = read.ink
        bgColor = read.ground
        groundUnknown = read.unknown
        invisible = read.verdict === "invisible"
        inactive = read.verdict === "inactive"
    }

    const ratio = groundUnknown || invisible || inactive ? 0 : contrastRatio(textColor, bgColor)
    const text = chain.length > 0 ? chain[chain.length - 1].text : undefined
    const iconGlyph = !!text && isIconGlyph(text)
    const aaThreshold = iconGlyph ? 3.0 : isLargeText ? 3.0 : 4.5
    const aaaThreshold = iconGlyph ? 3.0 : isLargeText ? 4.5 : 7.0

    // Check if text is clipped by its container
    let isClipped = false
    if (chain.length >= 2) {
        // Check immediate parent (container) — if text extends beyond, it's clipped
        isClipped = extendsPast(rect, chain[chain.length - 2].rect)
    }

    return {
        contrastRatio: Math.round(ratio * 100) / 100,
        meetsAA: ratio > 0 && ratio >= aaThreshold,
        meetsAAA: ratio > 0 && ratio >= aaaThreshold,
        isLargeText,
        isIconGlyph: iconGlyph,
        textColor,
        backgroundColor: bgColor,
        groundUnknown,
        invisible,
        inactive,
        fontSize,
        isClipped,
    }
}

/** A text rect reaching past its container's (1px slack on the far edges). */
export function extendsPast(
    rect: { x: number; y: number; width: number; height: number },
    container: { x: number; y: number; w: number; h: number },
): boolean {
    return rect.x < container.x || rect.y < container.y ||
        rect.x + rect.width > container.x + container.w + 1 ||
        rect.y + rect.height > container.y + container.h + 1
}

export interface TextTruncationResult {
    /** True when single-line-clamped text cannot show its full content (ellipsized or hard-clipped). */
    isTruncated: boolean
    /** Width of the full text as one unwrapped line, in px. -1 if the text engine could not measure. */
    naturalWidth: number
    /** Content width actually available to the text (element box minus horizontal padding), in px. */
    availableWidth: number
    /** The element's numberOfLines clamp: 1 = single line, 0 = unlimited (wraps freely). */
    maxLines: number
    /** The element's full text content. */
    text: string
}

/**
 * Detect single-line text truncation / ellipsis that every rect-based check misses.
 *
 * A label too long for its container is ellipsized ("Some long lab...") or
 * hard-clipped, but its rect stays *inside* the container, so toBeVisible /
 * toBeInsideOf / auditLayout("overflow") stay green. This compares the
 * natural (unwrapped) text width with the width available to the element.
 *
 * Available is the laid-out box width minus horizontal padding: a
 * fit-to-content text sizes its box to measureText's measure, so natural ==
 * available and nothing false-fires; only a width-constrained box (natural >
 * available) flags. It also sidesteps trailing-whitespace advance differences
 * between measureText and glyph bounds.
 *
 * Single-line means numberOfLines === 1, the clamp that ellipsizes (tabs, tree
 * rows, node titles, filenames). numberOfLines === 0 wraps instead of clipping
 * and is never flagged; clamps above 1 are out of scope. Returns naturalWidth
 * === -1 when the text engine is not initialized (call magerie.forceRender()
 * first).
 */
export function getTextTruncation(testId: string): TextTruncationResult {
    const el = getElement(testId) as ReturnType<typeof magerie.findElementByTestId> & {
        getText?: () => string
        getNumberOfLines?: () => number
        getFontSize?: () => number
        getFontWeight?: () => number
        getFontFamily?: () => string
    }

    const empty: TextTruncationResult = { isTruncated: false, naturalWidth: 0, availableWidth: 0, maxLines: 0, text: "" }

    // Not a text element, or no measurable content.
    if (typeof el.getText !== "function") return empty
    const text = el.getText()
    if (!text || text.trim().length === 0) return empty

    // numberOfLines === 1 is the single-line clamp that ellipsizes. Anything
    // else (0 = wraps freely, or a multi-line clamp) is not single-line
    // truncation, so fail safe and don't flag.
    const maxLines = typeof el.getNumberOfLines === "function" ? el.getNumberOfLines() : 0
    if (maxLines !== 1) return { ...empty, text, maxLines }

    // Resolve the font for the measure — mirror getTextReadability's getter/fallback pattern.
    const fontSize = typeof el.getFontSize === "function" ? el.getFontSize() : ((el.getStyle("fontSize") as number) ?? 14)
    const fontWeight = typeof el.getFontWeight === "function" ? el.getFontWeight() : ((el.getStyle("fontWeight") as number) ?? 400)
    const fontFamilyRaw = typeof el.getFontFamily === "function" ? el.getFontFamily() : (el.getStyle("fontFamily") as string | undefined)
    const fontFamily = fontFamilyRaw || undefined

    const measured = magerie.measureText(text, { fontSize, fontWeight, fontFamily })
    if (!measured) return { ...empty, text, maxLines, naturalWidth: -1 } // text engine not ready
    const naturalWidth = measured.width

    // Content width available to the text = box width minus horizontal padding.
    const box = el.getScreenRect()
    const padL = (el.getStyle("paddingLeft") as number) || 0
    const padR = (el.getStyle("paddingRight") as number) || 0
    const availableWidth = box.width - padL - padR

    const isTruncated = naturalWidth > availableWidth + 1

    return { isTruncated, naturalWidth, availableWidth, maxLines, text }
}

/** Parse a hex color string (e.g., "#ff0000" or "#f00") to RGB 0-255. */
function parseHexColor(hex: string): { r: number; g: number; b: number } {
    hex = hex.replace("#", "")
    if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
    }
    return {
        r: parseInt(hex.substring(0, 2), 16),
        g: parseInt(hex.substring(2, 4), 16),
        b: parseInt(hex.substring(4, 6), 16),
    }
}

/** WCAG relative luminance from linear sRGB (0-1 range input). */
function relativeLuminance(r: number, g: number, b: number): number {
    const linearize = (c: number) => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

// Scroll State Inspection (Item 5)

export interface ScrollState {
    /** Current scroll offset */
    scrollOffset: { x: number; y: number }
    /** Visible area dimensions */
    viewportSize: { width: number; height: number }
    /** Estimated content size (bounding box of children) */
    contentSize: { width: number; height: number }
    /** Normalized scroll progress (0-1) */
    scrollProgress: { x: number; y: number }
    /** Whether content exceeds viewport in each direction */
    isScrollable: { x: boolean; y: boolean }
    /** TestIDs of children whose screen rects intersect the scroll viewport */
    visibleChildTestIds: string[]
    /** Directional scroll availability */
    canScrollUp: boolean
    canScrollDown: boolean
    canScrollLeft: boolean
    canScrollRight: boolean
}

/**
 * Query the scroll state of a scrollable container element.
 * Returns viewport, content size, visible children, and scroll progress.
 */
export function getScrollState(testId: string): ScrollState {
    const el = getElement(testId)
    const rect = el.getScreenRect()
    const offset = el.getScrollOffset()

    const viewportSize = { width: rect.width, height: rect.height }

    // Estimate content size from children's positions
    const snapshot = magerie.snapshotElementTree() as import("../../src/frame-debugger/types").ElementSnapshot
    let contentWidth = rect.width
    let contentHeight = rect.height
    const visibleChildTestIds: string[] = []

    if (snapshot) {
        // Find the scroll container in the snapshot tree
        const containerNode = snapshot.testId === testId
            ? snapshot
            : findNodeByTestId(snapshot, testId)

        if (containerNode) {
            // Compute content extent from children
            for (const child of containerNode.children) {
                // Children's rects are in screen space; adjust for scroll offset
                const childRight = (child.rect.x - rect.x + offset.x) + child.rect.w
                const childBottom = (child.rect.y - rect.y + offset.y) + child.rect.h
                contentWidth = Math.max(contentWidth, childRight)
                contentHeight = Math.max(contentHeight, childBottom)

                // Check if child is visible in viewport
                collectVisibleChildren(child, rect, visibleChildTestIds)
            }
        }
    }

    const contentSize = { width: contentWidth, height: contentHeight }
    const maxScrollX = Math.max(0, contentWidth - viewportSize.width)
    const maxScrollY = Math.max(0, contentHeight - viewportSize.height)

    return {
        scrollOffset: offset,
        viewportSize,
        contentSize,
        scrollProgress: {
            x: maxScrollX > 0 ? offset.x / maxScrollX : 0,
            y: maxScrollY > 0 ? offset.y / maxScrollY : 0,
        },
        isScrollable: {
            x: contentWidth > viewportSize.width,
            y: contentHeight > viewportSize.height,
        },
        visibleChildTestIds,
        canScrollUp: offset.y > 0,
        canScrollDown: offset.y < maxScrollY,
        canScrollLeft: offset.x > 0,
        canScrollRight: offset.x < maxScrollX,
    }
}

/** Find a node by testId in the snapshot tree. */
function findNodeByTestId(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    testId: string
): import("../../src/frame-debugger/types").ElementSnapshot | null {
    if (node.testId === testId) return node
    for (const child of node.children) {
        const found = findNodeByTestId(child, testId)
        if (found) return found
    }
    return null
}

/** Recursively collect testIDs of children visible within the viewport rect. */
function collectVisibleChildren(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    viewportRect: { x: number; y: number; width: number; height: number },
    result: string[]
): void {
    if (node.testId && node.rect.w > 0 && node.rect.h > 0) {
        // Check if child screen rect intersects the viewport
        const intersects =
            node.rect.x < viewportRect.x + viewportRect.width &&
            node.rect.x + node.rect.w > viewportRect.x &&
            node.rect.y < viewportRect.y + viewportRect.height &&
            node.rect.y + node.rect.h > viewportRect.y
        if (intersects) {
            result.push(node.testId)
        }
    }
    for (const child of node.children) {
        collectVisibleChildren(child, viewportRect, result)
    }
}

// Promise Rejection Helper (Item 6)

/**
 * Await a promise and convert rejection to a test failure.
 * Use this to catch fire-and-forget async operations that might reject silently.
 *
 * @example
 * await expectResolved(someAsyncOperation())
 */
export async function expectResolved<T>(promise: Promise<T>): Promise<T> {
    return promise.catch(e => {
        throw new Error(
            `Promise rejected unexpectedly: ${e instanceof Error ? e.message : String(e)}`
        )
    })
}

/** How many shards this run was split into (1 when serial). Baked in by
 *  `js/build.js` as the `__TEST_SHARD__` define; see js/tests/README.md. */
export function shardCount(): number {
    const raw = testShardDefine()
    if (!raw) return 1
    const total = parseInt(raw.split("/")[1], 10)
    return isNaN(total) || total < 1 ? 1 : total
}

/**
 * Scale a real-time polling budget by the shard count (#590).
 *
 * Under `--parallel N`, N processes share one GPU and one video codec, so
 * work that settles in 300ms idle can take seconds, and an 8s budget generous
 * serially becomes a coin flip. This scales patience with contention and
 * leaves the CORRECTNESS gate alone: callers still poll for a settled
 * predicate on the frame they expect, and a broken test still fails, later.
 *
 * Not a fix for a wrong or missing predicate: see the `samplePlaybackAt` note
 * in video-timeline-transitions.test.tsx for why a bare "non-black" gate is
 * unsound however long it waits.
 */
export function pollBudget(serialMs: number): number {
    return serialMs * shardCount()
}
