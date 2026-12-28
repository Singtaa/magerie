// Gradient Stops Editor Tests
// Covers: rendering, stop selection, add via bar click, drag-to-reposition,
// hex edit, delete, and Gradient Map node integration.

import React, { useEffect, useState } from "react"
import {
    describe, test, expect, mountTestHarness, click, type as typeText, pressKey, clearInput,
    elementExists, getRect, expectElement, auditLayout, flushAll, advanceFrames, getText,
} from "./framework"
import { View, Text } from "magerie-react"
import { GradientStopsEditor, NodeParameters, Node, createGraphNode } from "../src/node-graph"
import type { GraphNode } from "../src/node-graph"
import type { GradientStop } from "../src/nodes"
import { gradientMapNode } from "../src/nodes/filters/gradientMap"
import { KeybindingsProvider, useKeybindings } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { AppOverlayProvider } from "../src/components"

// Stateful wrapper

interface StatefulEditorProps {
    initial: GradientStop[]
    minStops?: number
    maxStops?: number
    width?: number
    withKeybindings?: boolean
    onValues?: (values: { value: GradientStop[]; interim: boolean }[]) => void
}

const testRegistry = new CommandRegistry<{}>()

function StatefulEditor({ initial, minStops, maxStops, width = 220, withKeybindings, onValues }: StatefulEditorProps) {
    const [stops, setStops] = useState<GradientStop[]>(initial)
    const changes: { value: GradientStop[]; interim: boolean }[] = []
    const inner = (
        <View testID="wrapper" style={{ width, padding: 8 }}>
            <GradientStopsEditor
                label="Gradient"
                value={stops}
                minStops={minStops}
                maxStops={maxStops}
                onChange={(v, phase) => {
                    setStops(v)
                    changes.push({ value: v, interim: phase === "live" })
                    onValues?.(changes)
                }}
            />
            <Text testID="stop-count">{String(stops.length)}</Text>
            <Text testID="stop-positions">{stops.map(s => s.position.toFixed(3)).join(",")}</Text>
            <Text testID="stop-colors">{stops.map(s => s.color).join(",")}</Text>
        </View>
    )
    if (!withKeybindings) return inner
    return (
        <CommandProvider getContext={() => ({})} registry={testRegistry}>
            <KeybindingsProvider>
                {inner}
            </KeybindingsProvider>
        </CommandProvider>
    )
}

// Defaults & rendering

describe("GradientStopsEditor - rendering", () => {
    test("renders editor with default 2-stop gradient", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#000000" },
            { position: 1, color: "#ffffff" },
        ]} />)
        expectElement("gradient-stops-editor").toBeVisible()
        expectElement("gradient-bar").toBeVisible()
        expect(elementExists("gradient-stop-marker-0")).toBe(true)
        expect(elementExists("gradient-stop-marker-1")).toBe(true)
        expect(getText("stop-count")).toBe("2")
    })

    test("no stop is selected on initial mount", () => {
        // Freshly-created nodes should NOT auto-highlight a stop — the user
        // has to click one to begin editing. Verifies the editor row is
        // hidden on mount.
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#00ff00" },
        ]} />)
        expect(elementExists("gradient-color-value")).toBe(false)
    })

    test("clicking a stop selects it and shows the hex value", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#00ff00" },
        ]} />)
        // Click the first stop marker to select it
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x, rect.y + rect.height / 2)
        flushAll()
        expect(getText("gradient-color-value")).toBe("#ff0000")
    })

    test("hex display meets WCAG AA contrast", () => {
        // A must for every text element on user-visible UI.
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#00ff00" },
        ]} />)
        // Select a stop so the hex element is rendered
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x, rect.y + rect.height / 2)
        flushAll()
        expectElement("gradient-color-value").toMeetWCAG("AA")
    })

    test("empty value array renders the built-in default 2-stop gradient", () => {
        // The editor treats `value.length === 0` as "use defaults" so that a
        // freshly-reset parameter still shows something editable.
        mountTestHarness(<StatefulEditor initial={[]} />)
        expect(elementExists("gradient-stop-marker-0")).toBe(true)
        expect(elementExists("gradient-stop-marker-1")).toBe(true)
    })

    test("audit reports no errors with default state", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#101010" },
            { position: 1, color: "#fafafa" },
        ]} />)
        const issues = auditLayout("wrapper").filter(i => i.severity === "error")
        expect(issues).toHaveLength(0)
    })

    test("no focus outline is rendered on the outer wrapper", () => {
        // Regression: earlier versions showed a 1px accent outline around the
        // outer container when hasFocus became true. That visual affordance
        // was removed — hasFocus still scopes keybindings, but nothing should
        // render a border on the editor's outer View.
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#000000" },
            { position: 1, color: "#ffffff" },
        ]} />)
        // Click a stop — this would previously have set hasFocus and shown the
        // outline.
        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        // The outer editor View should not have a non-zero border width.
        expectElement("gradient-stops-editor").not.toHaveStyle({ borderWidth: 1 })
    })
})

