// Brush node Simple mode (js/src/brush-simple): category chips + physical
// macro sliders, Simple/Advanced toggle, one-history-entry commits.
//
// Model tests pin the macro contract (stable owned key set, per-category
// disjointness, recipe/bookkeeping payloads, v17 migration split). UI tests
// drive the real NodeGraph: fresh nodes render Simple, the toggle swaps
// bodies, a chip click commits atomically and reveals macros, a macro drag
// writes only its owned params and regenerates the live preview, after
// a live stroke a chip or macro edit redraws the preview, never the old stroke,
// and the lift keeps the drawn stroke on screen.

import React, { useCallback, useRef } from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    flushAll,
    click,
    drag,
    elementExists,
    getRect,
    getText,
    expectElement,
    auditLayout,
    screenshot,
    pointerSequence,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    calculateNodeMinSize,
    type Graph,
    type NodeGraphAction,
    type ToolMode,
} from "../src/node-graph"
import { isGPUAvailable } from "../src/pipeline"
import {
    BRUSH_CATEGORIES,
    getBrushCategory,
    categoryApplyEntries,
    macroApplyEntries,
} from "../src/brush-simple"
import { brushNode } from "../src/nodes/io/brush"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const emptyRegistry = new CommandRegistry<{}>()

function createBrushGraph(): Graph {
    const brush = createGraphNode({ type: "brush", x: 200, y: 200, id: "brush1" })
    return { nodes: [brush], connections: [] }
}

