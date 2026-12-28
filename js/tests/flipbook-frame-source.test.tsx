// The execution tier reads live Flipbook frames through image-array's frame
// source, which canvas/ installs at module load (#926 A3). Without it the
// Flipbook output and the materializer quietly fall back to persisted frame
// assets, so a dropped install would pass every other test. This loads the
// app's boot path (AppRoot's import graph) and asserts that the installed
// source sees real live sessions.

import { describe, test, expect, beforeEach } from "./framework"
import { AppRoot } from "../src/app"
import { getFlipbookFrameSource } from "../src/image-array"
import { ensureFlipbookSessions, ensureFlipbookFrame, getFlipbookSessions, bumpFlipbookRevision, releaseAllFlipbookSessions } from "../src/canvas"

describe("flipbook frame source (#926 A3)", () => {
    beforeEach(() => releaseAllFlipbookSessions())

    test("the app's boot path installs a source that reads live sessions", () => {
        expect(typeof AppRoot).toBe("function")
        const source = getFlipbookFrameSource()
        expect(source !== null).toBe(true)

        expect(source!.contentRevision("ffs-node")).toBe(undefined)
        expect(source!.frameTextureId("ffs-node", "frame-a")).toBe(undefined)

        ensureFlipbookSessions("ffs-node", 16, 16)
        const frame = ensureFlipbookFrame("ffs-node", "frame-a")!
        bumpFlipbookRevision("ffs-node")
        const revision = getFlipbookSessions("ffs-node")!.contentRevision
        expect(revision > 0).toBe(true)
        expect(source!.contentRevision("ffs-node")).toBe(revision)

        const textureId = frame.session.layerTextureId(frame.layerId)
        expect(textureId.length > 0).toBe(true)
        expect(source!.frameTextureId("ffs-node", "frame-a")).toBe(textureId)
        expect(source!.frameTextureId("ffs-node", "frame-missing")).toBe(undefined)
        releaseAllFlipbookSessions()
    })
})
