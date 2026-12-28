// Ctrl on a drag (#993 with frame alignment): it drops snapping on both
// platforms, read per move. On Windows Ctrl is also the key that picks a
// grouped member itself, so the Ctrl a deep press latched is deep's until
// it is let go. On Mac deep is Cmd, and nothing changes.

import { describe, test, expect } from "./framework"
import { dragKeysAtPress, snapOffKey } from "../src/node-graph"

const keys = (meta: boolean, ctrl: boolean) => ({ metaKey: meta, ctrlKey: ctrl })

describe("drag keys: deep at the press, snap-off per move", () => {
    test("the press: deep is the primary modifier; Ctrl latches only where deep moved a member alone", () => {
        const rows: Array<[string, boolean, boolean, boolean, { deep: boolean; deepCtrl: boolean }]> = [
            // platform, meta, ctrl, movesGroup -> result
            ["macos", true, false, true, { deep: true, deepCtrl: false }],
            ["macos", false, true, true, { deep: false, deepCtrl: false }],
            ["macos", false, false, true, { deep: false, deepCtrl: false }],
            ["windows", false, true, true, { deep: true, deepCtrl: true }],
            ["windows", false, true, false, { deep: true, deepCtrl: false }],
            ["windows", true, false, true, { deep: false, deepCtrl: false }],
            ["windows", false, false, true, { deep: false, deepCtrl: false }],
        ]
        for (const [platform, meta, ctrl, movesGroup, want] of rows) {
            expect(dragKeysAtPress(keys(meta, ctrl), platform, movesGroup)).toEqual(want)
        }
    })

    test("per move: Ctrl drops snapping, except the latched Ctrl, until released", () => {
        const rows: Array<[boolean, boolean, { off: boolean; deepCtrl: boolean }]> = [
            // ctrl now, latched -> result
            [true, false, { off: true, deepCtrl: false }],
            [false, false, { off: false, deepCtrl: false }],
            [true, true, { off: false, deepCtrl: true }],
            [false, true, { off: false, deepCtrl: false }],
        ]
        for (const [ctrl, latched, want] of rows) expect(snapOffKey({ ctrlKey: ctrl }, latched)).toEqual(want)
    })

    test("on Windows: Ctrl-press a grouped member, let go, press Ctrl again", () => {
        let { deepCtrl } = dragKeysAtPress(keys(false, true), "windows", true)
        const offs: boolean[] = []
        for (const ctrl of [true, true, false, true, true]) {
            const k = snapOffKey({ ctrlKey: ctrl }, deepCtrl)
            deepCtrl = k.deepCtrl
            offs.push(k.off)
        }
        // Snapping holds while the deep Ctrl is down, and drops on the next Ctrl.
        expect(offs).toEqual([false, false, false, true, true])
    })
})