function Harness({ actionsRef, toolMode, onPaintStroke }: { actionsRef: React.MutableRefObject<NodeGraphAction[]>; toolMode?: ToolMode; onPaintStroke?: () => void }) {
    const initialGraph = useRef<Graph>(createBrushGraph()).current
    const handleAction = useCallback((action: NodeGraphAction) => {
        actionsRef.current.push(action)
    }, [actionsRef])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 1000 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={handleAction} toolMode={toolMode} onPaintStroke={onPaintStroke} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

type ParamChangeAction = Extract<NodeGraphAction, { type: "paramChange" }>
const paramChanges = (actions: NodeGraphAction[]): ParamChangeAction[] =>
    actions.filter((a): a is ParamChangeAction => a.type === "paramChange")

describe("brush simple mode — model", () => {
    test("every macro's apply() returns a stable key set, disjoint within its category", () => {
        for (const cat of BRUSH_CATEGORIES) {
            const owned = new Set<string>()
            for (const m of cat.macros) {
                const keys0 = Object.keys(m.apply(0)).sort()
                const keysHalf = Object.keys(m.apply(0.5)).sort()
                const keys1 = Object.keys(m.apply(1)).sort()
                expect(keysHalf.join(",")).toBe(keys0.join(","))
                expect(keys1.join(",")).toBe(keys0.join(","))
                if (keys0.length === 0) {
                    throw new Error(`${cat.id}/${m.key}: macro owns no params`)
                }
                for (const k of keys0) {
                    if (owned.has(k)) {
                        throw new Error(`${cat.id}: param "${k}" owned by two macros (second: ${m.key})`)
                    }
                    owned.add(k)
                }
                // Positions are 0-1 sliders; defaults must be in range.
                if (m.defaultValue < 0 || m.defaultValue > 1) {
                    throw new Error(`${cat.id}/${m.key}: defaultValue ${m.defaultValue} out of [0,1]`)
                }
            }
        }
    })

    test("categoryApplyEntries: recipe + macro defaults + bookkeeping, atomically", () => {
        const charcoal = getBrushCategory("charcoal")!
        const entries = categoryApplyEntries(charcoal)
        const byKey = new Map(entries.map(e => [e.paramKey, e.value]))

        // Recipe values (non-macro-owned) come through verbatim.
        expect(byKey.get("shapeAssetPath")).toBe("assets/brush-shapes/charcoal_1.png")
        expect(byKey.get("smoothing")).toBe(0.3)
        // grainAssetPath is explicitly listed (undefined) so a category
        // switch clears a previous category's grain.
        if (!byKey.has("grainAssetPath")) throw new Error("grainAssetPath must be listed")
        // So is pixelShape: a switch away from Pixel lays soft dabs again.
        if (!byKey.has("pixelShape")) throw new Error("pixelShape must be listed")
        expect(byKey.get("pixelShape")).toBe(undefined)
        // Macro-owned params take apply(defaultValue), overriding the recipe.
        const texture = charcoal.macros.find(m => m.key === "texture")!
        const expected = texture.apply(texture.defaultValue) as Record<string, number>
        expect(byKey.get("jitterLateral")).toBe(expected.jitterLateral)
        expect(byKey.get("spacing")).toBe(expected.spacing)
        // Bookkeeping fields ride the same commit.
        expect(byKey.get("simpleCategory")).toBe("charcoal")
        const macros = byKey.get("simpleMacros") as Record<string, number>
        for (const m of charcoal.macros) expect(macros[m.key]).toBe(m.defaultValue)
    })

    test("macroApplyEntries writes only the macro's owned params + the record", () => {
        const ink = getBrushCategory("ink")!
        const entries = macroApplyEntries(ink, "flex", 0.5, { flex: 0.8, inkFlow: 1, taper: 0.25 })
        const keys = entries.map(e => e.paramKey).sort()
        expect(keys.join(",")).toBe(["simpleMacros", "sizeMin"].join(","))
        const record = entries.find(e => e.paramKey === "simpleMacros")!.value as Record<string, number>
        expect(record.flex).toBe(0.5)
        expect(record.inkFlow).toBe(1)   // other macros untouched
    })

    test("fresh params default to Simple with Pencil applied; pre-v17 documents migrate to Advanced", () => {
        const fresh = brushNode.getDefaultParams!()
        expect(fresh.uiMode).toBe("simple")
        // Pencil is applied exactly as a chip click would apply it, so the
        // painted brush IS the selected chip (recipe + default macros).
        expect(fresh.simpleCategory).toBe("pencil")
        const pencil = getBrushCategory("pencil")!
        const record: Record<string, unknown> = { ...fresh }
        for (const e of categoryApplyEntries(pencil)) {
            if (JSON.stringify(record[e.paramKey]) !== JSON.stringify(e.value)) {
                throw new Error(`fresh node ${e.paramKey} = ${JSON.stringify(record[e.paramKey])}, Pencil apply = ${JSON.stringify(e.value)}`)
            }
        }
        const migrated = brushNode.migrateParams!(16, { spacing: 0.05 })
        expect(migrated.uiMode).toBe("advanced")
        // An already-set mode is never clobbered by the migration.
        const kept = brushNode.migrateParams!(16, { uiMode: "simple" })
        expect(kept.uiMode).toBe("simple")
    })
})

describe("brush simple mode — node UI", () => {
    test("fresh brush node renders Simple: chips with Pencil selected + its macros, no advanced sections", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        // Liveness gate: the simple body actually rendered.
        if (!elementExists("brush-cat-charcoal-brush1")) throw new Error("Charcoal chip missing")
        if (!elementExists("brush-cat-ink-brush1")) throw new Error("Ink chip missing")
        if (!elementExists("brush-cat-paint-brush1")) throw new Error("Paint chip missing")
        if (!elementExists("brush-mode-toggle-brush1")) throw new Error("mode toggle missing")

        // A fresh node starts on Pencil (the first chip), not on an empty
        // "pick a style" state: the chip is selected, its macro sliders are
        // up, and the hint is gone.
        if (elementExists("brush-simple-hint-brush1")) throw new Error("hint rendered on a fresh node (Pencil should be pre-selected)")
        const pencil = getBrushCategory("pencil")!
        for (const m of pencil.macros) {
            if (!elementExists(`brush-macro-${m.key}-brush1`)) throw new Error(`Pencil macro '${m.key}' slider missing on fresh node`)
        }

        // Advanced-only chrome is absent.
        if (elementExists("brush-section-stroke-brush1")) throw new Error("STROKE header rendered in Simple mode")
        if (elementExists("brush-slider-size-brush1")) throw new Error("Size range slider rendered in Simple mode")

        // Layout + legibility: chips inside the node, labels readable, no
        // layout errors anywhere in the simple body.
        // Every chip, the last row (Blender, Glow) included, sits whole in
        // the node and above the macro sliders.
        const firstMacro = getRect(`brush-macro-${pencil.macros[0].key}-brush1`)
        for (const cat of BRUSH_CATEGORIES) {
            const id = `brush-cat-${cat.id}-brush1`
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("node-brush1")
            expectElement(id).toNotBeTruncated()
            expect(getRect(id).y + getRect(id).height).toBeLessThan(firstMacro.y)
        }
        expectElement("brush-mode-toggle-brush1").toBeInsideOf("node-brush1")
        const issues = auditLayout("node-brush1")
            .filter(i => i.severity === "error")
        if (issues.length > 0) {
            throw new Error(`auditLayout errors in simple body: ${issues.map(i => i.message).join("; ")}`)
        }
        screenshot("brush-simple-fresh")
    })

    test("calculateNodeMinSize matches the rendered fresh (Simple) node height", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        const renderedHeight = getRect("node-brush1").height
        // The factory default (Pencil selected + its macros), not a bare
        // { uiMode: "simple" }: that is the params a fresh node renders with.
        const calcHeight = calculateNodeMinSize("brush", brushNode.getDefaultParams() as unknown as Record<string, unknown>).height
        const delta = Math.abs(renderedHeight - calcHeight)
        if (delta > 4) {
            throw new Error(
                `Simple-mode calc height=${calcHeight} vs rendered=${renderedHeight} (delta=${delta}). ` +
                `Update the simple branch of calculateNodeMinSize() / brushSimpleLayout.ts.`
            )
        }
    })

    test("mode toggle switches to Advanced and back", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} />)
        advanceFrames(2)

        if (!click("brush-mode-advanced-brush1")) throw new Error("click on Advanced segment failed")
        advanceFrames(2)
        if (!elementExists("brush-section-stroke-brush1")) throw new Error("STROKE header missing after Advanced toggle")
        if (!elementExists("brush-slider-size-brush1")) throw new Error("Size slider missing after Advanced toggle")
        if (elementExists("brush-cat-charcoal-brush1")) throw new Error("chips still rendered in Advanced mode")

        if (!click("brush-mode-simple-brush1")) throw new Error("click on Simple segment failed")
        advanceFrames(2)
        if (!elementExists("brush-cat-charcoal-brush1")) throw new Error("chips missing after switching back to Simple")
        if (elementExists("brush-section-stroke-brush1")) throw new Error("STROKE header still rendered after switching back")
    })

    test("picking a category commits ONE history entry and reveals its macros", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actionsRef={{ current: actions }} />)
        advanceFrames(2)

        actions.length = 0
        if (!click("brush-cat-charcoal-brush1")) throw new Error("click on Charcoal chip failed")
        advanceFrames(2)

        const changes = paramChanges(actions)
        if (changes.length === 0) throw new Error("chip click emitted no paramChange actions")
        // commitParamsChange contract: all but the LAST ride interim, so the
        // gesture lands as ONE history entry.
        const finals = changes.filter(a => !a.interim)
        expect(finals.length).toBe(1)
        const byKey = new Map(changes.map(a => [a.paramKey, a.value]))
        expect(byKey.get("simpleCategory")).toBe("charcoal")
        expect(byKey.get("shapeAssetPath")).toBe("assets/brush-shapes/charcoal_1.png")

        // Macros render, hint leaves.
        if (!elementExists("brush-macro-softness-brush1")) throw new Error("Softness macro missing after pick")
        if (!elementExists("brush-macro-texture-brush1")) throw new Error("Texture macro missing after pick")
        if (!elementExists("brush-macro-taper-brush1")) throw new Error("Taper macro missing after pick")
        if (elementExists("brush-simple-hint-brush1")) throw new Error("hint still rendered after category pick")
        // Endpoint words rendered from the macro def.
        if (!elementExists("brush-macro-softness-brush1-endpoint-min")) throw new Error("endpoint word missing")

        // Node height calc stays in sync with the macro body too.
        const renderedHeight = getRect("node-brush1").height
        const calcHeight = calculateNodeMinSize("brush", { uiMode: "simple", simpleCategory: "charcoal" }).height
        const delta = Math.abs(renderedHeight - calcHeight)
        if (delta > 4) {
            throw new Error(`post-pick calc=${calcHeight} vs rendered=${renderedHeight} (delta=${delta})`)
        }

        // Macro rows lay out cleanly inside the node.
        expectElement("brush-macro-softness-brush1").toBeInsideOf("node-brush1")
        const issues = auditLayout("node-brush1")
            .filter(i => i.severity === "error")
        if (issues.length > 0) {
            throw new Error(`auditLayout errors after pick: ${issues.map(i => i.message).join("; ")}`)
        }
        screenshot("brush-simple-charcoal")
    })

    test("macro drag writes only its owned params and regenerates the preview", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actionsRef={{ current: actions }} />)
        advanceFrames(2)

        if (!click("brush-cat-ink-brush1")) throw new Error("click on Ink chip failed")
        advanceFrames(3)

        const readVersion = () => {
            const el = magerie.findElementByTestId("debug-brush-preview-version-brush1") as unknown as { getText(): string } | undefined
            return parseInt(el?.getText() || "0", 10)
        }
        const before = readVersion()
        actions.length = 0

        if (!drag("brush-macro-flex-brush1", 40, 0)) throw new Error("drag injection failed on Flex macro")
        // Flush the regen throttle's trailing edge.
        advanceFrames(5)

        const changes = paramChanges(actions)
        if (changes.length === 0) throw new Error("macro drag emitted no paramChange actions")
        const keys = new Set(changes.map(a => a.paramKey))
        // Owned params + bookkeeping only — nothing else leaks into the commit.
        for (const k of keys) {
            if (k !== "sizeMin" && k !== "simpleMacros") {
                throw new Error(`macro drag wrote unowned param "${k}"`)
            }
        }
        expect(keys.has("sizeMin")).toBe(true)
        expect(keys.has("simpleMacros")).toBe(true)
        // One history entry per release-commit.
        const finals = changes.filter(a => !a.interim)
        expect(finals.length).toBe(1)

        const after = readVersion()
        if (after <= before) {
            throw new Error(`macro drag did not regenerate the preview (version ${before} → ${after})`)
        }
    })
})

