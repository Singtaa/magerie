// Layout & Style Testing Utilities
//
// Ergonomic assertions for verifying element layout, style, visibility,
// and accessibility. Built on top of existing getVisibility(), getTextReadability(),
// getStyle(), and getScreenRect() APIs.
//
// Usage:
//   expectElement("btn").toBeVisible()
//   expectElement("btn").toHaveStyle({ backgroundColor: "#e94560" })
//   expectElement("btn").toHaveRect({ width: { min: 40 }, height: 32 })
//   expectElement("btn").toBeInsideOf("container")
//   expectElement("icon").toBeRightOf("label")
//   expectElement("label").toMeetWCAG("AA")
//
//   const issues = auditLayout()  // crawl tree for common layout problems
//   expect(issues).toHaveLength(0)
//
// NOTE: expectElement(testId) throws if the element does not exist in the tree,
// even with .not. To test conditional rendering, use elementExists(testId) instead.

import { getElement, getRect, getEffectiveRect, getVisibility, getTextReadability, getTextTruncation, elementExists, textContrastOf, extendsPast, flushAll } from "./utils"
import { contrastAllowlist } from "./contrast-allowlist"
import type { VisibilityResult, TextReadabilityResult } from "./utils"

// ElementExpectation — ergonomic layout/style assertions on a single element

/** Constraint for a numeric value: exact match, min, max, or range */
export type NumericConstraint = number | { min?: number; max?: number }

/** Constraint for rect dimensions */
export interface RectConstraint {
    x?: NumericConstraint
    y?: NumericConstraint
    width?: NumericConstraint
    height?: NumericConstraint
}

function checkNumeric(actual: number, constraint: NumericConstraint, label: string): string | null {
    if (typeof constraint === "number") {
        if (Math.abs(actual - constraint) > 0.5) {
            return `${label}: expected ${constraint}, got ${actual}`
        }
    } else {
        if (constraint.min !== undefined && actual < constraint.min - 0.5) {
            return `${label}: expected >= ${constraint.min}, got ${actual}`
        }
        if (constraint.max !== undefined && actual > constraint.max + 0.5) {
            return `${label}: expected <= ${constraint.max}, got ${actual}`
        }
    }
    return null
}

export class ElementExpectation {
    private negated = false

    constructor(private testId: string) {
        // Verify element exists immediately — throws if not found.
        // This means .not matchers also require the element to exist.
        // Use elementExists(testId) to test conditional rendering.
        getElement(testId)
    }

    get not(): ElementExpectation {
        const neg = new ElementExpectation(this.testId)
        neg.negated = !this.negated
        return neg
    }

    private assert(condition: boolean, message: string): void {
        const pass = this.negated ? !condition : condition
        if (!pass) {
            throw new Error(`expectElement("${this.testId}"): ${message}`)
        }
    }

    /** toMeetWCAG on a container: every visible Text inside it, by its path. */
    private textsMeetWCAG(container: import("../../src/frame-debugger/types").ElementSnapshot, level: "AA" | "AAA"): void {
        const fails: string[] = []
        const unknown: string[] = []
        let judged = 0
        walkTree(container, (node, ancestors) => {
            if (node.type !== "Text" || !node.text?.trim() || node.rect.w <= 0 || node.rect.h <= 0) return
            const read = textContrastOf(node, level)
            if (!read || read.verdict === "invisible" || read.verdict === "inactive") return
            const where = node.testId ?? pathOf(node, ancestors)
            judged++
            if (read.verdict === "unknown") unknown.push(`${where} (${read.unknown})`)
            else if (read.verdict === "fail") {
                fails.push(`${where}: ${read.ratio.toFixed(2)} (text: rgb(${read.ink.r},${read.ink.g},${read.ink.b}), ` +
                           `bg: rgb(${read.ground.r},${read.ground.g},${read.ground.b}))`)
            }
        })
        // Neither a pass nor a failure, so neither form of the matcher holds.
        if (judged === 0) throw new Error(`toMeetWCAG("${this.testId}"): no visible Text inside it to judge`)
        if (unknown.length > 0) {
            throw new Error(`toMeetWCAG("${this.testId}"): the ground is unknown under ${unknown.join(", ")}: read pixels`)
        }
        this.assert(
            fails.length === 0,
            this.negated
                ? `expected some text inside NOT to meet WCAG ${level}, but all ${judged} do`
                : `text fails WCAG ${level}: ${fails.join("; ")}`
        )
    }

    /**
     * Assert the element is visible to the user.
     * Checks: non-zero size, opacity chain, on-screen, not clipped, not occluded.
     */
    toBeVisible(): void {
        const vis = getVisibility(this.testId)
        this.assert(
            vis.visible,
            this.negated
                ? "expected element to NOT be visible, but it is"
                : `expected element to be visible, but: ${vis.reasons.join(", ")}`
        )
    }

