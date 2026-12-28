// #673: a demo caption pill's corner AA is two-state across takes.
//
// The first hypothesis was a sub-pixel origin. The recorder's caption is an
// absolutely-positioned View anchored by `left` and `bottom`, sized by its
// Text child's measured run:
//
//     left: 56, bottom: 52, padding 30/18, borderRadius 14,
//     backgroundColor rgba(10,10,14,0.72), backdropBlur 12
//
// `left` and `bottom` are whole numbers, but the WIDTH is 30 + measured text
// width + 30 and the HEIGHT is 18 + measured line height + 18 - so the right
// edge, and because the box is anchored from the BOTTOM the top edge too,
// land wherever the font's metrics put them. A rounded corner on a fractional
// coordinate rasterizes at partial coverage, which is somewhere a one-level
// difference could come from.
//
// MEASURED, AND IT IS NOT THAT. All four stroke-feel captions land on whole
// logical pixels - Yoga rounds layout to the pixel grid via pointScaleFactor,
// so there is no fractional origin to snap and nothing here for a snap fix to
// do. This file pins that, because it is the cheap check that stops the next
// person re-deriving the same dead end, and because it WOULD go red if the
// caption style ever grew a percentage padding, a centred origin or a
// fractional font size, which is the change that would make the hypothesis
// true after all.
//
// The real cause was not the pill at all: a random layer id printed by hidden
// debug Text moved the caption's glyphs to a different glyph-atlas cell. See
// layer-id-source.test.tsx.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { View, Text } from "magerie-react"

/** The recorder's caption, copied from js/tests/video-recorder.test.tsx.
 *  Copied rather than imported because that module only registers under
 *  MAGERIE_RECORD and importing it here would drag the whole recorder in. */
const PILL = {
    position: "absolute" as const,
    left: 56,
    bottom: 52,
    paddingLeft: 30,
    paddingRight: 30,
    paddingTop: 18,
    paddingBottom: 18,
    borderRadius: 14,
    backgroundColor: "rgba(10,10,14,0.72)",
    backdropBlur: 12,
}

const STAGE_BG = "#1e1e22"

/** The stage the recorder lays out in: 1280x720 logical, 2x physical. */
function Stage({ text }: { text: string }) {
    return (
        <View style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 720, backgroundColor: STAGE_BG }}>
            <View testID="pill" style={PILL}>
                <Text style={{ fontSize: 38, color: "#f2f2f4" }}>{text}</Text>
            </View>
        </View>
    )
}

/** stroke-feel's four captions. The fourth is the one #673 was seen on. */
const CAPTIONS = ["flick", "squiggle", "slow, loaded", "cross flick"]

function mountPill(text: string) {
    mountTestHarness(<Stage text={text} />)
    advanceFrames(2)
    magerie.flushLayout()
    magerie.forceRender()
    return magerie.findElementByTestId("pill")
}

/** Is `v` on a whole PHYSICAL pixel? The stage renders at 2x, so a logical
 *  half still lands on a whole physical pixel; only a finer fraction is
 *  genuinely sub-pixel. */
const wholePhysical = (v: number) => Math.abs(v * 2 - Math.round(v * 2)) < 1e-6

describe("#673 caption pill geometry", () => {
    for (const text of CAPTIONS) {
        test(`"${text}" pill lands on whole physical pixels on every edge`, () => {
            const el = mountPill(text)
            expect(el).not.toBeNull()
            if (!el) return
            const r = el.getScreenRect()

            // LIVENESS FIRST. Every assertion below is about geometry, and
            // geometry is reported whether or not anything was drawn - a pill
            // that rendered nothing still has a rect. So prove the pill is on
            // screen before believing anything about where its edges are.
            expect(r.width).toBeGreaterThan(60)
            expect(r.height).toBeGreaterThan(20)

            for (const [edge, v] of [
                ["left", r.x],
                ["top", r.y],
                ["right", r.x + r.width],
                ["bottom", r.y + r.height],
            ] as const) {
                expect(`${edge}=${v} whole=${wholePhysical(v)}`)
                    .toBe(`${edge}=${v} whole=true`)
            }
        })
    }
})

