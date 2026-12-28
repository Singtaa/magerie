// The node registry is process-global test state, and the runner restores it
// before every top-level suite (the runner's suite globals, framework/suite-globals.ts).
//
// A suite that takes a type out and never puts it back leaves every later
// suite without it. Tree f (2026-10-11): a suite took the Shader node out and
// could not put it back, and sl-uniform-controls found no Shader node: 0/7 on
// both machines, but only in the shard plan that put the suites in one shard,
// in that order.

import { describe, test, expect, skip, notInRun } from "./framework"
import { nodeRegistry } from "../src/nodes"

/** A type every build registers. */
const VICTIM = "number"
/** A type no module registers. */
const STRAY = "test:registry-stray"

/** Set by the suite that leaks, when it ran in this process (a sharded run
 *  may put the two suites in different shards). */
let leftBehind = false

describe("node registry: a suite that leaks", () => {
    test("takes a type out, adds a stray one, and puts nothing back", () => {
        const victim = nodeRegistry.get(VICTIM)
        if (!victim) throw new Error(`this build registers no "${VICTIM}"`)
        nodeRegistry.unregister(VICTIM)
        nodeRegistry.register({ ...victim, type: STRAY } as unknown as typeof victim)
        // Liveness: the leak is real when the suite ends.
        expect(nodeRegistry.has(VICTIM)).toBe(false)
        expect(nodeRegistry.has(STRAY)).toBe(true)
        leftBehind = true
    })
})

describe("node registry: the next suite starts as the modules registered it", () => {
    test("the type is back and the stray is gone", () => {
        if (!leftBehind) return skip(notInRun("the suite that leaks"))
        expect(nodeRegistry.has(VICTIM)).toBe(true)
        expect(nodeRegistry.has(STRAY)).toBe(false)
    })
})
// A type taken out and put back (the same definition object) lands at the end
// of the map. The restore has to bring back the order too: it is the Omni
// menu's, and the runner's suite-globals check compares it (#922 M14; a full
// run failed every suite after node-state-persistence on this).
describe("node registry: a restore puts the order back", () => {
    test("a type taken out and put back returns to its place", () => {
        const startup = nodeRegistry.__snapshotForTests()
        const types = [...startup.keys()]
        const moved = types[0]
        const definition = nodeRegistry.get(moved)!
        nodeRegistry.unregister(moved)
        nodeRegistry.register(definition)
        // Liveness: the type now sits last, the same definition back in.
        expect(nodeRegistry.get(moved)).toBe(definition)
        expect(nodeRegistry.getTypes().indexOf(moved)).toBe(types.length - 1)
        nodeRegistry.__restoreForTests(startup)
        expect(nodeRegistry.getTypes()).toEqual(types)
    })
})
