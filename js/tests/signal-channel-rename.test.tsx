// Renaming a channel, after one-name port labels landed (main 2bf595ba).
//
// The field report was against the SUBGRAPH: renaming the Clip Audio and
// Narration nodes inside a Speech Gate, then going back to the board, left the
// wrapper's port labels behind. That was fixed at the reconcile layer - a
// slot's label is derived from the inner node on every commit, and a rename
// on the wrapper writes through to the inner node.
//
// That fix is pinned by subgraph-one-name.test. What is pinned HERE is the
// consequence for signals, which is the whole reason the report mattered:
// docs/signal-design.md says "naming a channel is renaming the node", and
// `signalGraphInterface` reads the output slot's label. Before the fix those
// were two strings that happened to start equal. These tests assert they are
// now one string, end to end - the rename reaches the timeline's channel list,
// and a binding that named the old channel goes inert rather than wrong.

import React from "react"
import { describe, test, expect, mountTestHarness, click, rightClick, getRect, getText, elementExists, settle, wallSleep } from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { applyGraphAction, loadSubgraphInternalGraph, commitSubgraph } from "../src/node-graph"
import { signalGraphInterface } from "../src/video"
import { SPEECH_GATE_CHANNEL_NAME } from "../src/node-graph/signalPresets"
import type { Graph, GraphNode } from "../src/node-graph/types"

/** A Speech Gate on the board, carried by the narration clip, with the graphic
 *  clip bound to the channel it publishes. */
function board(): { graph: Graph; preset: GraphNode } {
    const preset = buildSpeechGateSubgraph(60, 700)
    return {
        preset,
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
                            { clips: [{ id: "graphic", sourceGuid: "gB", timelineStart: 0, duration: 8, sourceIn: 0, speed: 1, signalBindings: [{ param: "opacity", channel: SPEECH_GATE_CHANNEL_NAME }] }] },
                        ],
                    } as unknown as Record<string, unknown>,
                },
            ],
            connections: [],
        },
    }
}

/** The channel the graphic clip's opacity is driven by, or undefined. */
function bindingOf(g: Graph, clipId = "graphic"): string | undefined {
    const vt = g.nodes.find(n => n.id === "vt1")
    const tracks = (vt?.params as { tracks?: Array<{ clips: Array<{ id: string; signalBindings?: Array<{ param: string; channel: string }> }> }> } | undefined)?.tracks ?? []
    return tracks.flatMap(t => t.clips).find(c => c.id === clipId)
        ?.signalBindings?.find(b => b.param === "opacity")?.channel
}

/** The Signal node inside a Speech Gate - the one whose name IS the channel. */
function signalNodeId(preset: GraphNode): string {
    const interior = loadSubgraphInternalGraph(preset)
    const n = interior.nodes.find(x => x.type === "signal")
    if (!n) throw new Error("the preset has no Signal node")
    return n.id
}

describe("signal: naming a channel IS renaming the node", () => {
    test("rename the Signal node to VO and the wrapper's output port reads VO", () => {
        const { graph, preset } = board()
        // Liveness: it says Narration right now, so the rename below changes
        // something rather than passing against a wrapper that always said VO.
        expect(signalGraphInterface(preset)?.name).toBe(SPEECH_GATE_CHANNEL_NAME)

        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort",
            nodeId: preset.id,
            slotNodeId: signalNodeId(preset),
            label: "VO",
        })
        const after = next.nodes.find(n => n.id === preset.id)!
        expect(signalGraphInterface(after)?.name).toBe("VO")
        // And it is ONE name: the inner node carries it too, not just the slot.
        const interior = loadSubgraphInternalGraph(after)
        expect(interior.nodes.find(n => n.type === "signal")?.label).toBe("VO")
    })

    test("the other direction: renaming the INNER node carries out to the port", () => {
        // Same reducer, addressed by the inner node - which is what "rename it
        // inside, exit, the wrapper follows" resolves to.
        const { graph, preset } = board()
        const inner = signalNodeId(preset)
        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: inner, label: "Dialogue",
        })
        const after = next.nodes.find(n => n.id === preset.id)!
        expect(loadSubgraphInternalGraph(after).nodes.find(n => n.id === inner)?.label).toBe("Dialogue")
        expect(signalGraphInterface(after)?.name).toBe("Dialogue")
    })

    test("renaming the Clip Media node does NOT change the channel", () => {
        // The INPUT port's name is not the channel - only the signal OUTPUT's
        // is. Without this, "the rename reached the channel" would pass for a
        // wrapper that took its name from whichever port was renamed last.
        const { graph, preset } = board()
        const interior = loadSubgraphInternalGraph(preset)
        const media = interior.nodes.find(n => n.type === "clipMedia")!
        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: media.id, label: "Voice Track",
        })
        const after = next.nodes.find(n => n.id === preset.id)!
        expect(signalGraphInterface(after)?.name).toBe(SPEECH_GATE_CHANNEL_NAME)
        const slots = (after.params as { portSlots: Array<{ label: string; direction: string }> }).portSlots
        expect(slots.find(s => s.direction === "input")?.label).toBe("Voice Track")
    })
})

