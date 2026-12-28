// board-control store (#618): demand counting, the provider resolution
// window, and the cases where a consumer must NOT wait.

import { describe, test, expect } from "./framework"
import { createBoardControlStore } from "../src/board-control"

describe("board-control store (#618)", () => {
    test("acquire/release count demand; double release is a no-op", () => {
        const s = createBoardControlStore()
        const r1 = s.acquire()
        const r2 = s.acquire()
        expect(s.getState().demand).toBe(2)
        r1()
        r1()
        expect(s.getState().demand).toBe(1)
        r2()
        expect(s.getState().demand).toBe(0)
    })

    test("no provider: resolved immediately, whenResolved never blocks", async () => {
        const s = createBoardControlStore()
        s.acquire()
        expect(s.getState().resolved).toBe(true)
        let done = false
        await s.whenResolved().then(() => { done = true })
        expect(done).toBe(true)
    })

    test("provider mounted + server down: the 0->1 edge opens a window closed by publishEndpoint", async () => {
        const s = createBoardControlStore()
        s.setProviderMounted(true)
        let notified = 0
        s.subscribe(() => { notified++ })
        s.acquire()
        expect(s.getState().resolved).toBe(false)
        let done = false
        const p = s.whenResolved().then(() => { done = true })
        await new Promise<void>((r) => setTimeout(() => r(), 20))
        expect(done).toBe(false)  // still holding
        s.publishEndpoint(7896)
        await p
        expect(done).toBe(true)
        expect(s.getState().port).toBe(7896)
        expect(notified > 0).toBe(true)
    })

    test("server already up: a new acquire does not reopen the window", async () => {
        const s = createBoardControlStore()
        s.setProviderMounted(true)
        s.acquire()
        s.publishEndpoint(7896)
        const release = s.acquire()
        expect(s.getState().resolved).toBe(true)
        release()
        // Demand back to 1 (the first holder); a fresh edge only happens
        // after the server is reported down.
        s.publishEndpoint(0)
        s.acquire()
        expect(s.getState().demand).toBe(2)
        expect(s.getState().resolved).toBe(true)  // 1 -> 2 is not an edge
    })

    test("provider unmount unblocks waiters", async () => {
        const s = createBoardControlStore()
        s.setProviderMounted(true)
        s.acquire()
        let done = false
        const p = s.whenResolved().then(() => { done = true })
        s.setProviderMounted(false)
        await p
        expect(done).toBe(true)
    })

    test("failed outcome (port 0) still resolves", async () => {
        const s = createBoardControlStore()
        s.setProviderMounted(true)
        s.acquire()
        const p = s.whenResolved()
        s.publishEndpoint(0)
        await p
        expect(s.getState().port).toBe(0)
        expect(s.getState().resolved).toBe(true)
    })
})