    /**
     * Assert the element puts pixels on screen (#922 H7): of a grid of points
     * over it, at least `minInkFraction` change when it is not drawn. Covered,
     * under a click-through overlay, transparent, or drawing nothing: fails.
     * Renders twice.
     */
    toBePainted(options: { perSide?: number; minInkFraction?: number } = {}): void {
        const minInk = options.minInkFraction ?? 0.05
        const result = magerie.paintedFraction(this.testId, options.perSide ?? 3)
        if (!result) throw new Error(`toBePainted: no element "${this.testId}"`)
        const fraction = result.samples > 0 ? result.inked / result.samples : 0
        const painted = result.samples > 0 && fraction >= minInk
        const r = getRect(this.testId)
        const top = magerie.paintedElementsAt(r.x + r.width / 2, r.y + r.height / 2)
        this.assert(
            painted,
            this.negated
                ? `expected "${this.testId}" NOT to be painted, but ${result.inked}/${result.samples} points show it`
                : result.samples === 0
                    ? `expected "${this.testId}" to be painted, but no point of it is on screen (${result.unreadable} unreadable)`
                    : `expected "${this.testId}" to be painted, but ${result.inked}/${result.samples} points change without it (min ${minInk}); drawn at its centre, back to front: ${top.join(", ") || "nothing"}`
        )
    }

    /**
     * Assert element rect matches constraints.
     * Each field can be an exact number (±0.5 tolerance) or { min?, max? }.
     *
     * @example
     * expectElement("btn").toHaveRect({ width: { min: 40 }, height: 32 })
     * expectElement("box").toHaveRect({ x: 0, y: 0, width: 100, height: 100 })
     */
    toHaveRect(constraint: RectConstraint): void {
        const rect = getEffectiveRect(this.testId)
        const failures: string[] = []

        if (constraint.x !== undefined) {
            const err = checkNumeric(rect.x, constraint.x, "x")
            if (err) failures.push(err)
        }
        if (constraint.y !== undefined) {
            const err = checkNumeric(rect.y, constraint.y, "y")
            if (err) failures.push(err)
        }
        if (constraint.width !== undefined) {
            const err = checkNumeric(rect.width, constraint.width, "width")
            if (err) failures.push(err)
        }
        if (constraint.height !== undefined) {
            const err = checkNumeric(rect.height, constraint.height, "height")
            if (err) failures.push(err)
        }

        this.assert(
            failures.length === 0,
            this.negated
                ? "expected rect NOT to match constraints, but it does"
                : `rect mismatch — ${failures.join("; ")} (actual: ${JSON.stringify(rect)})`
        )
    }

    /**
     * Assert element has non-zero width and height (not collapsed).
     */
    toHaveNonZeroSize(): void {
        const rect = getRect(this.testId)
        this.assert(
            rect.width > 0 && rect.height > 0,
            this.negated
                ? `expected zero size, but got ${rect.width}x${rect.height}`
                : `expected non-zero size, but got ${rect.width}x${rect.height}`
        )
    }

    /**
     * Assert style properties match expected values.
     * Uses getStyle() per property. Hex colors are compared case-insensitively.
     *
     * @example
     * expectElement("btn").toHaveStyle({ backgroundColor: "#e94560", borderRadius: 6 })
     */
    toHaveStyle(expected: Record<string, unknown>): void {
        const el = getElement(this.testId)
        const failures: string[] = []

        for (const [prop, expectedValue] of Object.entries(expected)) {
            const actual = el.getStyle(prop)
            if (!styleValuesMatch(actual, expectedValue)) {
                failures.push(`${prop}: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actual)}`)
            }
        }

        this.assert(
            failures.length === 0,
            this.negated
                ? "expected styles NOT to match, but they do"
                : `style mismatch — ${failures.join("; ")}`
        )
    }

    /**
     * Assert this element's rect is fully contained within the parent's rect.
     */
    toBeInsideOf(parentTestId: string): void {
        const child = getRect(this.testId)
        const parent = getRect(parentTestId)

        const inside =
            child.x >= parent.x - 0.5 &&
            child.y >= parent.y - 0.5 &&
            child.x + child.width <= parent.x + parent.width + 0.5 &&
            child.y + child.height <= parent.y + parent.height + 0.5

        this.assert(
            inside,
            this.negated
                ? `expected element NOT to be inside "${parentTestId}", but it is`
                : `expected element to be inside "${parentTestId}" ` +
                  `(child: ${fmtRect(child)}, parent: ${fmtRect(parent)})`
        )
    }

    /**
     * Assert this element's vertical or horizontal center aligns with another element.
     *
     * @param otherTestId - Element to align with
     * @param axis - "centerX" or "centerY"
     * @param tolerance - Pixel tolerance (default: 1)
     */
    toBeAlignedWith(otherTestId: string, axis: "centerX" | "centerY", tolerance = 1): void {
        const a = getRect(this.testId)
        const b = getRect(otherTestId)

        let aCenter: number, bCenter: number
        if (axis === "centerX") {
            aCenter = a.x + a.width / 2
            bCenter = b.x + b.width / 2
        } else {
            aCenter = a.y + a.height / 2
            bCenter = b.y + b.height / 2
        }

        const diff = Math.abs(aCenter - bCenter)
        this.assert(
            diff <= tolerance,
            this.negated
                ? `expected ${axis} NOT to align with "${otherTestId}", but diff is only ${diff.toFixed(1)}px`
                : `expected ${axis} to align with "${otherTestId}" (diff: ${diff.toFixed(1)}px, tolerance: ${tolerance}px)`
        )
    }

