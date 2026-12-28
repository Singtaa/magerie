// The paint-session directory (#820 item 6, P1): one owner per document for
// every Image and Brush node's paint session, whatever holds it.
//
// These pin the directory's own contract on real (tiny) native sessions:
// the release path and its identity rule (#820 item 1), the delete depth and
// the eviction policy, taking a session back from any state (#823's undo
// steps rely on it), the identity-checked unmount across a document switch,
// and flipbook entries under their own lookup (P3): never an Image entry,
// the same delete depth and byte budget (a flipbook weighed by its frames),
// evicted off the main thread with every frame kept (#843), handed over by an
// unmount, gone with their document. The board flows (delete, undo, remount, document switch, the
// #804 persister) are pinned end to end by paint-zombie-eviction,
// document-switch-releases-canvases and flipbook-zombie-eviction.

import { describe, test, expect, beforeEach, wallSleep } from "./framework"
import {
    createNativeStrokeSession, registerPaintSession, getPaintSession, clearPendingTimelapses,
    getPaintEntry, acquirePaintEntry, parkPaintEntry, retirePaintEntries, markPaintEntryReturned,
    releasePaintEntry, releaseUnmountedPaintEntries, setPaintEvictionPolicy,
    getFlipbookEntry, ensureFlipbookSessions, ensureFlipbookFrame, activateFlipbookFrame,
    getFlipbookSessions, peekPendingFlipbookFrameBytes, releaseAllFlipbookSessions,
} from "../src/canvas"
import type { PaintSessionEntry } from "../src/canvas"

/** An evicting flipbook's frames encode off the main thread (#843): wait
 *  for them to land and the store to go. */
async function evicted(nodeId: string): Promise<void> {
    for (let i = 0; i < 500 && getFlipbookEntry(nodeId)?.state === "evicting"; i++) await wallSleep(10)
}

/** One dab on the frame, so its layer has pixels to encode. */
function paintFrame(nodeId: string, frameId: string, x: number): void {
    const f = ensureFlipbookFrame(nodeId, frameId)!
    f.session.begin(f.layerId, { size: 4, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 } })
    f.session.dab(x, 8, 2, 1, 0)
    f.session.commit()
}

const liveCanvases = () => magerie.canvas!.list().length

/** A live flipbook with one frame shown, as a board's hydration leaves it;
 *  returns the board's alias of that frame. */
function flipbook(nodeId: string): PaintSessionEntry {
    ensureFlipbookSessions(nodeId, 16, 16)
    const frame = activateFlipbookFrame(nodeId, "f1")!
    return { session: frame.session, layerMap: new Map([["", frame.layerId]]) }
}

/** Mint a live entry for `nodeId`, as a board's first paint does. */
function mint(nodeId: string): PaintSessionEntry {
    const got = acquirePaintEntry(nodeId, () => ({ session: createNativeStrokeSession(16, 16)!, layerMap: new Map() }))
    expect(got?.from).toBe("new")
    registerPaintSession(nodeId, got!.entry.session)
    return got!.entry
}

