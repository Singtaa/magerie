// Proxy jobs take turns on Windows (#1536, src/core/video/ProxyQueue.h): two
// run, the rest wait. A board starts a rebuild for each proxy it cannot find
// as it opens, and a new recipe makes every one of them such: twenty
// transcodes at once. A cancel must reach a job that still waits, and an app
// that closes with jobs waiting must close clean.
//
// tiny.mp4 at a height of its own per job: each has its own key, so each is a
// transcode of its own.

import { describeIf, test, expect, settle, repoPath, beforeEach, afterEach } from "./framework"

const SOURCE = repoPath("js/tests/fixtures/video/tiny.mp4")
const takesTurns = !!magerie.video?.capabilities?.().proxy && magerie.video._proxyJobsForTests() !== null

describeIf(takesTurns, "proxy jobs take turns, two at a time (#1536)", () => {
    let dir = ""
    const freshCache = () => {
        dir = magerie.fs.join(magerie.fs.tempDir, `magerie-proxy-queue-${Date.now()}`)
        magerie.fs.mkdir(dir, true)
        magerie.video.setProxyCacheDir(dir)
    }
    const state = () => magerie.video._proxyJobsForTests()!
    const idle = () => settle("no proxy job left from before", () => state().working === 0 && state().waiting === 0, { budgetMs: 15000 })
    const answers: (string | undefined)[] = []
    /** Starts `count` jobs in one go; each answer lands in its place. */
    const start = (count: number): number[] => {
        answers.length = 0
        return Array.from({ length: count }, (_, i) => {
            answers.push(undefined)
            return magerie.video.createProxy(SOURCE, 200 + 10 * i, () => {}, p => { answers[i] = p })
        })
    }
    beforeEach(async () => { await idle(); freshCache(); magerie.video._proxyJobsForTests(true) })
    afterEach(() => { magerie.video.setProxyCacheDir("") })

    test("eight jobs: never more than two run, all are made, but the one cancelled while it waited", { timeout: 60000 }, async () => {
        const jobs = start(8)
        expect(jobs.every(id => id > 0), "every job has an id").toBe(true)
        expect(state().waiting, "two started").toBe(6)
        const cancelled = 5
        magerie.video.cancelProxy(jobs[cancelled])
        expect(state().waiting, "out of the line at once").toBe(5)
        expect(answers[cancelled], "not answered inside the call").toBe(undefined)
        await settle("the cancelled job's answer", () => answers[cancelled] !== undefined, { budgetMs: 5000 })
        await settle("every answer", () => answers.every(a => a !== undefined), { budgetMs: 50000 })
        expect(answers.map(a => a !== "")).toEqual(jobs.map((_, i) => i !== cancelled))
        expect(new Set(answers).size, "a file each").toBe(8)
        expect(state().peak, "two at once, no more").toBe(2)
        expect(state().waiting).toBe(0)
        // The line goes on after it ran dry.
        start(1)
        await settle("a later job", () => !!answers[0], { budgetMs: 15000 })
    })

    test("the engine goes with jobs waiting: it goes clean, and the next one makes proxies", { timeout: 60000 }, async () => {
        const before = magerie.video._teardownStatsForTests()!
        start(6)
        expect(state().waiting, "liveness: four wait").toBe(4)
        expect(magerie.video._recreateEngineForTests()).toBe(true)
        const after = magerie.video._teardownStatsForTests()!
        expect(after.teardowns).toBe(before.teardowns + 1)
        expect(after.shutdownsWhileBusy).toBe(before.shutdownsWhileBusy)
        expect(after.shutdownsSkipped).toBe(before.shutdownsSkipped)
        expect(state().waiting, "the line went with its engine").toBe(0)
        await idle()
        expect(state().peak <= 2, "no third one started on the way out").toBe(true)
        // The two that ran were told to stop: nobody answers for the old engine.
        expect(answers.every(a => a === undefined)).toBe(true)
        freshCache()
        start(1)
        await settle("the next engine's proxy", () => !!answers[0], { budgetMs: 15000 })
    })
}, { platformGated: magerie.platform !== "windows" })