    /**
     * Assert this element is positioned to the right of another element.
     * Checks that this element's left edge is at or beyond the other's right edge.
     *
     * @param otherTestId - Element that should be to the left
     * @param gap - Optional gap constraint (exact or { min?, max? })
     */
    toBeRightOf(otherTestId: string, gap?: NumericConstraint): void {
        const a = getRect(this.testId)
        const b = getRect(otherTestId)
        const actualGap = a.x - (b.x + b.width)

        this.assert(
            actualGap >= -0.5,
            this.negated
                ? `expected element NOT to be right of "${otherTestId}", but it is (gap: ${actualGap.toFixed(1)}px)`
                : `expected element to be right of "${otherTestId}" ` +
                  `(this.x=${a.x}, other.right=${b.x + b.width}, gap: ${actualGap.toFixed(1)}px)`
        )

        if (gap !== undefined && !this.negated) {
            const gapErr = checkNumeric(actualGap, gap, "gap")
            if (gapErr) {
                throw new Error(`expectElement("${this.testId}"): right of "${otherTestId}" but ${gapErr}`)
            }
        }
    }

    /**
     * Assert this element is positioned below another element.
     * Checks that this element's top edge is at or beyond the other's bottom edge.
     *
     * @param otherTestId - Element that should be above
     * @param gap - Optional gap constraint (exact or { min?, max? })
     */
    toBeBelowOf(otherTestId: string, gap?: NumericConstraint): void {
        const a = getRect(this.testId)
        const b = getRect(otherTestId)
        const actualGap = a.y - (b.y + b.height)

        this.assert(
            actualGap >= -0.5,
            this.negated
                ? `expected element NOT to be below "${otherTestId}", but it is (gap: ${actualGap.toFixed(1)}px)`
                : `expected element to be below "${otherTestId}" ` +
                  `(this.y=${a.y}, other.bottom=${b.y + b.height}, gap: ${actualGap.toFixed(1)}px)`
        )

        if (gap !== undefined && !this.negated) {
            const gapErr = checkNumeric(actualGap, gap, "gap")
            if (gapErr) {
                throw new Error(`expectElement("${this.testId}"): below "${otherTestId}" but ${gapErr}`)
            }
        }
    }

    /**
     * Assert this element's rect does not overlap another element's rect.
     * Use for catching z-order/occlusion bugs where a modal, tooltip, or
     * dropdown ends up covering content it shouldn't.
     *
     * A child that is fully inside a parent still "overlaps" geometrically,
     * so pass the parent/child pair to `.not` matchers instead if that's
     * what you want to assert (toBeInsideOf is usually clearer).
     */
    toNotOverlapWith(otherTestId: string): void {
        const a = getRect(this.testId)
        const b = getRect(otherTestId)
        const overlap = overlapArea(a, b)

        this.assert(
            overlap <= 0,
            this.negated
                ? `expected element to overlap with "${otherTestId}", but rects are disjoint ` +
                  `(a: ${fmtRect(a)}, b: ${fmtRect(b)})`
                : `expected element NOT to overlap with "${otherTestId}", but they share ${overlap.toFixed(1)}px² ` +
                  `(a: ${fmtRect(a)}, b: ${fmtRect(b)})`
        )
    }

    /**
     * Assert this text element's content is not truncated / ellipsized: a
     * label the engine clips to "Some long lab..." in a too-narrow container.
     * Its rect stays inside its parent, so toBeVisible, toBeInsideOf and
     * auditLayout("overflow") stay green; this is the one matcher that fails
     * on it. Single-line truncation only (see getTextTruncation).
     */
    toNotBeTruncated(): void {
        const t = getTextTruncation(this.testId)
        if (t.naturalWidth === -1) {
            throw new Error(
                `expectElement("${this.testId}").toNotBeTruncated(): text engine not initialized — ` +
                `call magerie.forceRender() (or advanceFrames) before asserting.`
            )
        }
        this.assert(
            !t.isTruncated,
            this.negated
                ? `expected text to be truncated, but it fits ("${t.text}" needs ${t.naturalWidth.toFixed(0)}px, has ${t.availableWidth.toFixed(0)}px)`
                : `text is truncated — "${t.text}" needs ${t.naturalWidth.toFixed(0)}px but only ` +
                  `${t.availableWidth.toFixed(0)}px is available on its single line`
        )
    }

    /**
     * Assert text element meets WCAG contrast requirements. On a container
     * (a button, a dialog), every Text inside it, tagged or not (#922 H8).
     *
     * @param level - "AA" (default) or "AAA"
     * @param bgTestId - Optional background element testID (a Text only)
     */
    toMeetWCAG(level: "AA" | "AAA" = "AA", bgTestId?: string): void {
        if (!bgTestId) {
            const tree = magerie.snapshotElementTree({ colors: true }) as import("../../src/frame-debugger/types").ElementSnapshot | null
            const node = tree ? findNode(tree, this.testId) : null
            if (node && node.type !== "Text") {
                this.textsMeetWCAG(node, level)
                return
            }
        }
        const result = getTextReadability(this.testId, bgTestId)
        // Neither a pass nor a failure, so neither form of the matcher holds.
        if (result.groundUnknown || result.invisible || result.inactive) {
            throw new Error(`toMeetWCAG("${this.testId}"): ${result.invisible
                ? "nothing of the text reaches the screen"
                : result.inactive ? "an inactive control: exempt from contrast"
                : `the ground is unknown (${result.groundUnknown}): name it with bgTestId, or read pixels`}`)
        }
        const passes = level === "AA" ? result.meetsAA : result.meetsAAA

        this.assert(
            passes,
            this.negated
                ? `expected text NOT to meet WCAG ${level}, but it does (ratio: ${result.contrastRatio})`
                : `text fails WCAG ${level} — contrast ratio: ${result.contrastRatio}, ` +
                  `text: rgb(${result.textColor.r},${result.textColor.g},${result.textColor.b}), ` +
                  `bg: rgb(${result.backgroundColor.r},${result.backgroundColor.g},${result.backgroundColor.b}), ` +
                  `threshold: ${result.isIconGlyph ? "3.0" : level === "AA" ? (result.isLargeText ? "3.0" : "4.5") : (result.isLargeText ? "4.5" : "7.0")}`
        )
    }
}