// An edit after a live stroke redraws the preview

/** Mean RGB of a 32 x 12 grid over the preview as drawn on screen. */
function previewGrid(): number[] {
    magerie.forceRender?.()
    const el = magerie.findElementByTestId("playback-image-brush1")
    if (!el) throw new Error("no preview image on the board")
    const r = el.getScreenRect()
    const out: number[] = []
    for (let j = 1; j <= 12; j++) {
        for (let i = 1; i <= 32; i++) {
            const p = magerie.readPixel!(Math.round(r.x + r.width * i / 33), Math.round(r.y + r.height * j / 13))
            out.push(p ? Math.round((p.r + p.g + p.b) / 3) : -1)
        }
    }
    return out
}

const inked = (g: number[]) => g.filter(v => v >= 0 && v < 200).length
const changed = (a: number[], b: number[]) => a.filter((v, i) => Math.abs(v - b[i]) > 16).length
const previewSource = () => getText("debug-brush-preview-source-brush1")

function settlePreview(): void {
    for (let k = 0; k < 20; k++) { advanceFrames(2); flushAll() }
}

/** A pen stroke across the preview, settled; returns the screen it leaves.
 *  `eachFrameAfterUp` sees the lift's own frame and the 30 after it. */
function paintOnPreview(eachFrameAfterUp?: () => void): number[] {
    const el = magerie.findElementByTestId("playback-image-brush1")
    if (!el) throw new Error("no preview image on the board")
    const r = el.getScreenRect()
    const pen = { pressure: 1, tiltX: 0.0001, tiltY: 0 }
    const y = r.y + r.height * 0.5
    pointerSequence([{ type: "down", x: r.x + r.width * 0.15, y, ...pen }])
    for (let i = 1; i <= 16; i++) {
        pointerSequence([{ type: "move", x: r.x + r.width * (0.15 + 0.7 * i / 16), y: y + Math.sin(i / 3) * r.height * 0.2, ...pen }])
        advanceFrames(1)
    }
    pointerSequence([{ type: "up", x: r.x + r.width * 0.85, y, ...pen }])
    if (eachFrameAfterUp) {
        for (let f = 0; f <= 30; f++) {
            eachFrameAfterUp()
            advanceFrames(1)
            flushAll()
        }
    }
    settlePreview()
    // Liveness: the stroke painted, and the display holds the live composite.
    expect(previewSource()).toBe("live")
    const g = previewGrid()
    expect(inked(g)).toBeGreaterThan(3)
    return g
}

