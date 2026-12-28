// PlaybackStore Tests
//
// The PlaybackStore has two update paths: native bindings (zero React cost)
// during playback, and React listeners when paused. These tests verify the
// dual-path behavior, listener firing on pause transition, and snapshot updates.

import { describe, test, expect, beforeEach } from "./framework"
import { createEmptyPlaybackSnapshot, PlaybackStore } from "../src/pipeline"
import type { PlaybackSnapshot } from "../src/pipeline/types"

// Helpers

function makeSnapshot(overrides?: Partial<PlaybackSnapshot>): PlaybackSnapshot {
    return {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map(),
        ...overrides,
    }
}

// Dual Path Behavior

describe("PlaybackStore: dual update paths", () => {
    let store: PlaybackStore

    beforeEach(() => {
        store = new PlaybackStore()
    })

    test("update() calls native bindings when playing", () => {
        store.setPlaying(true)

        let nativeCalled = false
        store.registerNativeBinding("test", () => { nativeCalled = true })

        let listenerCalled = false
        store.subscribe(() => { listenerCalled = true })

        store.update(makeSnapshot({ currentTime: 1.0 }))

        expect(nativeCalled).toBe(true)
        expect(listenerCalled).toBe(false)
    })

    test("update() calls listeners when not playing", () => {
        // Not playing (default)
        let nativeCalled = false
        store.registerNativeBinding("test", () => { nativeCalled = true })

        let listenerCalled = false
        store.subscribe(() => { listenerCalled = true })

        store.update(makeSnapshot({ currentTime: 1.0 }))

        expect(nativeCalled).toBe(false)
        expect(listenerCalled).toBe(true)
    })

    test("native bindings receive the full snapshot", () => {
        store.setPlaying(true)

        let receivedSnapshot: PlaybackSnapshot | null = null
        store.registerNativeBinding("test", (snap) => { receivedSnapshot = snap })

        const textures = new Map([["node1", "tex-abc"]])
        store.update(makeSnapshot({ currentTime: 3.5, nodeOutputTextures: textures }))

        expect(receivedSnapshot).toBeDefined()
        expect(receivedSnapshot!.currentTime).toBe(3.5)
        expect(receivedSnapshot!.nodeOutputTextures.get("node1")).toBe("tex-abc")
    })
})

// Pause Transition

describe("PlaybackStore: pause transition syncs React state", () => {
    test("setPlaying(false) fires listeners to sync final state", () => {
        const store = new PlaybackStore()
        store.setPlaying(true)

        // Update during playback (only native path)
        store.update(makeSnapshot({ currentTime: 10.0 }))

        let listenerFired = false
        store.subscribe(() => { listenerFired = true })

        // Transition to paused — should fire listeners
        store.setPlaying(false)
        expect(listenerFired).toBe(true)
    })

    test("setPlaying(false) when already paused does not fire listeners", () => {
        const store = new PlaybackStore()
        // Already paused (default)

        let callCount = 0
        store.subscribe(() => { callCount++ })

        store.setPlaying(false) // No transition (was already false)
        expect(callCount).toBe(0)
    })

    test("listeners can read final snapshot after pause", () => {
        const store = new PlaybackStore()
        store.setPlaying(true)

        const driven = new Map([["node1", { value: 42 }]])
        store.update(makeSnapshot({ currentTime: 5.0, drivenParamValues: driven }))

        let snapshotOnPause: PlaybackSnapshot | null = null
        store.subscribe(() => {
            snapshotOnPause = store.getSnapshot()
        })

        store.setPlaying(false)

        expect(snapshotOnPause).toBeDefined()
        expect(snapshotOnPause!.currentTime).toBe(5.0)
        expect(snapshotOnPause!.drivenParamValues.get("node1")?.value).toBe(42)
    })
})

// Subscribe / Unsubscribe

describe("PlaybackStore: subscription management", () => {
    test("unsubscribe removes listener", () => {
        const store = new PlaybackStore()
        let callCount = 0
        const unsub = store.subscribe(() => { callCount++ })

        store.update(makeSnapshot())
        expect(callCount).toBe(1)

        unsub()
        store.update(makeSnapshot({ currentTime: 1 }))
        expect(callCount).toBe(1) // Not called again
    })

    test("unregister removes native binding", () => {
        const store = new PlaybackStore()
        store.setPlaying(true)

        let callCount = 0
        const unreg = store.registerNativeBinding("test", () => { callCount++ })

        store.update(makeSnapshot())
        expect(callCount).toBe(1)

        unreg()
        store.update(makeSnapshot({ currentTime: 1 }))
        expect(callCount).toBe(1)
    })

    test("multiple listeners all fire", () => {
        const store = new PlaybackStore()
        const calls: string[] = []

        store.subscribe(() => { calls.push("a") })
        store.subscribe(() => { calls.push("b") })
        store.subscribe(() => { calls.push("c") })

        store.update(makeSnapshot())

        expect(calls).toEqual(["a", "b", "c"])
    })

    test("multiple native bindings all fire during playback", () => {
        const store = new PlaybackStore()
        store.setPlaying(true)

        const calls: string[] = []
        store.registerNativeBinding("x", () => { calls.push("x") })
        store.registerNativeBinding("y", () => { calls.push("y") })

        store.update(makeSnapshot())

        expect(calls).toEqual(["x", "y"])
    })
})

// Batch Function

describe("PlaybackStore: batch function", () => {
    test("setBatchFn wraps listener notification", () => {
        const store = new PlaybackStore()

        let batchCalled = false
        store.setBatchFn((work) => {
            batchCalled = true
            work() // Execute the batched work
        })

        let listenerCalled = false
        store.subscribe(() => { listenerCalled = true })

        store.update(makeSnapshot())

        expect(batchCalled).toBe(true)
        expect(listenerCalled).toBe(true)
    })
})

// Snapshot State

describe("PlaybackStore: snapshot state", () => {
    test("getSnapshot returns latest update", () => {
        const store = new PlaybackStore()

        store.update(makeSnapshot({ currentTime: 1.0 }))
        expect(store.getSnapshot().currentTime).toBe(1.0)

        store.update(makeSnapshot({ currentTime: 2.0 }))
        expect(store.getSnapshot().currentTime).toBe(2.0)
    })

    test("isPlaying reflects current state", () => {
        const store = new PlaybackStore()

        expect(store.isPlaying).toBe(false)
        store.setPlaying(true)
        expect(store.isPlaying).toBe(true)
        store.setPlaying(false)
        expect(store.isPlaying).toBe(false)
    })
})
