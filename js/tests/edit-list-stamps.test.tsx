// A track's edit list against the first stamp a decoder hands out (#1536,
// src/core/video/EditListStamps.h): the file says what the presentation skips
// and delays, the stamp says what the decoder did with it. Pure, so every
// answer runs on any machine; what comes out of the engine is
// flash-beep.test.tsx and audio-priming.test.tsx.
//
// The stamps were read on 30 Dec 2026 on two PCs, from the films of
// flash-beep.test.tsx and tiny.mp4. Windows 11 (22631) takes the skip off.
// Windows 10 (19045) adds it, so everything starts two skips late, but takes it
// off like Windows 11 in a file with a delay: the version alone says nothing.

import { describe, test, expect } from "./framework"

/** What comes off, in skips; null: the stamp fits nothing. */
const skips = (stamp: number, skip: number, empty = 0, first = 0) => {
    const off = magerie.video._editListStampOffsetForTests(stamp, skip, empty, first)
    return off === null ? null : Math.round(off / skip * 1e6) / 1e6
}

const ONE = 1024 / 44100
const ONE48 = 1024 / 48000
const TWO = 2112 / 48000
/** Two frames at 30 fps: where a B-frame film's first picture lies, and what
 *  its edit list skips. */
const PICTURE = 1024 / 15360

describe("an edit list and the decoder's first stamp (#1536)", () => {
    test("Windows 11 took the skip off: not one stamp may move", () => {
        // Sound, at the file's rate and resampled: the first piece is all lead-in.
        expect([skips(0, ONE), skips(0, ONE48), skips(0, TWO), skips(-0.0007, TWO)]).toEqual([0, 0, 0, 0])
        // Picture: 30 fps, and tiny.mp4's two frames at 8 fps.
        expect([skips(0, PICTURE, 0, PICTURE), skips(0, 0.25, 0, 0.25)]).toEqual([0, 0])
    })

    test("after a delay both took it off, and the delay stays", () => {
        // Half a second of nothing: the picture starts at its end, the sound's
        // lead-in just before it.
        expect([skips(0.5, PICTURE, 0.5, PICTURE), skips(0.4786667, ONE48, 0.5)]).toEqual([0, 0])
    })

    test("Windows 10 added the skip: it comes off twice", () => {
        expect([skips(0.0232199, ONE), skips(0.0213333, ONE48), skips(0.044, TWO)]).toEqual([2, 2, 2])
        // The first picture already lies one skip into the file.
        expect([skips(0.1333332, PICTURE, 0, PICTURE), skips(0.5, 0.25, 0, 0.25)]).toEqual([2, 2])
        // Were it added after a delay too (seen nowhere), only the skip goes.
        expect([skips(0.5 + ONE48, ONE48, 0.5), skips(0.5 + 2 * PICTURE, PICTURE, 0.5, PICTURE)]).toEqual([2, 2])
    })

    test("a picture stamped as it lies in the file: the skip comes off once", () => {
        expect(skips(PICTURE, PICTURE, 0, PICTURE)).toBe(1)
    })

    test("a trim: the first picture lies before what the film skips to", () => {
        expect([skips(0, 5, 0, 0), skips(5, 5, 0, 0)]).toEqual([0, 2])
    })

    // Half of a 30 fps frame. The two sums meet: a decoder that ADDS the skip
    // stamps the half-cut first frame 0 + 16.7 ms, one that takes it off and
    // leaves that frame out stamps the second frame 33.3 - 16.7 ms. The stamp
    // alone cannot tell them apart, and the rule takes the first, the one seen
    // (Windows 10). flash-beep.test.tsx asks the decoder itself (beep-half.mp4).
    test("a skip of half a frame", () => {
        const HALF = 256 / 15360
        expect([skips(0, HALF), skips(-HALF, HALF)], "taken off, the first frame there").toEqual([0, 0])
        expect(skips(HALF, HALF), "added, or the first frame left out").toBe(2)
    })

    test("a stamp that fits none of them, or a file that skips nothing: nothing may change", () => {
        expect([skips(0.3, ONE48), skips(0, ONE48, 0.5), skips(1.5 * PICTURE, PICTURE, 0, PICTURE)]).toEqual([null, null, null])
        const nothing = magerie.video._editListStampOffsetForTests
        expect([nothing(0.5, 0, 0.5, 0), nothing(0, 0, 0, 0)]).toEqual([0, 0])
    })
})
