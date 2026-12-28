// Session teardown never waits on a decode thread (#681).
//
// Windows found it: under full CPU load the preview decode thread (lowered to
// BELOW_NORMAL for #418) is starved, and `destroySession` joined it ON THE
// MAIN THREAD - measured at 99.4 s of frozen UI for one Monitor closing. The
// same join sat in `setDescriptor`'s rebuild, which runs on every timeline
// edit that reaches a Monitor.
//
// A starved thread cannot be conjured in-suite without owning the machine, so
// these tests stall the decode thread the way production can: a live filter
// whose provider never answers, under a raised preview budget. The compositor
// then sits in its live-request wait for STALL_MS, which is exactly "a decode
// thread that cannot make progress" as far as teardown is concerned. The
// liveness gate is the provider having been ASKED: the request is posted from
// inside that wait, so once it has arrived the thread is provably blocked.

import { skip, describe, test, expect, settle, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { isWindowsPlatform } from "../src/utils"

const EW = 64
const EH = 48
const EFPS = 8
/** Long enough that a join is unmistakable, short enough that the retired
 *  thread unwinds well inside the rest of the suite. */
const STALL_MS = 4000
/** A teardown that does not wait returns in about a millisecond. Anything
 *  near STALL_MS is the join. The margin is for a loaded box. */
const RETURNS_AT_ONCE_MS = 500

const writeSolidRed = (path: string) => writeTestVideo(path, solidFrame(EW, EH, [200, 0, 0]), { width: EW, height: EH, fps: EFPS, frames: 2 * EFPS })

const R_OFF = isWindowsPlatform() ? 0 : 2

function desc(srcPath: string, liveFilter?: string): string {
    return JSON.stringify({
        schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
        tracks: [{ clips: [{
            sourceRef: { path: srcPath, guid: "gTeardown" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
            ...(liveFilter ? { liveFilter } : {}),
        }] }],
    })
}

/** True once the session's preview holds the plain red source. */
function showsRed(sid: string): boolean {
    const st = magerie.video.getStatus(sid)
    if (!st?.textureId) return false
    const rb = magerie.gpu?.readbackTexture(st.textureId)
    return !!rb && rb.width === EW && rb.data[(18 * rb.width + 20) * 4 + R_OFF] > 140
}

/** Milliseconds `fn` held the calling (main) thread. */
function timed(fn: () => void): number {
    const t0 = Date.now()
    fn()
    return Date.now() - t0
}

describe("Session teardown never waits on a decode thread (#681)", () => {
    let srcPath = ""
    let asked = 0

    /** A session whose decode thread is provably inside a live wait that will
     *  not end for STALL_MS. */
    async function stalledSession(): Promise<string> {
        const before = asked
        const sid = magerie.video.createSession(desc(srcPath, "never"))
        expect(sid.length > 0).toBe(true)
        magerie.video.seek(sid, 0.5)
        await settle("asked > before", () => asked > before, { budgetMs: 8000 })
        return sid
    }

    async function setUp(): Promise<boolean> {
        if (!magerie.video.isAvailable() || !magerie.gpu) return false
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-teardown-681")
        magerie.fs.mkdir(dir, true)
        srcPath = await writeSolidRed(magerie.fs.join(dir, `red-${Date.now()}.mp4`))
        expect(srcPath.length > 0).toBe(true)
        // "never" is never answered, so its compositor waits out the budget.
        magerie.video.setLiveFrameProvider(() => { asked++ })
        magerie.video.setLivePreviewBudgetMs(STALL_MS)
        return true
    }

    function tearDown(): void {
        magerie.video.setLivePreviewBudgetMs(null)
        // Leave a provider that answers, so no later session inherits a black hole.
        magerie.video.setLiveFrameProvider((requestId) => magerie.video.completeLiveFrame(requestId, ""))
        try { magerie.fs.delete(srcPath) } catch { /* temp sweep */ }
    }

    test("destroySession returns at once while the decode thread is stalled, and the next session still plays", async () => {
        if (!(await setUp())) return skip(missing("video", "gpu"))
        try {
            const sid = await stalledSession()
            const held = timed(() => magerie.video.destroySession(sid))
            expect(held).toBeLessThan(RETURNS_AT_ONCE_MS)   // ms the main thread was held
            expect(magerie.video.getStatus(sid)).toBe(null)

            // The retired thread is still waiting out its stall. A fresh session
            // must not be queued behind it.
            const next = magerie.video.createSession(desc(srcPath))
            expect(next.length > 0).toBe(true)
            try {
                magerie.video.seek(next, 0.5)
                await settle("showsRed(next)", () => showsRed(next), { budgetMs: 8000 })
            } finally {
                magerie.video.destroySession(next)
            }
        } finally {
            tearDown()
        }
    })

    test("setDescriptor (the Monitor's rebuild) returns at once while the old decode thread is stalled, and the rebuilt session composites", async () => {
        if (!(await setUp())) return skip(missing("video", "gpu"))
        try {
            const sid = await stalledSession()
            try {
                let ok = false
                const held = timed(() => { ok = magerie.video.setDescriptor(sid, desc(srcPath)) })
                expect(ok).toBe(true)
                expect(held).toBeLessThan(RETURNS_AT_ONCE_MS)   // ms the main thread was held
                // Same id, new decode thread: the plain source arrives.
                magerie.video.seek(sid, 0.5)
                await settle("showsRed(sid)", () => showsRed(sid), { budgetMs: 8000 })
            } finally {
                magerie.video.destroySession(sid)
            }
        } finally {
            tearDown()
        }
    })

    test("composeCount never goes backwards across a rebuild (pixel waits compare against it)", async () => {
        if (!(await setUp())) return skip(missing("video", "gpu"))
        try {
            const sid = magerie.video.createSession(desc(srcPath))
            expect(sid.length > 0).toBe(true)
            try {
                magerie.video.seek(sid, 0.5)
                await settle("showsRed(sid)", () => showsRed(sid), { budgetMs: 8000 })
                const before = magerie.video.getStatus(sid)?.composeCount ?? 0
                expect(before > 0).toBe(true)
                expect(magerie.video.setDescriptor(sid, desc(srcPath))).toBe(true)
                const after = magerie.video.getStatus(sid)?.composeCount ?? 0
                expect(after >= before).toBe(true)
            } finally {
                magerie.video.destroySession(sid)
            }
        } finally {
            tearDown()
        }
    })
})