describe("signal: a rename reaches the timeline, and the binding follows", () => {
    // Asserted by ROW COUNT and by OUTCOME, never by reading a row's label: a
    // context-menu row is a Pressable and `getText` on one comes back empty.
    // (Items and separators also share one index space, so a while-loop that
    // stops at the first miss under-counts; this scans a fixed range.)
    const menuItemIndexes = (): number[] => {
        const out: number[] = []
        for (let i = 0; i < 64; i++) if (elementExists(`context-menu-item-${i}`)) out.push(i)
        return out
    }
    async function mountBoard(graph: Graph): Promise<void> {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-graphic').width > 0", () => getRect("timeline-clip-graphic").width > 0, { budgetMs: 8000 })
    }
    /** Open the graphic clip's driven-by picker; returns its row indexes.
     *  Row 0 is None, then one row per live channel, then a "(missing)" row
     *  when the clip names a channel nothing publishes. */
    async function openDrivenBy(): Promise<number[]> {
        click("timeline-clip-graphic")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-opacitydriven-vt1')", () => elementExists("timeline-inspector-opacitydriven-vt1"), { budgetMs: 3000 })
        click("timeline-inspector-opacitydriven-vt1")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        return menuItemIndexes()
    }

    test("before the rename: the clip publishes Narration and exactly one channel is offered", async () => {
        // The baseline the next test moves away from. Without it, "three rows
        // after the rename" says nothing about what changed.
        const { graph } = board()
        await mountBoard(graph)
        // The producer chip is gated on what the EXECUTOR published (a clip
        // that emits nothing must not claim to publish), and no executor runs
        // in this harness - so the rename claim rides the picker rows below,
        // which is where a user reads the channel anyway.
        expect(elementExists("timeline-clip-signal-source-narration")).toBe(false)

        const rows = await openDrivenBy()
        // None + Narration. No "(missing)" row: the binding names a channel
        // that exists.
        expect(rows.length).toBe(2)
        click(`context-menu-item-${rows[1]}`)
        await settle("the opacity readout naming the speech gate", () =>
            getText("timeline-inspector-opacityvalue-vt1").startsWith(SPEECH_GATE_CHANNEL_NAME), { budgetMs: 2000 })
    })

    test("after renaming to VO: the clip publishes VO, VO is offered, and the binding came with it", async () => {
        const { graph, preset } = board()
        const renamed = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "VO",
        })
        await mountBoard(renamed)

        // THE FIELD REPORT: the rename reached the timeline. Read off the
        // driven-by picker, which is what the report showed - the producer
        // chip needs a published channel and this harness runs no executor.
        //
        // TWO rows, not three. Before the rename transaction this was None +
        // VO + "Narration (missing)": the rename reached the channel list but
        // left the binding behind on a name nobody published any more, and
        // re-binding by hand was the user's job. Now the binding came with it,
        // so there is nothing stale to show.
        const rows = await openDrivenBy()
        expect(rows.length).toBe(2)

        // And the clip is ALREADY driven by VO - nothing was clicked here.
        // startsWith, not equals: no executor runs in this harness, so the
        // readout correctly appends "(no signal)".
        expect(getText("timeline-inspector-opacityvalue-vt1").startsWith("VO")).toBe(true)
    })

    test("a channel that genuinely went away still shows as missing, and the row is inert", async () => {
        // The "(missing)" row did not go away with the rename transaction - it
        // moved to the case it was always for: the subgraph the clip carried is
        // GONE, so nothing publishes the name and there is nothing to carry the
        // binding to. It exists to be SEEN, not re-selected.
        const { graph } = board()
        const vt = graph.nodes.find(n => n.id === "vt1")!
        const tracks = (vt.params as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks
        delete tracks[0].clips[0].signalGraph          // the narration clip carries nothing now

        await mountBoard(graph)
        const rows = await openDrivenBy()
        // None + "Narration (missing)". No live channel at all.
        expect(rows.length).toBe(2)
        const before = getText("timeline-inspector-opacityvalue-vt1")
        expect(before.startsWith(SPEECH_GATE_CHANNEL_NAME)).toBe(true)
        click(`context-menu-item-${rows[1]}`)
        await wallSleep(200)
        expect(getText("timeline-inspector-opacityvalue-vt1")).toBe(before)
    })
})

