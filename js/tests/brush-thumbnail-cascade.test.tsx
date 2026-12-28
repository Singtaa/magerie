// One brush param commit must not invalidate every brush's thumbnail (#546 H1.6).
//
// index.tsx hydrates the recorded-path map for every brush in the document
// from a single effect keyed on `brushSourceNodes.map(id + JSON.stringify(
// params)).join("|")`. Editing one slider on one brush changes that key, so
// the loop re-records ALL of them - and setRecordedBrushPath used to bump the
// content-address version and free that node's cached thumbnail textures
// every time, unconditionally. One param commit therefore re-rendered every
// brush thumbnail in the document (15 in library.mage), on a path the #311
// regen queue never covered, and freed textures the toolbar chips were still
// displaying.
//
// The fix makes re-recording an IDENTICAL stroke a no-op, so the cascade
// costs nothing for the brushes that didn't change.
//
// Diagnosis: docs/archive/reviews/brush-preview-diagnosis-2026-08-08.md

import { describe, test, expect } from "./framework"
import { setRecordedBrushPath, clearRecordedBrushPath } from "../src/node-graph"
import { getThumbnailVersion } from "../src/node-graph/brushAutoPreview"

const PTS = [
    { x: 0.2, y: 0.5, pressure: 0.8 },
    { x: 0.5, y: 0.5, pressure: 0.9 },
    { x: 0.8, y: 0.5, pressure: 0.7 },
]

describe("brush thumbnail cascade (#546)", () => {
    test("re-recording the same stroke does not invalidate thumbnails", () => {
        const id = "cascade-same"
        clearRecordedBrushPath(id)
        setRecordedBrushPath(id, PTS, 1.4, 0.05, 1, "s1")
        const after1 = getThumbnailVersion()

        // The hydrate loop re-records every brush on ANY brush's param change.
        for (let i = 0; i < 10; i++) setRecordedBrushPath(id, PTS, 1.4, 0.05, 1, "s1")

        if (getThumbnailVersion() !== after1) {
            throw new Error(
                `Re-recording an identical stroke bumped the thumbnail version ` +
                `${getThumbnailVersion() - after1} time(s). Every brush in the document is ` +
                `re-recorded whenever any one of them changes, so this is the full-document ` +
                `thumbnail cascade (H1.6): each bump frees that node's cached thumbnail ` +
                `textures and forces a re-render.`,
            )
        }
        clearRecordedBrushPath(id)
    })

    test("a genuinely different stroke still invalidates", () => {
        const id = "cascade-diff"
        clearRecordedBrushPath(id)
        setRecordedBrushPath(id, PTS, 1.4, 0.05, 1, "s1")
        const base = getThumbnailVersion()

        // New stroke id + new points: must invalidate, or an edited brush
        // would keep showing its old thumbnail.
        setRecordedBrushPath(id, [...PTS, { x: 0.9, y: 0.6, pressure: 0.5 }], 1.4, 0.05, 1, "s2")
        expect(getThumbnailVersion()).toBeGreaterThan(base)
        clearRecordedBrushPath(id)
    })

    test("a changed scalar (size / opacity / aspect) still invalidates", () => {
        const id = "cascade-scalar"
        clearRecordedBrushPath(id)
        setRecordedBrushPath(id, PTS, 1.4, 0.05, 1, "s1")
        const base = getThumbnailVersion()
        // Same points and id, different sizeRatio: the thumbnail differs.
        setRecordedBrushPath(id, PTS, 1.4, 0.09, 1, "s1")
        expect(getThumbnailVersion()).toBeGreaterThan(base)
        clearRecordedBrushPath(id)
    })
})