/** Entry point for element layout/style assertions. */
export function expectElement(testId: string): ElementExpectation {
    return new ElementExpectation(testId)
}

// auditLayout — crawl element tree for common layout problems

export interface LayoutIssue {
    /** Severity: "error" for likely bugs, "warning" for suspicious but maybe intentional */
    severity: "error" | "warning"
    /** Category of the issue. "contrast-unknown": a ground the fill model cannot
     *  reduce to one colour (#922 H8), reported so the count cannot grow quietly.
     *  "contrast-allowed": a red listed in contrast-allowlist.json until its fix.
     *  "clipped" / "unreachable" (#922 M19, under `checkClipped`): cut off by an
     *  ancestor that hides overflow and does not scroll; past the end of the
     *  nearest scroller's content. "audit-error": a check threw, so it did not
     *  run for that element (the message names the check and the error). */
    category: "collapsed" | "offscreen" | "contrast" | "contrast-unknown" | "contrast-allowed" | "overflow" | "truncated" | "captrim" | "border-clearance"
        | "clipped" | "unreachable" | "audit-error"
    /** TestID of the affected element (null if unnamed) */
    testId: string | null
    /** Where an untagged element sits: its nearest tagged ancestor, then the
     *  element types below it ("panel > Box[2] > Text \"Bake\""). */
    path?: string
    /** Human-readable description */
    message: string
}

export interface AuditOptions {
    /** Skip elements whose testID matches these patterns (default: /^debug-/) */
    skipPatterns?: RegExp[]
    /** Minimum WCAG level to enforce on text elements (default: "AA") */
    wcagLevel?: "AA" | "AAA"
    /** Check text contrast (default: true) */
    checkContrast?: boolean
    /** Check for collapsed (zero-size) elements (default: true) */
    checkCollapsed?: boolean
    /** Check for off-screen elements (default: true) */
    checkOffscreen?: boolean
    /** Check for text overflowing containers (default: true) */
    checkOverflow?: boolean
    /** Check for single-line text truncated / ellipsized by a too-narrow container (default: true) */
    checkTruncation?: boolean
    /** Check for wrapped multi-line Text still in default capTrim mode (default: true) */
    checkCapTrim?: boolean
    /** Check for text ink too close to a bordered ancestor's bottom border (default: true) */
    checkBorderClearance?: boolean
    /** Check that every tagged element can be seen whole (#922 M19): "clipped"
     *  when an `overflow: "hidden"` ancestor that does not scroll cuts it off,
     *  "unreachable" when it sits past the nearest scroller's content size, so
     *  no scroll brings it into view. Errors. Opt-in (default: false): drawers
     *  and reveals hidden by a clip on purpose would otherwise report. */
    checkClipped?: boolean
}

// Element types that intentionally have zero layout rects (use path coordinates instead)
const ZERO_RECT_TYPES = new Set(["Path", "path", "magerie-path", "Icon", "icon", "magerie-icon"])

/**
 * Crawl the element tree and return a list of layout issues.
 * Catches entire categories of bugs in one call:
 * - Zero-dimension elements (unintentional flex collapse)
 * - Text failing WCAG contrast
 * - Elements positioned off-screen (excluding debug elements)
 * - Text overflowing container bounds
 * - Single-line text truncated/ellipsized by a too-narrow container
 *
 * Path and Icon elements are excluded from the collapsed check since they
 * use absolute SVG coordinates and intentionally have zero layout rects.
 *
 * @param rootTestId - Optional root element to audit (default: full tree).
 *   Throws if the rootTestId is provided but not found in the tree.
 * @param options - Audit configuration
 *
 * @example
 * const issues = auditLayout("my-panel")
 * expect(issues).toHaveLength(0)
 */