describe("signal: the rename transaction", () => {
    // THE DESIGN DECISION. A binding names a CHANNEL, and
    // naming by string is what lets three split pieces of one narration, or two
    // subgraphs, feed one driver. An id cannot express that. So the breakage a
    // rename used to cause is removed at the other end: the rename is a
    // document-wide transaction that carries every binding with it, in the one
    // reducer step the undo entry already covers.

    test("renaming the channel carries the binding that named it", () => {
        const { graph, preset } = board()
        // Liveness: the binding names Narration BEFORE, so the assertion after
        // is about the rename and not about a fixture that always said VO.
        expect(bindingOf(graph)).toBe(SPEECH_GATE_CHANNEL_NAME)

        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "VO",
        })
        expect(bindingOf(next)).toBe("VO")
    })

    test("it is ONE step: the reducer returns the renamed subgraph AND the rewritten binding", () => {
        // Undo is a graph snapshot, so "one undo step" reduces to "one reducer
        // call produced both halves". Split across two actions, Cmd+Z would
        // leave the document in the state this decision exists to prevent.
        const { graph, preset } = board()
        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "VO",
        })
        expect(signalGraphInterface(next.nodes.find(n => n.id === preset.id))?.name).toBe("VO")
        expect(bindingOf(next)).toBe("VO")
    })

    test("a binding on a DIFFERENT channel is left alone", () => {
        // Without this, "the binding says VO" would pass for a transaction that
        // rewrote every binding on the timeline regardless of what it named.
        const { graph, preset } = board()
        const vt = graph.nodes.find(n => n.id === "vt1")!
        const tracks = (vt.params as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks
        tracks[1].clips[0].signalBindings = [
            { param: "opacity", channel: SPEECH_GATE_CHANNEL_NAME },
            { param: "scale", channel: "Music" },
        ]
        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "VO",
        })
        const after = (next.nodes.find(n => n.id === "vt1")!.params as { tracks: Array<{ clips: Array<{ id: string; signalBindings?: Array<{ param: string; channel: string }> }> }> }).tracks
        const bindings = after[1].clips[0].signalBindings!
        expect(bindings.find(b => b.param === "opacity")!.channel).toBe("VO")
        expect(bindings.find(b => b.param === "scale")!.channel).toBe("Music")
    })

    test("renaming one of TWO same-named subgraphs leaves the bindings on the surviving name", () => {
        // The reason the rewrite is guarded rather than unconditional: the
        // channel the binding names did not go anywhere - the rename only
        // narrowed what feeds it. Moving the consumer off a live channel
        // would be a worse bug than the one this fixes.
        const { graph, preset } = board()
        const second = buildSpeechGateSubgraph(60, 1400)
        expect(signalGraphInterface(second)?.name).toBe(SPEECH_GATE_CHANNEL_NAME)   // liveness: same name
        graph.nodes.push(second)
        const vt = graph.nodes.find(n => n.id === "vt1")!
        const tracks = (vt.params as { tracks: Array<{ clips: Array<Record<string, unknown>> }> }).tracks
        tracks[0].clips.push({
            id: "narration-2", sourceGuid: "gC", timelineStart: 10, duration: 6, sourceIn: 0, speed: 1,
            kind: "audio", signalGraph: { ref: second.id },
        })

        const next = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "VO",
        })
        expect(signalGraphInterface(next.nodes.find(n => n.id === preset.id))?.name).toBe("VO")
        expect(bindingOf(next)).toBe(SPEECH_GATE_CHANNEL_NAME)
    })

    test("the interior side: committing a renamed inner node carries the bindings too", () => {
        // The OTHER way to rename: descend into the subgraph, rename the Signal
        // node there, come back out. That never touches `renameSubgraphPort` -
        // it is a plain `renameNode` on the interior, folded back by
        // `commitSubgraph` on exit. Both sides fold through that commit, which
        // is why the transaction lives there and not in the reducer case.
        const { graph, preset } = board()
        const interior = loadSubgraphInternalGraph(preset)
        const inner = signalNodeId(preset)
        const edited = {
            ...interior,
            nodes: interior.nodes.map(n => (n.id === inner ? { ...n, label: "VO" } : n)),
        }
        const next = commitSubgraph(graph, preset.id, edited)
        expect(signalGraphInterface(next.nodes.find(n => n.id === preset.id))?.name).toBe("VO")
        expect(bindingOf(next)).toBe("VO")
    })

    test("a commit that did NOT rename anything leaves the bindings alone", () => {
        // `commitSubgraph` runs on every exit from a subgraph and on every
        // reconcile. Without the same-node-id-and-label-changed guard it would
        // be a rewrite looking for an excuse.
        const { graph, preset } = board()
        const interior = loadSubgraphInternalGraph(preset)
        const next = commitSubgraph(graph, preset.id, interior)
        expect(bindingOf(next)).toBe(SPEECH_GATE_CHANNEL_NAME)
    })

    test("deleting the Signal node and adding another is NOT read as a rename", () => {
        // The renames are matched by inner NODE ID. Matching by position or by
        // "the signal output's label changed" would call this a rename and drag
        // every binding onto a channel the user never named.
        const { graph, preset } = board()
        const interior = loadSubgraphInternalGraph(preset)
        const inner = signalNodeId(preset)
        const replacement = { ...interior.nodes.find(n => n.id === inner)!, id: "signal-fresh", label: "VO" }
        const edited = {
            ...interior,
            nodes: interior.nodes.filter(n => n.id !== inner).concat(replacement),
            connections: interior.connections.map(c => ({
                ...c,
                toNodeId: c.toNodeId === inner ? "signal-fresh" : c.toNodeId,
                toPortId: c.toNodeId === inner ? c.toPortId.replace(inner, "signal-fresh") : c.toPortId,
            })),
        }
        const next = commitSubgraph(graph, preset.id, edited)
        expect(bindingOf(next)).toBe(SPEECH_GATE_CHANNEL_NAME)
    })
})