describe("paint-session directory (#820 item 6)", () => {
    beforeEach(() => {
        setPaintEvictionPolicy(null)
        releaseUnmountedPaintEntries()
    })

    test("releasing a node's older session leaves the session registered since in place", () => {
        const older = mint("dir-a")
        const newer = createNativeStrokeSession(16, 16)!
        try {
            registerPaintSession("dir-a", newer)
            const before = liveCanvases()
            releasePaintEntry("dir-a", older)
            expect(liveCanvases()).toBe(before - 1)
            expect(getPaintEntry("dir-a")).toBe(undefined)
            expect(getPaintSession("dir-a")).toBe(newer)
        } finally {
            newer.release()
        }
    })

    test("a delete parks; past the depth the oldest goes to the policy, which can lose it to an undo", () => {
        const evicted: string[] = []
        setPaintEvictionPolicy({ evict: (id) => evicted.push(id) })
        const ids = ["dir-z0", "dir-z1", "dir-z2"]
        for (const id of ids) mint(id)
        for (const id of ids) parkPaintEntry(id, 2)
        expect(evicted).toEqual(["dir-z0"])
        expect(getPaintEntry("dir-z0")?.state).toBe("evicting")
        expect(getPaintEntry("dir-z1")?.state).toBe("zombie")
        // The undo came first: the policy marks it returned, a board takes it.
        markPaintEntryReturned("dir-z0")
        expect(getPaintEntry("dir-z0")?.state).toBe("returned")
        const back = acquirePaintEntry("dir-z0")
        expect(back?.from).toBe("returned")
        expect(getPaintEntry("dir-z0")?.state).toBe("live")
        // Taken straight from evicting (no returned step) as well.
        parkPaintEntry("dir-z0", 2)
        expect(getPaintEntry("dir-z1")?.state).toBe("evicting")
        expect(acquirePaintEntry("dir-z1")?.from).toBe("evicting")
        for (const id of ids) releasePaintEntry(id)
    })

    test("without a policy the oldest past the depth is released", () => {
        const first = mint("dir-n0")
        mint("dir-n1")
        parkPaintEntry("dir-n0", 1)
        parkPaintEntry("dir-n1", 1)
        expect(getPaintEntry("dir-n0")).toBe(undefined)
        expect(magerie.canvas!.list()).not.toContain(first.session.canvasId)
        expect(getPaintEntry("dir-n1")?.state).toBe("zombie")
        releasePaintEntry("dir-n1")
    })

    test("an unmount hands the board's entries over; the next board takes them back as they were", () => {
        const entry = mint("dir-h")
        retirePaintEntries(new Map([["dir-h", entry]]), false)
        expect(getPaintEntry("dir-h")?.state).toBe("handed")
        const back = acquirePaintEntry("dir-h")
        expect(back?.from).toBe("handed")
        expect(back?.entry).toBe(entry)
        releasePaintEntry("dir-h")
    })

    test("a document switch: the old board's late unmount releases its own, never the next document's same-id node", () => {
        const old = mint("dir-s")
        const handedOld = mint("dir-s-handed")
        retirePaintEntries(new Map([["dir-s-handed", handedOld]]), false)
        clearPendingTimelapses()   // the switch: the timelapse epoch moves on
        // The next document's board paints its same-id node first.
        const next = mint("dir-s")
        expect(next).not.toBe(old)
        // What no board painted with went with the old document.
        expect(magerie.canvas!.list()).not.toContain(handedOld.session.canvasId)
        // Then the old board unmounts, with its document gone.
        retirePaintEntries(new Map([["dir-s", old]]), true)
        expect(magerie.canvas!.list()).not.toContain(old.session.canvasId)
        expect(getPaintEntry("dir-s")?.state).toBe("live")
        expect(getPaintEntry("dir-s")?.session).toBe(next.session)
        releasePaintEntry("dir-s")
    })

    test("an alias the board holds (a flipbook's active frame) is never released or retired by the directory", () => {
        const alias = { session: createNativeStrokeSession(16, 16)!, layerMap: new Map<string, string>() }
        try {
            retirePaintEntries(new Map([["dir-fb", alias]]), true)
            releasePaintEntry("dir-fb", alias)
            expect(magerie.canvas!.list()).toContain(alias.session.canvasId)
            expect(getPaintEntry("dir-fb")).toBe(undefined)
            expect(acquirePaintEntry("dir-fb")).toBe(undefined)
        } finally {
            alias.session.release()
        }
    })

    test("a flipbook is an entry under its own lookup, never the Image API's", () => {
        try {
            flipbook("dir-fbk")
            expect(getFlipbookEntry("dir-fbk")?.state).toBe("live")
            expect(getPaintEntry("dir-fbk")).toBe(undefined)
            // No Image entry is minted over it either.
            let minted = false
            expect(acquirePaintEntry("dir-fbk", () => { minted = true; return undefined })).toBe(undefined)
            expect(minted).toBe(false)
            // And an Image node is never a flipbook entry.
            mint("dir-img")
            expect(getFlipbookEntry("dir-img")).toBe(undefined)
            expect(ensureFlipbookSessions("dir-img", 16, 16)).toBe(undefined)
            releasePaintEntry("dir-img")
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("flipbook and Image zombies share the delete depth; an evicted flipbook leaves its frames as bytes", async () => {
        try {
            const alias = flipbook("dir-fz")
            mint("dir-iz0")
            mint("dir-iz1")
            parkPaintEntry("dir-fz", 2)
            expect(getFlipbookEntry("dir-fz")?.state).toBe("zombie")
            // Parked, it is off the board: no frame store to paint or save.
            expect(getFlipbookSessions("dir-fz")).toBe(undefined)
            parkPaintEntry("dir-iz0", 2)
            expect(getFlipbookEntry("dir-fz")?.state).toBe("zombie")
            // The third zombie: the flipbook, the oldest, goes, its frames
            // encoding off the main thread first.
            parkPaintEntry("dir-iz1", 2)
            expect(getFlipbookEntry("dir-fz")?.state).toBe("evicting")
            await evicted("dir-fz")
            expect(getFlipbookEntry("dir-fz")).toBe(undefined)
            expect(magerie.canvas!.list()).not.toContain(alias.session.canvasId)
            expect(peekPendingFlipbookFrameBytes("dir-fz", "f1") !== undefined).toBe(true)
            expect([getPaintEntry("dir-iz0")?.state, getPaintEntry("dir-iz1")?.state]).toEqual(["zombie", "zombie"])
            // An undo of its delete makes a new store; hydration takes the bytes.
            expect(ensureFlipbookSessions("dir-fz", 16, 16)?.frames.size).toBe(0)
            releasePaintEntry("dir-iz0")
            releasePaintEntry("dir-iz1")
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("a flipbook revived from a zombie is the same store, every frame intact", () => {
        try {
            flipbook("dir-fr")
            const store = getFlipbookSessions("dir-fr")!
            ensureFlipbookFrame("dir-fr", "f2")
            parkPaintEntry("dir-fr", 20)
            expect(ensureFlipbookSessions("dir-fr", 16, 16)).toBe(store)
            expect(getFlipbookEntry("dir-fr")?.state).toBe("live")
            expect([...store.frames.keys()]).toEqual(["f1", "f2"])
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("an unmount hands a flipbook over by its active frame's alias; a stale alias hands nothing", () => {
        try {
            const alias = flipbook("dir-fh")
            const store = getFlipbookSessions("dir-fh")!
            const stranger = { session: createNativeStrokeSession(16, 16)!, layerMap: new Map<string, string>() }
            try {
                retirePaintEntries(new Map([["dir-fh", stranger]]), false)
                expect(getFlipbookEntry("dir-fh")?.state).toBe("live")
            } finally {
                stranger.session.release()
            }
            retirePaintEntries(new Map([["dir-fh", alias]]), false)
            expect(getFlipbookEntry("dir-fh")?.state).toBe("handed")
            // Still on the board for a save while no board shows it.
            expect(getFlipbookSessions("dir-fh")).toBe(store)
            expect(ensureFlipbookSessions("dir-fh", 16, 16)).toBe(store)
            expect(getFlipbookEntry("dir-fh")?.state).toBe("live")
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("a document switch takes every flipbook store with it, live ones too", () => {
        try {
            const alias = flipbook("dir-fd")
            clearPendingTimelapses()
            expect(getFlipbookEntry("dir-fd")).toBe(undefined)
            expect(magerie.canvas!.list()).not.toContain(alias.session.canvasId)
            // The old board's late unmount: nothing of the next document's.
            const next = flipbook("dir-fd")
            retirePaintEntries(new Map([["dir-fd", alias]]), true)
            expect(getFlipbookEntry("dir-fd")?.state).toBe("live")
            expect(magerie.canvas!.list()).toContain(next.session.canvasId)
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    // RGBA8 at 16 x 16: a minted Image entry (its composite; no layer mapped
    // yet), and a flipbook frame (its layer and its composite).
    const IMAGE_16 = 16 * 16 * 4
    const FRAME_16 = IMAGE_16 * 2

    test("past the byte budget the oldest zombies go, never the newest", () => {
        const first = mint("dir-b0")
        mint("dir-b1")
        mint("dir-b2")
        parkPaintEntry("dir-b0", 20, IMAGE_16 * 2)
        parkPaintEntry("dir-b1", 20, IMAGE_16 * 2)
        expect(getPaintEntry("dir-b0")?.state).toBe("zombie")
        // The third is over budget, well within the depth.
        parkPaintEntry("dir-b2", 20, IMAGE_16 * 2)
        expect(getPaintEntry("dir-b0")).toBe(undefined)
        expect(magerie.canvas!.list()).not.toContain(first.session.canvasId)
        expect([getPaintEntry("dir-b1")?.state, getPaintEntry("dir-b2")?.state]).toEqual(["zombie", "zombie"])
        // A newest over the budget by itself stays, and takes every older one.
        mint("dir-b3")
        parkPaintEntry("dir-b3", 20, 1)
        expect([getPaintEntry("dir-b1"), getPaintEntry("dir-b2")]).toEqual([undefined, undefined])
        expect(getPaintEntry("dir-b3")?.state).toBe("zombie")
        releasePaintEntry("dir-b3")
    })

    test("a recording's last frame, kept to mask its next patch, weighs against the byte budget", () => {
        const rec = mint("dir-m0")
        mint("dir-m1")
        const layer = rec.session.addLayer()
        rec.session.startTimelapseRecording()
        rec.session.begin(layer, { size: 4, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 } })
        rec.session.dab(8, 8, 2, 1, 0)
        rec.session.commit()
        expect(rec.session.timelapseFrameCount()).toBe(2)   // the Base and the stroke, landed
        expect(rec.session.timelapseStorage().mirrorBytes).toBe(IMAGE_16)
        // Two plain composites fit; the recording's mirror tips the oldest over.
        parkPaintEntry("dir-m0", 20, IMAGE_16 * 2)
        parkPaintEntry("dir-m1", 20, IMAGE_16 * 2)
        expect(getPaintEntry("dir-m0")).toBe(undefined)
        expect(getPaintEntry("dir-m1")?.state).toBe("zombie")
        releasePaintEntry("dir-m1")
    })

    test("a flipbook weighs every frame against the byte budget", async () => {
        try {
            flipbook("dir-fw")
            ensureFlipbookFrame("dir-fw", "f2")
            ensureFlipbookFrame("dir-fw", "f3")
            mint("dir-iw")
            // Its three frames fit; one Image more tips it.
            const budget = FRAME_16 * 3 + IMAGE_16 / 2
            parkPaintEntry("dir-fw", 20, budget)
            expect(getFlipbookEntry("dir-fw")?.state).toBe("zombie")
            parkPaintEntry("dir-iw", 20, budget)
            expect(getFlipbookEntry("dir-fw")?.state).toBe("evicting")
            await evicted("dir-fw")
            expect(getFlipbookEntry("dir-fw")).toBe(undefined)
            expect(peekPendingFlipbookFrameBytes("dir-fw", "f3") !== undefined).toBe(true)
            expect(getPaintEntry("dir-iw")?.state).toBe("zombie")
            releasePaintEntry("dir-iw")
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("an evicted flipbook keeps every frame's bytes, past the frame-delete stash cap (#843)", async () => {
        try {
            flipbook("dir-f20")
            const frameIds = Array.from({ length: 20 }, (_, i) => `f${i + 1}`)
            frameIds.forEach((id, i) => paintFrame("dir-f20", id, 2 + (i % 12)))
            parkPaintEntry("dir-f20", 0)
            await evicted("dir-f20")
            expect(getFlipbookEntry("dir-f20")).toBe(undefined)
            const missing = frameIds.filter(id => peekPendingFlipbookFrameBytes("dir-f20", id) === undefined)
            expect(missing).toEqual([])
        } finally {
            releaseAllFlipbookSessions()
        }
    })

    test("an undo while an evicted flipbook encodes takes it back live; the landed bytes go (#843)", async () => {
        try {
            flipbook("dir-fu")
            paintFrame("dir-fu", "f1", 4)
            const store = getFlipbookSessions("dir-fu")!
            const canvasId = store.frames.get("f1")!.session.canvasId
            parkPaintEntry("dir-fu", 0)
            // The delete returned with the encode still running: the race.
            expect(getFlipbookEntry("dir-fu")?.state).toBe("evicting")
            expect(ensureFlipbookSessions("dir-fu", 16, 16)).toBe(store)
            expect(getFlipbookEntry("dir-fu")?.state).toBe("live")
            // Let the encode land: nothing is parked over the live frame, and
            // its canvas stays.
            for (let i = 0; i < 20; i++) await wallSleep(10)
            expect(peekPendingFlipbookFrameBytes("dir-fu", "f1")).toBe(undefined)
            expect(magerie.canvas!.list()).toContain(canvasId)
            expect(getFlipbookEntry("dir-fu")?.state).toBe("live")
        } finally {
            releaseAllFlipbookSessions()
        }
    })
})