// Add / drag stops via bar interactions

describe("GradientStopsEditor - bar interaction", () => {
    test("clicking on empty bar area adds a new stop", () => {
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 1, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        // Click at ~50% of the bar (well away from the two end markers at 0/1)
        const clickX = rect.x + rect.width * 0.5
        const clickY = rect.y + rect.height / 2
        magerie.injectClick(clickX, clickY)
        flushAll()
        expect(getText("stop-count")).toBe("3")
        // Final commit (interim:false) should be in the change history
        const commits = values.filter(v => !v.interim)
        expect(commits.length).toBeGreaterThan(0)
        const finalStops = commits[commits.length - 1].value
        expect(finalStops.length).toBe(3)
        // Middle stop position should be roughly 0.5
        const middle = finalStops.find(s => s.position > 0.1 && s.position < 0.9)
        expect(middle).toBeDefined()
        if (middle) {
            expect(middle.position).toBeGreaterThan(0.4)
            expect(middle.position).toBeLessThan(0.6)
        }
    })

    test("clicking on existing stop selects it without adding", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#000000" },
            { position: 0.5, color: "#888888" },
            { position: 1, color: "#ffffff" },
        ]} />)
        const barRect = getRect("gradient-bar")
        // Click directly on the middle stop's position
        const clickX = barRect.x + barRect.width * 0.5
        const clickY = barRect.y + barRect.height / 2
        magerie.injectClick(clickX, clickY)
        flushAll()
        // Count should still be 3 — no add
        expect(getText("stop-count")).toBe("3")
        // Selected hex should show middle stop's color
        expect(getText("gradient-color-value")).toBe("#888888")
    })

    test("clicking on the visible marker (below the bar) selects it", () => {
        // Regression: markers render in a row below the preview bar. Clicks on
        // the visible marker must reach the pointer handler and NOT be lost.
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 0.5, color: "#00ff00" },
            { position: 1, color: "#0000ff" },
        ]} />)
        const markerRect = getRect("gradient-stop-marker-1")
        // Click at the middle of the marker itself, not the bar
        magerie.injectClick(
            markerRect.x + markerRect.width / 2,
            markerRect.y + markerRect.height / 2,
        )
        flushAll()
        expect(getText("stop-count")).toBe("3")
        expect(getText("gradient-color-value")).toBe("#00ff00")
    })

    test("clicking the outer half of an end marker selects it", () => {
        // Regression: markers at positions 0 and 1 have their outer halves
        // extending past the bar's edges. Those halves must still be clickable
        // via hitSlop on the interactive zone.
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#0000ff" },
        ]} />)
        // Select the last stop first, then click the outer (right) half of the
        // first stop's marker. The click X should be OUTSIDE the bar's right-most
        // inner bound — i.e., to the left of the bar's left edge — to exercise
        // the hitSlop extension.
        const barRect = getRect("gradient-bar")
        // Click 3 pixels to the LEFT of the bar (outer half of marker at position 0)
        const clickX = barRect.x - 3
        const clickY = barRect.y + 10
        magerie.injectClick(clickX, clickY)
        flushAll()
        expect(getText("gradient-color-value")).toBe("#ff0000")

        // Click 3 pixels to the RIGHT of the bar (outer half of marker at position 1)
        magerie.injectClick(barRect.x + barRect.width + 3, clickY)
        flushAll()
        expect(getText("gradient-color-value")).toBe("#0000ff")
    })

    test("dragging a stop updates its position", () => {
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 0.3, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        // Start drag at the middle stop's screen position
        const fromX = rect.x + rect.width * 0.3
        const fromY = rect.y + rect.height / 2
        // Drag right to ~0.6 of bar width (clamped between 0 and 1, the right neighbor)
        const toX = rect.x + rect.width * 0.6
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()
        // After drag, count is still 3
        expect(getText("stop-count")).toBe("3")
        // Last commit should reflect the moved position
        const commits = values.filter(v => !v.interim)
        expect(commits.length).toBeGreaterThan(0)
        const finalStops = commits[commits.length - 1].value
        const middleStop = finalStops.find(s => s.position > 0.1 && s.position < 0.9)
        expect(middleStop).toBeDefined()
        if (middleStop) {
            expect(middleStop.position).toBeGreaterThan(0.5)
        }
    })

    test("drag clamps stop between neighbors", () => {
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 0.5, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        // Try to drag middle stop *past* the right neighbor (beyond 100%)
        const fromX = rect.x + rect.width * 0.5
        const fromY = rect.y + rect.height / 2
        const toX = rect.x + rect.width * 1.5
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()
        const commits = values.filter(v => !v.interim)
        const finalStops = commits[commits.length - 1].value
        // Middle stop position should be clamped at <= 1 (right neighbor)
        const middleStop = finalStops.find((s, i) => i === 1)
        expect(middleStop).toBeDefined()
        if (middleStop) {
            expect(middleStop.position).toBeLessThanOrEqual(1)
            expect(middleStop.position).toBeGreaterThanOrEqual(0)
        }
    })

    test("drag clamps stop ABOVE its left neighbor", () => {
        // Covers the `Math.max(lo, ...)` branch of clampPosition.
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0.2, color: "#000000" },
                { position: 0.5, color: "#888888" },
                { position: 0.9, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        const fromX = rect.x + rect.width * 0.5
        const fromY = rect.y + rect.height / 2
        // Try to drag middle stop FAR to the left (past position 0)
        const toX = rect.x - rect.width * 0.3
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()
        const commits = values.filter(v => !v.interim)
        const finalStops = commits[commits.length - 1].value
        const middleStop = finalStops[1]
        expect(middleStop).toBeDefined()
        // Must not have crossed below the left neighbor (0.2)
        expect(middleStop.position).toBeGreaterThanOrEqual(0.2)
    })

    test("drag clamps non-edge stop between its two neighbors", () => {
        // Covers the `index > 0 && index < length - 1` middle branch — both
        // bounds come from real stop positions, not the 0/1 endpoints.
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 0.3, color: "#444444" },
                { position: 0.7, color: "#aaaaaa" },
                { position: 1, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        // Drag the 0.3 stop all the way to 0.95 — should clamp at 0.7 (its right neighbor)
        const fromX = rect.x + rect.width * 0.3
        const fromY = rect.y + rect.height / 2
        const toX = rect.x + rect.width * 0.95
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()
        const commits = values.filter(v => !v.interim)
        const finalStops = commits[commits.length - 1].value
        // The dragged stop is at index 1 by insertion order
        const dragged = finalStops[1]
        expect(dragged).toBeDefined()
        expect(dragged.position).toBeLessThanOrEqual(0.7)
        // Right neighbor (index 2) unchanged
        expect(finalStops[2].position).toBe(0.7)
    })

    test("drag commits final position when parent skips re-render on interim", () => {
        // Regression: production parents (NodeGraph.handleParamChange) skip
        // setNodes for interim=true paramChanges, so the `value` prop stays
        // frozen at the start-of-drag stops during the entire gesture. The
        // old code committed `stopsRef.current` (synced from the stale prop)
        // on pointerUp, discarding the drag — the user's stop snapped back
        // on release. The fix accumulates each interim emit into stopsRef
        // and gates the prop sync behind a useEffect.
        const interimEmits: GradientStop[][] = []
        const finalEmits: GradientStop[][] = []
        function InterimSkippingHarness() {
            // value never updates in response to interim — only on the final
            // commit. Mirrors NodeGraph's interim-skip behavior.
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#000000" },
                { position: 0.3, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ])
            return (
                <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                    <GradientStopsEditor
                        label="Gradient"
                        value={stops}
                        onChange={(v, phase) => {
                            if (phase === "live") {
                                interimEmits.push(v)
                            } else {
                                finalEmits.push(v)
                                setStops(v)
                            }
                        }}
                    />
                </View>
            )
        }
        mountTestHarness(<InterimSkippingHarness />)
        const rect = getRect("gradient-bar")
        const fromX = rect.x + rect.width * 0.3
        const fromY = rect.y + rect.height / 2
        const toX = rect.x + rect.width * 0.7
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()

        // Many interim emits during the drag — the slider was actually
        // dragged. The final commit must reflect the last interim value,
        // not the start-of-drag snapshot.
        expect(interimEmits.length).toBeGreaterThan(0)
        expect(finalEmits.length).toBeGreaterThan(0)
        const final = finalEmits[finalEmits.length - 1]
        const middle = final[1]
        expect(middle).toBeDefined()
        // Without the fix, middle.position === 0.3 (the start). With the
        // fix, it's the dragged value (~0.7, clamped by neighbor at 1.0).
        expect(middle.position).toBeGreaterThan(0.5)
    })

    test("drag of a colored stop survives per-channel round-trip", () => {
        // Regression: catch any regression in interpolateColor's channel order
        // by verifying the DRAGGED stop's color is unchanged after drag (drag
        // only touches position, never color — but wiring bugs could cause
        // sampling to replace the color on commit).
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        const fromX = rect.x + rect.width * 0.5
        const fromY = rect.y + rect.height / 2
        const toX = rect.x + rect.width * 0.65
        magerie.injectDrag(fromX, fromY, toX, fromY, { steps: 4 })
        flushAll()
        const commits = values.filter(v => !v.interim)
        const finalStops = commits[commits.length - 1].value
        // Middle stop kept its green color through the drag
        expect(finalStops[1].color).toBe("#00ff00")
        // End stops unchanged
        expect(finalStops[0].color).toBe("#ff0000")
        expect(finalStops[2].color).toBe("#0000ff")
    })

    test("respects maxStops — no add beyond limit", () => {
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 1, color: "#ffffff" },
            ]}
            maxStops={2}
        />)
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        // Should still be 2
        expect(getText("stop-count")).toBe("2")
    })

    test("at maxStops, clicking mid-bar selects the nearest existing stop", () => {
        // Covers the `setSelectedIndex(nearest)` branch.
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#ff0000" },
                { position: 0.4, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ]}
            maxStops={3}
        />)
        const rect = getRect("gradient-bar")
        // Click at 0.85 — closer to the stop at 1.0 than the one at 0.4
        magerie.injectClick(rect.x + rect.width * 0.85, rect.y + rect.height / 2)
        flushAll()
        expect(getText("stop-count")).toBe("3")
        expect(getText("gradient-color-value")).toBe("#0000ff")
    })

    test("audit after bar interaction reports no errors", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#ff0000" },
            { position: 0.5, color: "#00ff00" },
            { position: 1, color: "#0000ff" },
        ]} />)
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        const issues = auditLayout("wrapper").filter(i => i.severity === "error")
        expect(issues).toHaveLength(0)
    })

    test("double-clicking a stop marker opens the color picker via NodeColorEditor's openPicker handle", () => {
        // The shortcut: first click selects the stop (mounting the
        // NodeColorEditor row); second click within DOUBLE_CLICK_MS
        // triggers NodeColorEditor's imperative openPicker(). Both ref-
        // is-already-mounted and ref-is-still-null-from-fresh-select
        // paths converge on the picker showing.
        function Harness() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <AppOverlayProvider>
                    <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                        <GradientStopsEditor
                            label="Gradient"
                            value={stops}
                            onChange={setStops}
                        />
                    </View>
                </AppOverlayProvider>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()

        // Two clicks in quick succession on the middle stop marker.
        const rect = getRect("gradient-bar")
        const midX = rect.x + rect.width * 0.5
        const midY = rect.y + rect.height / 2
        magerie.injectClick(midX, midY)
        flushAll()
        magerie.injectClick(midX, midY)
        flushAll()

        expect(elementExists("gradient-color-picker")).toBe(true)
    })

    test("a single Escape closes the picker even when a stop is selected (no double-press)", () => {
        // Regression: the editor used to keep `hasFocus=true` while the picker
        // was open, leaving its Escape callback registered beside the panel's,
        // and the editor's took the first ESC (just clearing stop-selection
        // focus), so the user had to press ESC twice to actually close the
        // picker. The panel's overlay scope now ranks over the editor's edit
        // scope too. Fix: handleSwatchPress
        // calls setHasFocus(false) before opening the picker; closePickerOverlay
        // restores it on close.
        function Harness() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <AppOverlayProvider>
                            <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                                <GradientStopsEditor
                                    label="Gradient"
                                    value={stops}
                                    onChange={setStops}
                                />
                            </View>
                        </AppOverlayProvider>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()
        advanceFrames(2)

        // Select the middle stop (sets hasFocus=true → editor registers Escape).
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        advanceFrames(2)

        // Open the picker via the swatch (now in the editor footer).
        click("gradient-selected-swatch")
        flushAll()
        advanceFrames(2)
        expect(elementExists("gradient-color-picker")).toBe(true)

        // ONE Escape press should close the picker. Before the fix this took
        // two presses — the first was eaten by the editor's still-registered
        // hasFocus Escape callback.
        pressKey("Escape", "Escape")
        flushAll()
        advanceFrames(2)
        expect(elementExists("gradient-color-picker")).toBe(false)
    })

    test("dragging from empty bar space creates a stop and drags it in one motion", () => {
        // Regression: `handleBarPointerDown` creates a new stop AND captures
        // the pointer + sets dragIndexRef, so a fused down-move-move-up
        // sequence should create-then-drag. A bug where the capture/drag
        // state isn't set on insert would leave the new stop at the initial
        // click position regardless of how far the pointer moves.
        const values: { value: GradientStop[]; interim: boolean }[] = []
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 1, color: "#ffffff" },
            ]}
            onValues={(v) => { values.length = 0; values.push(...v) }}
        />)
        const rect = getRect("gradient-bar")
        // Start the drag from ~0.3 of the bar (empty space), end at ~0.7.
        // The new stop should be created at 0.3 then dragged toward 0.7.
        const fromX = rect.x + rect.width * 0.3
        const toX = rect.x + rect.width * 0.7
        const y = rect.y + rect.height / 2
        magerie.injectDrag(fromX, y, toX, y, { steps: 4 })
        flushAll()

        expect(getText("stop-count")).toBe("3")
        const commits = values.filter(v => !v.interim)
        expect(commits.length).toBeGreaterThan(0)
        const finalStops = commits[commits.length - 1].value
        // Middle stop should have ended up closer to 0.7 than 0.3 (drag moved it)
        const middle = finalStops.find((s) => s.position > 0.1 && s.position < 0.9)
        expect(middle).toBeDefined()
        if (middle) {
            expect(middle.position).toBeGreaterThan(0.5)
        }
    })

    test("clicking empty bar creates a stop and selects it; picker requires a swatch click", () => {
        // After the NodeColorEditor migration there's no double-click
        // shortcut on empty bar - clicking inserts a stop and selects it,
        // and the user clicks the swatch in the selected-stop editor row
        // to open the picker.
        function Harness() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#000000" },
                { position: 1, color: "#ffffff" },
            ])
            return (
                <AppOverlayProvider>
                    <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                        <GradientStopsEditor
                            label="Gradient"
                            value={stops}
                            onChange={setStops}
                        />
                        <Text testID="stop-count">{String(stops.length)}</Text>
                    </View>
                </AppOverlayProvider>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()

        const rect = getRect("gradient-bar")
        const midX = rect.x + rect.width * 0.5
        const midY = rect.y + rect.height / 2
        magerie.injectClick(midX, midY)
        flushAll()

        // Click inserted a stop (2 → 3) and selected it.
        expect(getText("stop-count")).toBe("3")
        expect(elementExists("gradient-selected-swatch")).toBe(true)
        expect(elementExists("gradient-color-picker")).toBe(false)

        // Swatch click opens the picker.
        click("gradient-selected-swatch")
        flushAll()
        expect(elementExists("gradient-color-picker")).toBe(true)
    })

    test("single click on a stop does NOT open the color picker", () => {
        // Single clicks should only select the stop, not open the picker.
        function Harness() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <AppOverlayProvider>
                    <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                        <GradientStopsEditor
                            label="Gradient"
                            value={stops}
                            onChange={setStops}
                        />
                    </View>
                </AppOverlayProvider>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()

        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()

        // No picker should be present after just a single click.
        expect(elementExists("gradient-color-picker")).toBe(false)
    })

    test("blurSignal increment deselects the current stop", () => {
        // Simulates the parent Node clicking outside this editor: the
        // blurSignal counter increments and the editor should clear its
        // selection (no editor row, no accented marker).
        function Harness() {
            const [signal, setSignal] = useState(0)
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                    <GradientStopsEditor
                        label="Gradient"
                        value={stops}
                        onChange={setStops}
                        blurSignal={signal}
                    />
                    <View
                        testID="bump-blur"
                        onPointerDown={() => setSignal(s => s + 1)}
                        style={{ width: 40, height: 20, marginTop: 8 }}
                    />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()

        // Select the middle stop first (nothing is auto-selected on mount)
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        expect(elementExists("gradient-color-value")).toBe(true)

        // Click "outside" (the bump-blur sibling) → blurSignal increments
        click("bump-blur")
        flushAll()

        // Editor row should now be hidden because nothing is selected
        expect(elementExists("gradient-color-value")).toBe(false)

        // Clicking a stop after blur should re-select it
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        expect(elementExists("gradient-color-value")).toBe(true)
        expect(getText("gradient-color-value")).toBe("#00ff00")
    })

    test("blurSignal does not deselect without a bump (selection sticky)", () => {
        // Without a blurSignal increment, a once-selected stop should stay
        // selected across re-renders. This guards the case where the ref
        // comparison accidentally matches on initial mount and immediately
        // clears.
        function Harness() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                    <GradientStopsEditor
                        label="Gradient"
                        value={stops}
                        onChange={setStops}
                        blurSignal={0}
                    />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()
        // Click a stop — it should stay selected (no blur bump)
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x, rect.y + rect.height / 2)
        flushAll()
        expect(elementExists("gradient-color-value")).toBe(true)
    })

    test("real Node isSelected=true→false cascade clears the stop selection", () => {
        // Regression for the full Node.tsx → NodeParameters → GradientStopsEditor
        // cascade: when the parent Node transitions from selected to deselected,
        // the wasSelectedRef effect bumps paramBlurSignal, which should clear
        // any stop selection in the gradient editor.
        const gradientNode: GraphNode = createGraphNode({
            type: "gradientMap",
            x: 40,
            y: 40,
        })
        function Harness() {
            const [isSelected, setIsSelected] = useState(true)
            return (
                <View testID="wrapper" style={{ width: 300, height: 240 }}>
                    <Node
                        node={gradientNode}
                        isSelected={isSelected}
                        chrome={{ onSelect: () => {}, onMove: () => {} }}
                        onParamChange={() => {}}
                    />
                    <View
                        testID="deselect-button"
                        onPointerDown={() => setIsSelected(false)}
                        style={{ width: 40, height: 20 }}
                    />
                </View>
            )
        }
        mountTestHarness(<Harness />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click a stop so the editor row is visible
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        advanceFrames(3)
        // With initial default stops ([#000, #fff]) the click near x=rect.x+w*0.5
        // creates a new stop at ~0.5 and selects it — at minimum, something
        // should be selected after the click.
        expect(elementExists("gradient-color-value")).toBe(true)

        // Now simulate clicking empty board space: the parent sets isSelected=false
        click("deselect-button")
        flushAll()
        advanceFrames(3)

        // The cascade should have cleared the stop selection: the editor row
        // (which only renders when a stop is selected) is gone.
        expect(elementExists("gradient-color-value")).toBe(false)
    })
})