export function auditLayout(rootTestId?: string, options: AuditOptions = {}): LayoutIssue[] {
    const {
        skipPatterns = [/^debug-/],
        wcagLevel = "AA",
        checkContrast = true,
        checkCollapsed = true,
        checkOffscreen = true,
        checkOverflow = true,
        checkTruncation = true,
        checkCapTrim = true,
        checkBorderClearance = true,
        checkClipped = false,
    } = options

    const issues: LayoutIssue[] = []
    // A check that throws did not run for that element: say so (#922 M19).
    const auditError = (check: string, testId: string | null, err: unknown) => issues.push({
        severity: "error",
        category: "audit-error",
        testId,
        message: `The ${check} check threw: ${err instanceof Error ? err.message : String(err)}`,
    })
    // Read the tree as the next frame draws it: an element committed after
    // the last layout pass (a callback during a real-time wait) is 0x0 until
    // laid out (#809). A no-op when nothing is dirty.
    magerie.flushLayout()
    const snapshot = magerie.snapshotElementTree({ colors: checkContrast }) as import("../../src/frame-debugger/types").ElementSnapshot | null
    if (!snapshot) return issues

    // Find root node
    let root = snapshot
    if (rootTestId) {
        const found = findNode(snapshot, rootTestId)
        if (!found) {
            throw new Error(`auditLayout: root element "${rootTestId}" not found in the tree`)
        }
        root = found
    }

    // Get viewport dimensions for off-screen check
    const viewW = snapshot.rect.w
    const viewH = snapshot.rect.h

    walkTree(root, (node, ancestors) => {
        const tid = node.testId
        // Skip debug elements (positioned at left: -9999), and untagged text inside one
        if (tid && shouldSkip(tid, skipPatterns)) return
        if (node.rect.x <= -9000) return
        if (!tid && ancestors.some(a => a.testId !== null && shouldSkip(a.testId, skipPatterns))) return

        const r = node.rect

        // 1. Collapsed elements — zero width or height with a testID (likely unintentional)
        //    Skip Path/Icon elements which intentionally have zero layout rects.
        if (checkCollapsed && tid && (r.w <= 0 || r.h <= 0) && !ZERO_RECT_TYPES.has(node.type)) {
            issues.push({
                severity: "error",
                category: "collapsed",
                testId: tid,
                message: `Element has zero size (${r.w}x${r.h}) — likely flex collapse`,
            })
        }

        // 2. Off-screen elements with testID
        if (checkOffscreen && tid && r.w > 0 && r.h > 0) {
            if (r.x + r.w < 0 || r.x > viewW || r.y + r.h < 0 || r.y > viewH) {
                issues.push({
                    severity: "warning",
                    category: "offscreen",
                    testId: tid,
                    message: `Element is off-screen at (${r.x}, ${r.y})`,
                })
            }
        }

        // 2b. Reach (#922 M19): cut off by a clip that does not scroll, or past
        //     the end of the nearest scroller's content.
        if (checkClipped && tid && r.w > 0 && r.h > 0 && !ZERO_RECT_TYPES.has(node.type)) {
            const reach = reachIssue(node, ancestors)
            if (reach) issues.push({ severity: "error", category: reach.category, testId: tid, message: reach.message })
        }

        // 3. Text contrast, tagged or not (#922 H8): the colours that reach the
        //    screen, composited natively in paint order (snapshot `colors`).
        const isText = node.type === "Text" || node.type === "text" || node.type === "magerie-label"
        if (checkContrast && isText && node.text && node.text.trim() && r.w > 0 && r.h > 0) {
            const read = textContrastOf(node, wcagLevel)
            const path = tid ? undefined : pathOf(node, ancestors)
            if (read?.verdict === "fail") {
                const { ink, ground } = read
                const fix = contrastAllowlist.allowed(tid ?? path ?? "")
                issues.push({
                    severity: fix ? "warning" : "error",
                    category: fix ? "contrast-allowed" : "contrast",
                    testId: tid,
                    path,
                    message: `Text fails WCAG ${wcagLevel}: ratio ${read.ratio.toFixed(2)} ` +
                             `(text: rgb(${ink.r},${ink.g},${ink.b}), bg: rgb(${ground.r},${ground.g},${ground.b}))` +
                             (fix ? `; listed until: ${fix}` : ""),
                })
            } else if (read?.verdict === "unknown" && read.unknown) {
                const where = tid ?? path ?? node.type
                unknownGrounds.set(where, read.unknown)
                issues.push({
                    severity: "warning",
                    category: "contrast-unknown",
                    testId: tid,
                    path,
                    message: `Text ground unknown (${read.unknown}): not a pass, not a failure`,
                })
            }
        }

        // 4. Text overflow — text element extends beyond parent
        const parent = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null
        if (checkOverflow && isText && tid && r.w > 0 && r.h > 0 && parent) {
            if (extendsPast({ x: r.x, y: r.y, width: r.w, height: r.h }, parent.rect)) {
                issues.push({
                    severity: "warning",
                    category: "overflow",
                    testId: tid,
                    message: "Text content extends beyond container bounds",
                })
            }
        }

        // 5. Text truncation: single-line text ellipsized or clipped by a
        //    too-narrow container, which the overflow check misses (the rect
        //    stays inside). A "warning", so intentional truncation (a marquee,
        //    a ticker) is no suite-wide error; toNotBeTruncated() gates it as
        //    one.
        if (checkTruncation && isText && tid && node.text && r.w > 0 && r.h > 0) {
            try {
                const t = getTextTruncation(tid)
                if (t.isTruncated) {
                    issues.push({
                        severity: "warning",
                        category: "truncated",
                        testId: tid,
                        message: `Text is truncated — "${t.text}" needs ${t.naturalWidth.toFixed(0)}px ` +
                                 `but only ${t.availableWidth.toFixed(0)}px is available`,
                    })
                }
            } catch (err) {
                auditError("truncation", tid, err)
            }
        }

        // 6. Cap-trim multi-line: a default capTrim (cap-mass) <Text> that
        //    wrapped. Cap-trim reserves only the cap mass per line, so the last
        //    line's descender paints BELOW the box and can hit a border or the
        //    next row; multi-line copy wants BodyText (textBoxTrim "none"). A
        //    warning, not an error (existing suites assert zero errors).
        //
        //    "Wrapped": the natural unwrapped width exceeds the content width.
        //    That holds under either multi-line height formula (capHeight*N or
        //    capHeight+(N-1)*(ascent+descent)) and ignores vertical padding,
        //    which a height-ratio proxy does not.
        if (checkCapTrim && isText && tid && node.text && r.w > 0 && r.h > 0) {
            try {
                const el = getElement(tid) as unknown as {
                    getTextBoxTrim?: () => "cap" | "none"
                    getFontSize?: () => number
                    getFontWeight?: () => number
                    getFontFamily?: () => string
                    getNumberOfLines?: () => number
                    getStyle?: (prop: string) => unknown
                }
                // Only Text elements expose getTextBoxTrim; BodyText (none) is
                // exempt by design, as is anything without the getter. A
                // single-line clamp (numberOfLines === 1) ellipsizes instead of
                // wrapping, so it is exempt too (the truncation check owns it).
                const maxLines = el.getNumberOfLines ? el.getNumberOfLines() : 0
                if (el.getTextBoxTrim && el.getTextBoxTrim() === "cap" && maxLines !== 1) {
                    const fontSize = el.getFontSize ? el.getFontSize() : 0
                    const fontWeight = el.getFontWeight ? el.getFontWeight() : 400
                    const fontFamily = (el.getFontFamily && el.getFontFamily()) || undefined
                    const measured = magerie.measureText(node.text, { fontSize, fontWeight, fontFamily })
                    if (measured) {
                        const padL = typeof el.getStyle?.("paddingLeft") === "number" ? el.getStyle("paddingLeft") as number : 0
                        const padR = typeof el.getStyle?.("paddingRight") === "number" ? el.getStyle("paddingRight") as number : 0
                        const availableWidth = r.w - padL - padR
                        if (measured.width > availableWidth + 1) {
                            const preview = node.text.length > 40 ? node.text.slice(0, 40) + "..." : node.text
                            issues.push({
                                severity: "warning",
                                category: "captrim",
                                testId: tid,
                                message: `Wrapped Text in default capTrim mode ` +
                                         `("${preview}" needs ${measured.width.toFixed(0)}px, content width ${availableWidth.toFixed(0)}px); ` +
                                         `use BodyText (textBoxTrim none) for multi-line copy`,
                            })
                        }
                    }
                }
            } catch (err) {
                auditError("cap-trim", tid, err)
            }
        }
    })

    // 7. Border clearance: text ink too close to a bordered ancestor's bottom
    //    border. borderWidth is paint-only (it never insets children), and on
    //    macOS the trim-none text box has ZERO slack below the descender
    //    (#485: box = capH + 2*symPad, SF Pro's descent == symPad), so a
    //    box bottom within 2px of the border band puts the descender under it.
    //    Cap-trim text is worse: its descender paints descent px BELOW the box.
    //    A warning, as checks 5 and 6; gate a surface as an error on category
    //    === "border-clearance". Only bordered ancestors WITH a testID take
    //    part (one without cannot be style-queried).
    if (checkBorderClearance) {
        const CLEARANCE = 2
        type BorderedAncestor = { tid: string; bottom: number; left: number; right: number; borderWidth: number }
        const styleNumber = (tid: string, prop: string): number => {
            try {
                const el = getElement(tid) as unknown as { getStyle?: (p: string) => unknown }
                const v = el?.getStyle?.(prop)
                return typeof v === "number" ? v : 0
            } catch (err) {
                auditError("border-clearance style", tid, err)
                return 0
            }
        }
        const walkClearance = (node: import("../../src/frame-debugger/types").ElementSnapshot, ancestors: BorderedAncestor[]) => {
            const tid = node.testId
            if (tid && shouldSkip(tid, skipPatterns)) return
            if (node.rect.x <= -9000) return
            const r = node.rect

            const isTextNode = node.type === "Text" || node.type === "text" || node.type === "magerie-label"
            if (isTextNode && tid && node.text && r.w > 0 && r.h > 0) {
                try {
                    const el = getElement(tid) as unknown as {
                        getTextBoxTrim?: () => "cap" | "none"
                        getFontSize?: () => number
                        getFontFamily?: () => string
                    }
                    if (el.getTextBoxTrim && el.getFontSize) {
                        const trim = el.getTextBoxTrim()
                        const fontSize = el.getFontSize()
                        const fm = magerie.getFontMetrics({ fontSize, fontFamily: el.getFontFamily?.() || undefined })
                        // Worst-case ink bottom: trim-none ink reaches the box
                        // bottom; cap-trim descenders paint descent px below it.
                        const inkBottom = r.y + r.h + (trim === "cap" ? fm.descent : 0)
                        for (const anc of ancestors) {
                            const horizontallyInside = r.x < anc.right && r.x + r.w > anc.left
                            const verticallyInside = r.y < anc.bottom
                            if (!horizontallyInside || !verticallyInside) continue
                            const clearance = (anc.bottom - anc.borderWidth) - inkBottom
                            if (clearance < CLEARANCE) {
                                const preview = node.text.length > 30 ? node.text.slice(0, 30) + "..." : node.text
                                issues.push({
                                    severity: "warning",
                                    category: "border-clearance",
                                    testId: tid,
                                    message: `Text ink ("${preview}") is ${clearance.toFixed(1)}px from "${anc.tid}"'s bottom border ` +
                                             `(needs >= ${CLEARANCE}px) — descenders render under the border; ` +
                                             `add vertical padding to the bordered wrapper (#485)`,
                                })
                                break
                            }
                        }
                    }
                } catch (err) {
                    auditError("border-clearance", tid, err)
                }
            }

            let nextAncestors = ancestors
            if (tid && r.w > 0 && r.h > 0) {
                const bw = styleNumber(tid, "borderWidth")
                if (bw > 0) {
                    nextAncestors = [
                        { tid, bottom: r.y + r.h, left: r.x, right: r.x + r.w, borderWidth: bw },
                        ...ancestors,
                    ]
                }
            }
            for (const child of node.children) walkClearance(child, nextAncestors)
        }
        walkClearance(root, [])
    }

    return issues
}