describe("signal: a merged channel says so in the picker", () => {
    // L3: a Signal node renamed to "Signal 1" silently
    // merges with the wired port of that name. It is the same mechanism as the
    // merge that IS the feature, so the fix is not to reserve the wired names -
    // it is to stop the merge being silent. The picker prints the contributor
    // count, which reads as information for three narration pieces and as a
    // warning for an accidental collision.
    async function mountBoard(graph: Graph): Promise<void> {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={graph} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-graphic').width > 0", () => getRect("timeline-clip-graphic").width > 0, { budgetMs: 8000 })
    }
    async function openDrivenBy(): Promise<void> {
        click("timeline-clip-graphic")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-opacitydriven-vt1')", () => elementExists("timeline-inspector-opacitydriven-vt1"), { budgetMs: 3000 })
        click("timeline-inspector-opacitydriven-vt1")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
    }
    /** Every row label in the open menu, by index. Rows carry a `-label` Text
     *  (the row itself is a Pressable, whose getText is empty). */
    const rowLabels = (): string[] => {
        const out: string[] = []
        for (let i = 0; i < 64; i++) if (elementExists(`context-menu-item-${i}`)) out.push(getText(`context-menu-item-${i}-label`))
        return out
    }

    test("one contributor prints the bare name", async () => {
        // The baseline the collision test moves away from. Without it, "(2
        // sources)" says nothing about what the second contributor did.
        const { graph } = board()
        await mountBoard(graph)
        await openDrivenBy()
        expect(rowLabels()).toEqual(["None", SPEECH_GATE_CHANNEL_NAME])
    })

    test("a Signal node renamed onto a wired port's name shows as 2 sources", async () => {
        const { graph, preset } = board()
        // Wire something into in-signal-1, so "Signal 1" is a live channel.
        graph.nodes.push({
            id: "curve1", type: "curve", x: 60, y: 900, width: 200, height: 120, label: "Curve",
            inputs: [], outputs: [{ id: "curve1-out-signal", name: "Signal", type: "signal" }],
            params: {},
        } as unknown as GraphNode)
        graph.nodes.find(n => n.id === "vt1")!.inputs.push({ id: "vt1-in-signal-1", name: "Signal 1", type: "signal" })
        graph.connections.push({
            id: "c1", fromNodeId: "curve1", fromPortId: "curve1-out-signal",
            toNodeId: "vt1", toPortId: "vt1-in-signal-1",
        })
        // Now rename the clip subgraph's channel onto it.
        const renamed = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: preset.id, slotNodeId: signalNodeId(preset), label: "Signal 1",
        })
        await mountBoard(renamed)
        await openDrivenBy()
        // ONE row for the channel, because it IS one channel - and the count
        // is what says two things are feeding it.
        expect(rowLabels()).toEqual(["None", "Signal 1 (2 sources)"])
    })
})
