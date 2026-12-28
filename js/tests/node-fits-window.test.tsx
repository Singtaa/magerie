// @census nodes
// Every node type, as it lands from the Omni menu (its default params), fits
// the default window at 100%: its body, then the gap and its title pill, under
// the title bar's pills, in the 1280x800 window a first launch opens. A node
// taller than that has controls a newcomer cannot reach without zooming out,
// and a Handbook step that names one of them sends the reader below the
// window's edge (the Color grade walk of 24 Nov 2026 met that on Color Balance,
// in a 1000 pt window, where it landed halfway down).
//
// Whether such a node should be shorter is an open look question (#1352),
// so this test does not go red on main for the nodes already taller: they are
// listed as known, with their issue. A new node, or a node that grows, past
// the line fails here. A known node that now fits fails too, so the list
// only ever shrinks.
//
// The window is read live (the test window is pinned to the shipping default
// by test-viewport-parity), so the line moves with it.

import { describe, test, expect, beforeEach } from "./framework"
import { calculateNodeMinSize, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "../src/node-graph"
import { TITLEBAR_PILLS_BOTTOM } from "../src/panels"
import { getNodeRegistry } from "../src/nodes"
import { SHARE_PAUSED } from "../src/share"
import { _setSharePausedForTests } from "../src/share/testing"
import type { ElementSnapshot } from "../src/frame-debugger/types"

/** Taller than the default window today, pending a look decision (#1352). Each
 *  entry is the height it had when listed, so growing further fails too.
 *  Color Balance, the node #1352 was filed on, was thought to fit (a stored
 *  704 pt); #1470 found it drawn at 789, its flat group labels uncounted. */
const KNOWN_TALLER: Record<string, { height: number; issue: string }> = {
    // The heights each draws since #1470 (the stored height had been 1 to 3
    // short of the drawn body).
    tileGrid: { height: 875, issue: "#1352" },
    particles: { height: 839, issue: "#1352" },
    // Its Angle map card (#1396), kept taller. 726 on the Mac and on Windows.
    scatter: { height: 724, issue: "#1352" },
    // Listed by #1470, not grown: each was already drawn this tall, and the
    // stored height (703, 704) missed its flat group labels.
    channelMix: { height: 775, issue: "#1352" },
    colorBalance: { height: 789, issue: "#1352" },
}

/** Types whose definition depends on what is installed (an addon model is a
 *  placeholder until its model is), so their size is not the app's to pin. */
const isInstallDependent = (type: string) => type.startsWith("addon:")

function windowSize(): { width: number; height: number } {
    const snapshot = magerie.snapshotElementTree() as ElementSnapshot | null
    // Liveness: no snapshot would make the line below vacuous.
    expect(snapshot !== null).toBe(true)
    return { width: (snapshot as ElementSnapshot).rect.w, height: (snapshot as ElementSnapshot).rect.h }
}

describe("every node fits the default window (#1352)", () => {
    beforeEach(() => _setSharePausedForTests(SHARE_PAUSED))

    test("each type's default size, its title pill included, fits under the title bar; the taller ones are known", () => {
        const win = windowSize()
        expect(win.width).toBe(1280)
        expect(win.height).toBe(800)
        const maxBody = win.height - TITLEBAR_PILLS_BOTTOM - PILL_BELOW_GAP - NODE_TITLE_PILL_HEIGHT

        const registry = getNodeRegistry()
        const taller: string[] = []
        const grew: string[] = []
        const nowFits: string[] = []
        const wider: string[] = []
        let checked = 0
        for (const def of registry.getAll()) {
            if (isInstallDependent(def.type)) continue
            const size = calculateNodeMinSize(def.type, def.getDefaultParams() as Record<string, unknown>)
            checked++
            if (size.width > win.width) wider.push(`${def.type} ${size.width}`)
            const known = KNOWN_TALLER[def.type]
            if (size.height > maxBody) {
                if (!known) taller.push(`${def.type} ${size.height}`)
                else if (size.height > known.height) grew.push(`${def.type} ${known.height} -> ${size.height}`)
            } else if (known) {
                nowFits.push(`${def.type} ${size.height}`)
            }
        }
        // Liveness: the registry was walked, not an empty one.
        expect(checked > 100).toBe(true)

        if (taller.length) throw new Error(`Taller than the ${maxBody} pt a node may be in the default window (${win.width}x${win.height}): ${taller.join(", ")}. Make it fit, or list it in KNOWN_TALLER with the issue.`)
        if (grew.length) throw new Error(`A known-taller node grew: ${grew.join(", ")}. #1352 is an open look question; do not make it worse.`)
        if (nowFits.length) throw new Error(`Now fits, so take it out of KNOWN_TALLER: ${nowFits.join(", ")}.`)
        expect(wider).toEqual([])
    })
})