/**
 * Run `fn` at each window size, the layout settled first, then put the window
 * back as it was, also when `fn` throws (the error then names the size). The
 * sweep for a layout audit (#922 M19):
 *
 * @example
 * forEachWindowSize([[1024, 640], [1280, 800], [1600, 1000]], () => {
 *     expect(auditLayout("panel", { checkClipped: true }).filter(i => i.severity === "error")).toHaveLength(0)
 * })
 */
export function forEachWindowSize(
    sizes: ReadonlyArray<readonly [number, number]>,
    fn: (width: number, height: number) => void,
): void {
    magerie.flushLayout()
    const start = magerie.snapshotElementTree?.()
    try {
        for (const [w, h] of sizes) {
            magerie.setWindowSize(w, h)
            flushAll()
            try {
                fn(w, h)
            } catch (err) {
                throw new Error(`at ${w}x${h}: ${err instanceof Error ? err.message : String(err)}`)
            }
        }
    } finally {
        if (start && start.rect.w > 0 && start.rect.h > 0) {
            magerie.setWindowSize(start.rect.w, start.rect.h)
            flushAll()
        }
    }
}

// auditOverlaps — find unintended z-order/occlusion between sibling elements

export interface OverlapIssue {
    /** First testID in the overlapping pair */
    a: string
    /** Second testID in the overlapping pair */
    b: string
    /** Area of the overlapping rectangle (px²) */
    overlapArea: number
    /** Rect of `a` (for context in failure output) */
    aRect: { x: number; y: number; width: number; height: number }
    /** Rect of `b` (for context in failure output) */
    bRect: { x: number; y: number; width: number; height: number }
}

