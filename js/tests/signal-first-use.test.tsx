// The first-use flow, MEASURED against the built UI (docs/signal-design.md v2).
//
// The design target was five actions. This walks the half a test can drive -
// everything after the subgraph exists on the board - counting real clicks
// through the real Inspector, so the number reported is measured rather than
// asserted. The two gestures it cannot drive (summoning the preset from the
// Omni menu, and the alt-drag onto the clip) are counted from the design and
// SAID to be counted, not measured.

import React from "react"
import { describe, test, expect, mountTestHarness, click, rightClick, getRect, elementExists, getText, settle, wallSleep } from "./framework"
import { actionLog } from "./test-helpers"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { SIGNAL_BINDABLE_PARAMS } from "../src/video"

/** The board after the two gestures a test cannot drive: a Speech Gate on the
 *  board, already carried by the narration clip. */
function boardAfterDrop(): { graph: Graph; presetId: string } {
    const preset = buildSpeechGateSubgraph(60, 700)
    return {
        presetId: preset.id,
        graph: {
            nodes: [
                preset,
                {
                    id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 520, height: 260,
                    label: "Video Timeline",
                    inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
                    outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
                    params: {
                        width: 1280, height: 720, fps: 30,
                        tracks: [
                            { clips: [{ id: "narration", sourceGuid: "gA", timelineStart: 0, duration: 8, sourceIn: 0, speed: 1, kind: "audio", signalGraph: { ref: preset.id } }] },
                            { clips: [{ id: "graphic", sourceGuid: "gB", timelineStart: 0, duration: 8, sourceIn: 0, speed: 1 }] },
                        ],
                    } as unknown as Record<string, unknown>,
                },
            ],
            connections: [],
        },
    }
}

describe("first use: driving the graphic from the narration", () => {
    test("three clicks from a dropped Speech Gate to a bound graphic", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={boardAfterDrop().graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-graphic').width > 0", () => getRect("timeline-clip-graphic").width > 0, { budgetMs: 8000 })

        let clicks = 0
        // (1) select the graphic clip
        click("timeline-clip-graphic"); clicks++
        // (2) open the Inspector
        click("timeline-inspector-badge-vt1"); clicks++
        await settle("elementExists('timeline-inspector-opacityvalue-vt1')", () => elementExists("timeline-inspector-opacityvalue-vt1"), { budgetMs: 8000 })

        // The channel the dropped Speech Gate publishes is offered by name -
        // nobody has to know what a gate is, which is the point of the preset.
        expect(elementExists("timeline-inspector-opacitydriven-vt1")).toBe(true)
        // (3) open the picker
        click("timeline-inspector-opacitydriven-vt1"); clicks++
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        // None is item 0; the channels follow. Exactly one channel is offered -
        // "Narration", the Speech Gate's output port label - so the preset
        // needs no naming step at all.
        expect(elementExists("context-menu-item-1")).toBe(true)
        expect(elementExists("context-menu-item-2")).toBe(false)
        // (4) pick it
        click("context-menu-item-1"); clicks++

        // "(no signal)" because no executor runs in this harness - the binding
        // landed, the channel is not publishing. The measurement is the click
        // count, and the binding is what the clicks were for.
        await settle("getText('timeline-inspector-opacityvalue-vt1').startsWith('Narration')", () =>
            getText("timeline-inspector-opacityvalue-vt1").startsWith("Narration"), { budgetMs: 2000 })
        // ...and the clip says so on the board, not only in the Inspector.
        expect(elementExists("timeline-clip-signal-graphic")).toBe(true)

        // MEASURED: four clicks here. Plus the two gestures this test cannot
        // drive (summon the preset from the Omni menu, alt-drag it onto the
        // narration clip) the flow is SIX actions, against a design target of
        // five - the extra one is that opening a menu and choosing from it is
        // two gestures, which the target counted as one.
        expect(clicks).toBe(4)
    })

    test("with no channels on the timeline there is no picker to find", async () => {
        // The affordance appears only where it can do something. Liveness: the
        // Inspector really opened and the row really rendered, so the absence
        // below is a fact and not a missed click.
        magerie.setWindowSize(1400, 1200)
        const { graph } = boardAfterDrop()
        const tl = graph.nodes[1] as unknown as { params: { tracks: Array<{ clips: Array<Record<string, unknown>> }> } }
        delete tl.params.tracks[0].clips[0].signalGraph        // no channel source left
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-graphic').width > 0", () => getRect("timeline-clip-graphic").width > 0, { budgetMs: 8000 })
        click("timeline-clip-graphic")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-opacityvalue-vt1')", () => elementExists("timeline-inspector-opacityvalue-vt1"), { budgetMs: 8000 })
        expect(getText("timeline-inspector-opacityvalue-vt1").includes("%")).toBe(true)
        expect(elementExists("timeline-inspector-opacitydriven-vt1")).toBe(false)
    })
})