// Hex editing

describe("GradientStopsEditor - hex editing", () => {
    // Helper: mount and select the first stop so the hex editor row is visible.
    function mountAndSelectFirst(initial: GradientStop[]) {
        mountTestHarness(<StatefulEditor initial={initial} />)
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x, rect.y + rect.height / 2)
        flushAll()
    }

    test("clicking hex value enters edit mode", () => {
        mountAndSelectFirst([
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#ffffff" },
        ])
        click("gradient-color-value")
        expect(elementExists("gradient-color-edit")).toBe(true)
    })

    test("submitting valid hex updates the selected stop", () => {
        mountAndSelectFirst([
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#ffffff" },
        ])
        click("gradient-color-value")
        clearInput("gradient-color-edit")
        typeText("gradient-color-edit", "#00ff00")
        pressKey("Enter", "Enter")
        // Stop colors text should now contain #00ff00 at index 0
        const colors = getText("stop-colors").split(",")
        expect(colors[0]).toBe("#00ff00")
    })

    test("escape cancels hex edit", () => {
        mountAndSelectFirst([
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#ffffff" },
        ])
        click("gradient-color-value")
        clearInput("gradient-color-edit")
        typeText("gradient-color-edit", "#00ff00")
        pressKey("Escape", "Escape")
        const colors = getText("stop-colors").split(",")
        expect(colors[0]).toBe("#ff0000")
    })

    test("invalid hex input reverts on submit", () => {
        mountAndSelectFirst([
            { position: 0, color: "#ff0000" },
            { position: 1, color: "#ffffff" },
        ])
        click("gradient-color-value")
        clearInput("gradient-color-edit")
        typeText("gradient-color-edit", "not-a-color")
        pressKey("Enter", "Enter")
        const colors = getText("stop-colors").split(",")
        expect(colors[0]).toBe("#ff0000")
    })
})