export interface AuditOverlapsOptions {
    /** Skip elements whose testID matches these patterns (default: /^debug-/) */
    skipPatterns?: RegExp[]
    /** Minimum overlap area to report in px² (default: 1) — filters out rounding noise */
    minArea?: number
}

/**
 * Walk the element tree under `rootTestId` (or the entire tree) and return
 * all pairs of testID-bearing elements whose rects geometrically overlap,
 * excluding ancestor/descendant relationships.
 *
 * Catches z-order and occlusion bugs that `toBeInsideOf` and `toBeBelowOf`
 * miss: a tooltip on top of its trigger, a modal half over a sibling it
 * should block. Advisory: it returns a list rather than asserting, so filter
 * intentional overlaps (dropdowns over their source, context menus) in the
 * caller.
 *
 * @example
 * const overlaps = auditOverlaps("toolbar")
 * const unexpected = overlaps.filter(o =>
 *     !(o.a === "tooltip" || o.b === "tooltip")
 * )
 * expect(unexpected).toHaveLength(0)
 */
export function auditOverlaps(rootTestId?: string, options: AuditOverlapsOptions = {}): OverlapIssue[] {
    const { skipPatterns = [/^debug-/], minArea = 1 } = options

    // As auditLayout: lay out first, or a late element reads 0x0 (#809).
    magerie.flushLayout()
    const snapshot = magerie.snapshotElementTree() as import("../../src/frame-debugger/types").ElementSnapshot
    if (!snapshot) return []

    let root = snapshot
    if (rootTestId) {
        const found = findNode(snapshot, rootTestId)
        if (!found) {
            throw new Error(`auditOverlaps: root element "${rootTestId}" not found in the tree`)
        }
        root = found
    }

    interface Entry {
        testId: string
        rect: { x: number; y: number; w: number; h: number }
        /** Set of ancestor testIDs from root → this node, inclusive */
        ancestors: Set<string>
    }

    const entries: Entry[] = []
    const collect = (node: import("../../src/frame-debugger/types").ElementSnapshot, path: Set<string>) => {
        const nextPath = node.testId ? new Set([...path, node.testId]) : path
        if (node.testId && !shouldSkip(node.testId, skipPatterns)) {
            // Skip off-screen / debug elements (conventionally placed at x <= -9000)
            if (node.rect.x > -9000 && node.rect.w > 0 && node.rect.h > 0) {
                entries.push({
                    testId: node.testId,
                    rect: { x: node.rect.x, y: node.rect.y, w: node.rect.w, h: node.rect.h },
                    ancestors: nextPath,
                })
            }
        }
        for (const child of node.children) collect(child, nextPath)
    }
    collect(root, new Set())

    const issues: OverlapIssue[] = []
    for (let i = 0; i < entries.length; i++) {
        const a = entries[i]
        for (let j = i + 1; j < entries.length; j++) {
            const b = entries[j]
            // Skip ancestor/descendant pairs — containment is not overlap
            if (a.ancestors.has(b.testId) || b.ancestors.has(a.testId)) continue
            const aRect = { x: a.rect.x, y: a.rect.y, width: a.rect.w, height: a.rect.h }
            const bRect = { x: b.rect.x, y: b.rect.y, width: b.rect.w, height: b.rect.h }
            const area = overlapArea(aRect, bRect)
            if (area >= minArea) {
                issues.push({ a: a.testId, b: b.testId, overlapArea: area, aRect, bRect })
            }
        }
    }
    return issues
}

// Helpers

function fmtRect(r: { x: number; y: number; width: number; height: number }): string {
    return `{x:${r.x}, y:${r.y}, w:${r.width}, h:${r.height}}`
}