describe("signal subgraph: taking it back off, through the real menu", () => {
    // Applying is an Alt-drop, a gesture with no inverse. The clip menu is
    // where every neighbouring un-apply lives (a filter has Remove, a binding
    // has Clear), so it is where this one belongs too.
    //
    // Asserted by OUTCOME and by COUNT, not by reading the row's label: a
    // context-menu row is a Pressable and `getText` on one comes back empty,
    // which is a trap that has cost this branch time before.

    /** Indexes of the open menu's clickable rows.
     *
     *  Scans a fixed range instead of stopping at the first miss: items and
     *  SEPARATORS share one index space (`context-menu-separator-<i>`), so a
     *  menu that starts "Focus, separator, ..." has no `context-menu-item-1`
     *  and a naive while-loop reports one row for a menu of twenty. */
    const menuItemIndexes = (): number[] => {
        const out: number[] = []
        for (let i = 0; i < 64; i++) if (elementExists(`context-menu-item-${i}`)) out.push(i)
        return out
    }
    async function openClipMenu(clipTestId: string): Promise<void> {
        rightClick(clipTestId)
        // Wait for the ROWS, not just the panel: the menu element gets a rect
        // before its items mount, and counting then reports one row.
        await settle("the context menu's rows", () => getRect("context-menu").width > 0 && menuItemIndexes().length > 1, { budgetMs: 2000 })
    }

    test("the LAST row on a clip carrying one removes it, and the row is gone afterwards", async () => {
        magerie.setWindowSize(1400, 1200)
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders
                    initialGraph={boardAfterDrop().graph}
                    onAction={actions.push}
                />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-narration').width > 0", () => getRect("timeline-clip-narration").width > 0, { budgetMs: 8000 })

        await openClipMenu("timeline-clip-narration")
        const withGraph = menuItemIndexes()
        expect(withGraph.length > 5).toBe(true)

        // signalGraphItems is appended last, deliberately, so the pinned menu
        // indexes above it stay valid - which makes the removal row the last.
        click(`context-menu-item-${withGraph[withGraph.length - 1]}`)
        await settle("actions.some(a => a.type === 'paramChange' && a.paramKey === 'tracks')", () => actions.ofType("paramChange").some(a =>
            a.paramKey === "tracks"), { budgetMs: 2000 })

        // THE OUTCOME: the clip lost its subgraph, the key is gone rather than
        // blanked, and the neighbouring track was not touched.
        const last = actions.ofType("paramChange").filter(a => a.paramKey === "tracks").pop()
        const tracks = last?.value as Array<{ clips: Array<Record<string, unknown>> }>
        expect("signalGraph" in tracks[0].clips[0]).toBe(false)
        expect(tracks[1].clips[0].id).toBe("graphic")

        // And the row is CONDITIONAL. Re-opening the same clip's menu loses
        // the removal row AND the whole binding section: the subgraph was what
        // published the "Narration" channel, so with it gone there is nothing
        // left to bind to. That is the right behaviour and the arithmetic says
        // so out loud - without this the test above would pass against an
        // unconditional row that merely happened to sit last.
        await settle("!elementExists('context-menu-item-0')", () => !elementExists("context-menu-item-0"), { budgetMs: 2000 })
        await openClipMenu("timeline-clip-narration")
        // Two rows go, not one: "Remove Signal Subgraph" AND "Make Unique",
        // both of which only exist while the clip carries a subgraph.
        expect(menuItemIndexes().length)
            .toBe(withGraph.length - 2 - SIGNAL_BINDABLE_PARAMS.length)
    })
})

describe("signal subgraph: the clip chip reads from what was PUBLISHED", () => {
    // The chip used to read the subgraph's port LABEL, so a clip whose source
    // has no audio - or a video clip someone dropped a Speech Gate onto -
    // wore a chip claiming to publish a channel it never emitted.
    // It reads the executor's published channels now.
    test("a clip carrying a subgraph that has published NOTHING wears no chip", async () => {
        // No executor runs in this harness, so nothing is published. Before the
        // change the chip appeared anyway, from the label alone.
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={boardAfterDrop().graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-narration').width > 0", () => getRect("timeline-clip-narration").width > 0, { budgetMs: 8000 })
        // Liveness: the clip IS carrying a subgraph - the menu row that only
        // exists then is present - so this is the chip rule, not an empty board.
        rightClick("timeline-clip-narration")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        expect(elementExists("timeline-clip-signal-source-narration")).toBe(false)
    })
})

describe("signal: a driven field shows what the channel is doing", () => {
    // The Inspector read 1.00 under a bound Opacity while the graphic was
    // being driven. That number was the clip's STATIC opacity, rendered by a
    // dimmed slider under a chip saying the field was driven - a number that is
    // not what is on screen, in the one place a user goes to check. It is the
    // reason a working binding read as broken.
    //
    // The row now shows the channel's value at the playhead, and the slider is
    // gone while the field is driven (there is nothing to drag: the executor
    // overwrites it every pass).
    test("the static slider is replaced by a readout, and an undriven field keeps its slider", async () => {
        magerie.setWindowSize(1400, 1200)
        const { graph } = boardAfterDrop()
        // Bind the graphic's opacity, which is the state in the report.
        const tl = graph.nodes[1] as unknown as { params: { tracks: Array<{ clips: Array<Record<string, unknown>> }> } }
        tl.params.tracks[1].clips[0].signalBindings = [{ param: "opacity", channel: "Narration" }]
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-graphic').width > 0", () => getRect("timeline-clip-graphic").width > 0, { budgetMs: 8000 })
        click("timeline-clip-graphic")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-opacityvalue-vt1')", () => elementExists("timeline-inspector-opacityvalue-vt1"), { budgetMs: 8000 })

        // Opacity IS driven on this clip, so the row reads the CHANNEL rather
        // than a number - and says the channel is not publishing yet, because
        // in this harness no executor has run. A row that said "Narration"
        // flat would be claiming something that is not happening, which is how
        // a workflow that silently did nothing still looked set up.
        expect(getText("timeline-inspector-opacityvalue-vt1")).toBe("Narration (no signal)")
        // ...and the row below it is the readout, not a slider.
        expect(elementExists("timeline-inspector-opacitynow-vt1")).toBe(true)

        // Scale is NOT driven on this clip, so it keeps its slider and has no
        // readout. Without this the test would pass for a panel that had
        // replaced every slider.
        expect(elementExists("timeline-inspector-scalenow-vt1")).toBe(false)
        expect(elementExists("timeline-inspector-scale-vt1")).toBe(true)
    })
})