// Delete stops

describe("GradientStopsEditor - delete", () => {
    test("delete removes the selected stop when above minStops", () => {
        mountTestHarness(<StatefulEditor initial={[
            { position: 0, color: "#000000" },
            { position: 0.5, color: "#888888" },
            { position: 1, color: "#ffffff" },
        ]} />)
        // Select middle by clicking at its position
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        click("gradient-delete-stop")
        expect(getText("stop-count")).toBe("2")
    })

    test("delete is a no-op at minStops", () => {
        mountTestHarness(<StatefulEditor
            initial={[
                { position: 0, color: "#000000" },
                { position: 1, color: "#ffffff" },
            ]}
            minStops={2}
        />)
        // The delete button shows only with a stop selected.
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + 1, rect.y + rect.height / 2)
        flushAll()
        click("gradient-delete-stop")
        expect(getText("stop-count")).toBe("2")
    })

    test("Delete key removes the selected stop after clicking into editor", () => {
        // Regression: pressing Delete while a stop is selected must remove the
        // stop, NOT fall through to the global node.delete command.
        mountTestHarness(<StatefulEditor
            withKeybindings
            initial={[
                { position: 0, color: "#000000" },
                { position: 0.5, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ]}
        />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click on the middle stop to select it and focus the editor
        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        advanceFrames(3)
        expect(getText("gradient-color-value")).toBe("#888888")

        // Press Delete — should remove the middle stop
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(3)
        expect(getText("stop-count")).toBe("2")
    })

    test("Backspace key also removes the selected stop", () => {
        mountTestHarness(<StatefulEditor
            withKeybindings
            initial={[
                { position: 0, color: "#000000" },
                { position: 0.5, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ]}
        />)
        magerie.flushLayout()
        advanceFrames(3)

        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        advanceFrames(3)

        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Backspace", "Backspace", {})
        flushAll()
        advanceFrames(3)
        expect(getText("stop-count")).toBe("2")
    })

    test("Delete in the editor's scope overrides a competing shortcut while focused", () => {
        // The editor's focused Delete handler (its edit:gradient-stops scope)
        // must fire INSTEAD of a lower app-scope Delete handler (which stands
        // in for node.delete here).
        let globalDeleteCalls = 0
        function CompetingRegistrar() {
            const kb = useKeybindings()
            useEffect(() => {
                kb.registerCallbackShortcut({
                    shortcut: "Delete",
                    id: "test-competing-delete",
                    callback: () => { globalDeleteCalls++ },
                    scope: "app",
                })
                return () => kb.unregisterCallbackShortcut("test-competing-delete")
            }, [kb])
            return null
        }

        function App() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <CompetingRegistrar />
                        <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                            <GradientStopsEditor
                                label="Gradient"
                                value={[
                                    { position: 0, color: "#000000" },
                                    { position: 0.5, color: "#888888" },
                                    { position: 1, color: "#ffffff" },
                                ]}
                                onChange={() => {}}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()
        advanceFrames(3)

        // Case 1: editor UNFOCUSED → competing handler should win
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(2)
        expect(globalDeleteCalls).toBe(1)

        // Case 2: click into the editor (focus it), press Delete → editor
        // callback runs, competing callback does NOT fire.
        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        advanceFrames(2)
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(2)
        // Competing count unchanged
        expect(globalDeleteCalls).toBe(1)
    })

    test("clicking the label does NOT focus the editor (focus only from bar or editor row)", () => {
        // Regression: clicking the label was showing the focus outline because
        // the outer wrapper's onPointerDown set hasFocus=true for any click
        // inside its bounding box. Focus should only come from actually
        // interacting with a stop or the selected-stop editor row.
        let globalDeleteCalls = 0
        function CompetingRegistrar() {
            const kb = useKeybindings()
            useEffect(() => {
                kb.registerCallbackShortcut({
                    shortcut: "Delete",
                    id: "test-competing-delete-label",
                    callback: () => { globalDeleteCalls++ },
                    scope: "app",
                })
                return () => kb.unregisterCallbackShortcut("test-competing-delete-label")
            }, [kb])
            return null
        }
        function App() {
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <CompetingRegistrar />
                        <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                            <GradientStopsEditor
                                label="Gradient"
                                value={[
                                    { position: 0, color: "#000000" },
                                    { position: 0.5, color: "#888888" },
                                    { position: 1, color: "#ffffff" },
                                ]}
                                onChange={() => {}}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click on the label (the "Gradient" text inside gradient-stops-editor).
        // We don't have a dedicated testID for the label, so click near the top
        // of the editor wrapper where the label lives.
        const editorRect = getRect("gradient-stops-editor")
        const barRect = getRect("gradient-bar")
        // Click above the bar — that's the label area.
        const labelY = editorRect.y + (barRect.y - editorRect.y) / 2
        magerie.injectClick(editorRect.x + 40, labelY)
        flushAll()
        advanceFrames(2)

        // Delete should now fall through to the competing (global) handler
        // because the editor was NOT focused by the label click.
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(2)
        expect(globalDeleteCalls).toBe(1)
    })

    test("Escape key clears focus so subsequent Delete no longer targets the editor", () => {
        // Regression for the Escape branch of the keybinding effect.
        let globalDeleteCalls = 0
        function CompetingRegistrar() {
            const kb = useKeybindings()
            useEffect(() => {
                kb.registerCallbackShortcut({
                    shortcut: "Delete",
                    id: "test-competing-delete-esc",
                    callback: () => { globalDeleteCalls++ },
                    scope: "app",
                })
                return () => kb.unregisterCallbackShortcut("test-competing-delete-esc")
            }, [kb])
            return null
        }

        function App() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#000000" },
                { position: 0.5, color: "#888888" },
                { position: 1, color: "#ffffff" },
            ])
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <CompetingRegistrar />
                        <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                            <GradientStopsEditor
                                label="Gradient"
                                value={stops}
                                onChange={(v) => setStops(v)}
                            />
                            <Text testID="stop-count">{String(stops.length)}</Text>
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }

        mountTestHarness(<App />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click to focus editor
        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        advanceFrames(2)

        // Press Escape → focus cleared
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Escape", "Escape", {})
        flushAll()
        advanceFrames(2)

        // Now press Delete — should fall through to the competing (global) handler
        magerie.injectKey("Delete", "Delete", {})
        flushAll()
        advanceFrames(2)
        expect(globalDeleteCalls).toBe(1)
        // Stops unchanged — editor's callback was unregistered after Escape
        expect(getText("stop-count")).toBe("3")
    })

    test("Escape deselects the stop (editor row disappears, marker accent clears)", () => {
        // doEscape clears both hasFocus and selectedIndex so the press
        // visibly does something - previously only hasFocus was cleared
        // and the editor row stayed up, making Escape feel like a no-op.
        function App() {
            const [stops, setStops] = useState<GradientStop[]>([
                { position: 0, color: "#ff0000" },
                { position: 0.5, color: "#00ff00" },
                { position: 1, color: "#0000ff" },
            ])
            return (
                <CommandProvider getContext={() => ({})} registry={testRegistry}>
                    <KeybindingsProvider>
                        <View testID="wrapper" style={{ width: 220, padding: 8 }}>
                            <GradientStopsEditor
                                label="Gradient"
                                value={stops}
                                onChange={setStops}
                            />
                        </View>
                    </KeybindingsProvider>
                </CommandProvider>
            )
        }
        mountTestHarness(<App />)
        magerie.flushLayout()
        advanceFrames(3)

        // Click middle marker → stop selected, editor row visible.
        const barRect = getRect("gradient-bar")
        magerie.injectClick(barRect.x + barRect.width * 0.5, barRect.y + barRect.height / 2)
        flushAll()
        advanceFrames(2)
        expect(elementExists("gradient-selected-swatch")).toBe(true)

        // Escape → editor row should disappear.
        magerie.setFocusByTestId("wrapper")
        magerie.injectKey("Escape", "Escape", {})
        flushAll()
        advanceFrames(2)
        expect(elementExists("gradient-selected-swatch")).toBe(false)
    })
})

// NodeParameters integration with gradient param type

describe("NodeParameters - gradient parameter", () => {
    test("renders the editor for gradientMap node defaults", () => {
        const params = gradientMapNode.getDefaultParams()
        mountTestHarness(
            <View testID="container" style={{ width: 220 }}>
                <NodeParameters
                    nodeId="test-gradient-map"
                    nodeType="gradientMap"
                    params={params as Record<string, unknown>}
                    onChange={() => {}}
                />
            </View>
        )
        expectElement("gradient-stops-editor").toBeVisible()
        expect(elementExists("gradient-stop-marker-0")).toBe(true)
        expect(elementExists("gradient-stop-marker-1")).toBe(true)
    })

    test("default gradientMap params include the colors stops array", () => {
        const params = gradientMapNode.getDefaultParams()
        expect(params.colors.length).toBe(2)
        expect(params.colors[0].position).toBe(0)
        expect(params.colors[0].color).toBe("#000000")
        expect(params.colors[1].position).toBe(1)
        expect(params.colors[1].color).toBe("#ffffff")
    })

    test("onChange propagates from gradient editor through NodeParameters", () => {
        const changes: { key: string; value: unknown; interim: boolean }[] = []
        const params = gradientMapNode.getDefaultParams()
        mountTestHarness(
            <View testID="container" style={{ width: 220 }}>
                <NodeParameters
                    nodeId="test-gradient-map"
                    nodeType="gradientMap"
                    params={params as Record<string, unknown>}
                    onChange={(key, value, phase) => {
                        changes.push({ key, value, interim: phase === "live" })
                    }}
                />
            </View>
        )
        // Click in the middle of the bar to add a stop
        const rect = getRect("gradient-bar")
        magerie.injectClick(rect.x + rect.width * 0.5, rect.y + rect.height / 2)
        flushAll()
        // The parent should have received an onChange for the "colors" key
        expect(changes.some(c => c.key === "colors")).toBe(true)
    })
})