/**
 * Compute the overlapping area (in px²) between two axis-aligned rects.
 * Returns 0 if they are disjoint.
 */
function overlapArea(
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
): number {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
    return ix * iy
}

function styleValuesMatch(actual: unknown, expected: unknown): boolean {
    // Hex color comparison (case-insensitive)
    if (typeof actual === "string" && typeof expected === "string") {
        if (actual.startsWith("#") && expected.startsWith("#")) {
            return actual.toLowerCase() === expected.toLowerCase()
        }
    }
    // Numeric tolerance
    if (typeof actual === "number" && typeof expected === "number") {
        return Math.abs(actual - expected) < 0.01
    }
    // Deep equality
    return JSON.stringify(actual) === JSON.stringify(expected)
}

function findNode(
    tree: import("../../src/frame-debugger/types").ElementSnapshot,
    testId: string
): import("../../src/frame-debugger/types").ElementSnapshot | null {
    if (tree.testId === testId) return tree
    for (const child of tree.children) {
        const found = findNode(child, testId)
        if (found) return found
    }
    return null
}

function walkTree(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    visitor: (node: import("../../src/frame-debugger/types").ElementSnapshot, ancestors: import("../../src/frame-debugger/types").ElementSnapshot[]) => void,
    ancestors: import("../../src/frame-debugger/types").ElementSnapshot[] = [],
): void {
    visitor(node, ancestors)
    ancestors.push(node)
    for (const child of node.children) {
        walkTree(child, visitor, ancestors)
    }
    ancestors.pop()
}

/** Where a tagged element stops being reachable (#922 M19), walking up from
 *  its parent. An ancestor that hides overflow and does not scroll must hold
 *  the whole element ("clipped"). The nearest scroller ends the walk: content
 *  inside its content box (the viewport's origin minus the scroll offset, as
 *  big as the content size or the viewport) a scroll brings into view;
 *  anything past it is "unreachable". What clips the scroller itself is the
 *  scroller's own check. Screen rects already carry every scroll offset. */
function reachIssue(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    ancestors: import("../../src/frame-debugger/types").ElementSnapshot[],
): { category: "clipped" | "unreachable"; message: string } | null {
    const EPS = 0.5
    const r = node.rect
    const past = (left: number, top: number, right: number, bottom: number) =>
        r.x < left - EPS || r.y < top - EPS || r.x + r.w > right + EPS || r.y + r.h > bottom + EPS
    for (let i = ancestors.length - 1; i >= 0; i--) {
        const a = ancestors[i]
        const name = a.testId ?? pathOf(a, ancestors.slice(0, i))
        if (a.scroll) {
            const left = a.rect.x - a.scroll.x
            const top = a.rect.y - a.scroll.y
            const cw = Math.max(a.scroll.contentW, a.rect.w)
            const ch = Math.max(a.scroll.contentH, a.rect.h)
            if (!past(left, top, left + cw, top + ch)) return null
            return {
                category: "unreachable",
                message: `Past the end of scroller "${name}" (content ${cw.toFixed(0)}x${ch.toFixed(0)}): ` +
                         `no scroll brings all of it into view`,
            }
        }
        if (a.clipsChildren && past(a.rect.x, a.rect.y, a.rect.x + a.rect.w, a.rect.y + a.rect.h)) {
            const w = Math.max(0, Math.min(r.x + r.w, a.rect.x + a.rect.w) - Math.max(r.x, a.rect.x))
            const h = Math.max(0, Math.min(r.y + r.h, a.rect.y + a.rect.h) - Math.max(r.y, a.rect.y))
            return {
                category: "clipped",
                message: `Cut off by "${name}" (overflow hidden, does not scroll): ` +
                         `${w.toFixed(0)}x${h.toFixed(0)} of ${r.w.toFixed(0)}x${r.h.toFixed(0)} shows`,
            }
        }
    }
    return null
}

/** An untagged element named by its nearest tagged ancestor and the element
 *  types below it, with child indexes: `panel > Box[2] > Text "Bake"`. */
function pathOf(
    node: import("../../src/frame-debugger/types").ElementSnapshot,
    ancestors: import("../../src/frame-debugger/types").ElementSnapshot[],
): string {
    const chain = [...ancestors, node]
    let anchor = 0
    for (let i = chain.length - 2; i >= 0; i--) {
        if (chain[i].testId) { anchor = i; break }
    }
    const parts = [chain[anchor].testId ?? chain[anchor].type]
    for (let i = anchor + 1; i < chain.length; i++) {
        const index = chain[i - 1].children.indexOf(chain[i])
        const text = i === chain.length - 1 ? chain[i].text : null
        parts.push(text
            ? `${chain[i].type} ${JSON.stringify(text.length > 24 ? text.slice(0, 23) + "…" : text)}`
            : `${chain[i].type}[${index}]`)
    }
    return parts.join(" > ")
}

/** Every unknown ground auditLayout met in this process (#922 H8), where it sat
 *  and why. The runner prints them and puts them in its results. */
const unknownGrounds = new Map<string, string>()

/** The unknown grounds met so far, sorted by where they sat. */
export function unknownTextGrounds(): Array<{ where: string; unknown: string }> {
    return [...unknownGrounds].sort((a, b) => a[0].localeCompare(b[0])).map(([where, unknown]) => ({ where, unknown }))
}

function shouldSkip(testId: string, patterns: RegExp[]): boolean {
    return patterns.some(p => p.test(testId))
}