describeIf(isGPUAvailable() && typeof magerie.readPixel === "function", "brush simple mode: an edit after a live stroke redraws the preview", () => {
    test("a category switch redraws the stroke with the new brush, every frame", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} toolMode="brush" />)
        settlePreview()
        if (!click("brush-cat-pencil-brush1")) throw new Error("click on Pencil chip failed")
        settlePreview()
        const pencil = paintOnPreview()

        if (!click("brush-cat-ink-brush1")) throw new Error("click on Ink chip failed")
        for (let f = 0; f < 10; f++) {
            advanceFrames(1)
            const n = changed(previewGrid(), pencil)
            if (previewSource() !== "auto" || n === 0) {
                throw new Error(`frame ${f} after the switch shows the Pencil stroke (source ${previewSource()}, ${n} grid points changed)`)
            }
        }
        settlePreview()
        expect(previewSource()).toBe("auto")
        expect(changed(previewGrid(), pencil)).toBeGreaterThan(4)
    })

    test("lifting the pen keeps the drawn stroke on screen, every frame", () => {
        let committed = 0
        mountTestHarness(<Harness actionsRef={{ current: [] }} toolMode="brush" onPaintStroke={() => { committed++ }} />)
        settlePreview()
        // A pick clears the hold on the last stroke, as in the report.
        if (!click("brush-cat-ink-brush1")) throw new Error("click on Ink chip failed")
        settlePreview()
        const frames: Array<{ src: string | null; grid: number[] }> = []
        let committedAtUp = -1
        const settled = paintOnPreview(() => {
            if (committedAtUp < 0) committedAtUp = committed
            frames.push({ src: previewSource(), grid: previewGrid() })
        })
        // Liveness: the stroke's commit (the stroke-end batch, which renders
        // the node with the stroke over) landed inside the observed frames.
        expect(`${committedAtUp} -> ${committed}`).toBe("0 -> 1")
        frames.forEach((frame, f) => {
            const off = changed(frame.grid, settled)
            if (frame.src !== "live" || off > 0) {
                throw new Error(`frame ${f} after the lift shows source ${frame.src}, ${off} grid points off the drawn stroke (ink ${inked(frame.grid)} vs ${inked(settled)}; sources ${frames.slice(0, 4).map(x => x.src).join(",")})`)
            }
        })
    })

    test("a macro release redraws the stroke too", () => {
        mountTestHarness(<Harness actionsRef={{ current: [] }} toolMode="brush" />)
        settlePreview()
        if (!click("brush-cat-ink-brush1")) throw new Error("click on Ink chip failed")
        settlePreview()
        const wet = paintOnPreview()

        if (!drag("brush-macro-inkFlow-brush1", -150, 0)) throw new Error("drag injection failed on Ink Flow macro")
        settlePreview()
        expect(previewSource()).toBe("auto")
        expect(changed(previewGrid(), wet)).toBeGreaterThan(0)
    })
})
