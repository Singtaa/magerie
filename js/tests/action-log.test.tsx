// ActionLog mechanics tests — the unified undo/redo log used by graph,
// paint, and V-drag. See js/src/actions/README.md for the model.

import { describe, test, expect } from "./framework"
import { ActionLog, runAsOneStep } from "../src/actions"
import type { Action, Scope } from "../src/actions"

let nextId = 1
function makeAction(opts: {
    scope: Scope
    label?: string
    oneShot?: boolean
    onApply?: () => void
    onRevert?: () => void
    onEvict?: () => void
    canMerge?: (other: Action) => boolean
    merge?: (other: Action) => Action
}): Action {
    return {
        id: `a-${nextId++}`,
        scope: opts.scope,
        kind: "graph-snapshot",
        label: opts.label ?? "test",
        timestamp: Date.now(),
        apply: opts.onApply ?? (() => {}),
        revert: opts.onRevert ?? (() => {}),
        oneShot: opts.oneShot,
        onEvict: opts.onEvict,
        canMerge: opts.canMerge,
        merge: opts.merge,
    }
}

describe("ActionLog — basic append/undo/redo", () => {
    test("starts empty", () => {
        const log = new ActionLog()
        const state = log.getState()
        expect(state.canUndo).toBe(false)
        expect(state.canRedo).toBe(false)
        expect(state.undoCount).toBe(0)
        expect(state.redoCount).toBe(0)
    })

    test("append advances cursor and exposes undo state", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph", label: "edit-1" }))
        const state = log.getState()
        expect(state.canUndo).toBe(true)
        expect(state.canRedo).toBe(false)
        expect(state.undoCount).toBe(1)
        expect(state.undoLabel).toBe("edit-1")
    })

    test("undo invokes revert and moves cursor back", () => {
        const log = new ActionLog()
        let reverted = 0
        log.append(makeAction({ scope: "graph", onRevert: () => { reverted++ } }))
        const result = log.undo()
        expect(result).not.toBe(null)
        expect(reverted).toBe(1)
        const state = log.getState()
        expect(state.canUndo).toBe(false)
        expect(state.canRedo).toBe(true)
        expect(state.undoCount).toBe(0)
        expect(state.redoCount).toBe(1)
    })

    test("redo invokes apply and moves cursor forward", () => {
        const log = new ActionLog()
        let applied = 0
        log.append(makeAction({ scope: "graph", onApply: () => { applied++ } }))
        log.undo()
        const result = log.redo()
        expect(result).not.toBe(null)
        expect(applied).toBe(1)
        expect(log.getState().canRedo).toBe(false)
    })

    test("undo on empty log returns null", () => {
        const log = new ActionLog()
        expect(log.undo()).toBe(null)
    })

    test("redo with empty redo land returns null", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph" }))
        expect(log.redo()).toBe(null)
    })
})

describe("ActionLog — an action that cannot follow (#766)", () => {
    test("a revert that returns false drops it and the older steps of its scope, cursor stays on the pixels", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        const order: string[] = []
        const mk = (label: string, revertOk: boolean, scope: Scope = "node:img") => ({
            ...makeAction({ scope, label, onRevert: () => { order.push(label) }, onEvict: () => { evicted.push(label) } }),
            revert: () => { if (!revertOk) return false; order.push(label); return true },
        })
        log.append(mk("p1", false))
        log.append(mk("g1", true, "graph"))
        log.append(mk("p2", false))
        log.append(mk("p3", true))
        // Liveness: p3 reverts normally.
        expect(log.undo()?.label).toBe("p3")
        expect(order.join(",")).toBe("p3")
        // p2 refuses: nothing reverted, p2 and the older p1 are dropped,
        // the other scope's g1 stays.
        expect(log.undo()).toBe(null)
        expect(order.join(",")).toBe("p3")
        expect(evicted.sort().join(",")).toBe("p1,p2")
        expect(log.getActionsByScope("node:img").map(a => a.label).join(",")).toBe("p3")
        expect(log.getActionsByScope("graph").map(a => a.label).join(",")).toBe("g1")
        // The next undo reaches g1, and p3 still redoes.
        expect(log.undo()?.label).toBe("g1")
        expect(log.redo()?.label).toBe("g1")
        expect(log.redo()?.label).toBe("p3")
    })

    test("an apply that returns false drops it and the newer steps of its scope", () => {
        const log = new ActionLog()
        const mk = (label: string, applyOk: boolean) => ({
            ...makeAction({ scope: "node:img", label }),
            apply: () => applyOk,
        })
        log.append(mk("p1", true))
        log.append(mk("p2", false))
        log.append(mk("p3", true))
        log.undo(); log.undo(); log.undo()
        expect(log.getCursorByScope("node:img")).toBe(0)
        expect(log.redo()?.label).toBe("p1")
        expect(log.redo()).toBe(null)
        expect(log.getActionsByScope("node:img").map(a => a.label).join(",")).toBe("p1")
        expect(log.canRedo).toBe(false)
    })

    test("onEvict hears why: the scope cap reports capacity", () => {
        const log = new ActionLog()
        log.setScopeCap("node:img", 2)
        const reasons: string[] = []
        for (let i = 0; i < 3; i++) {
            const a = makeAction({ scope: "node:img", label: `s${i}` })
            log.append({ ...a, onEvict: (r) => { reasons.push(`${a.label}:${r}`) } })
        }
        expect(reasons.join(",")).toBe("s0:capacity")
    })

    test("onAfterAppend runs once the append has landed, and may truncate", () => {
        const log = new ActionLog()
        const seen: number[] = []
        const off = log.onAfterAppend((a) => {
            seen.push(log.getActionsByScope("node:img").length)
            if (a.label === "s2") log.truncate(x => x.label === "s0")
        })
        for (let i = 0; i < 3; i++) log.append(makeAction({ scope: "node:img", label: `s${i}` }))
        off()
        expect(seen.join(",")).toBe("1,2,3")
        expect(log.getActionsByScope("node:img").map(a => a.label).join(",")).toBe("s1,s2")
    })
})

describe("ActionLog — redo discard on new action", () => {
    test("appending after undo wipes redo land", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "graph", label: "a" }))
        log.append(makeAction({ scope: "graph", label: "b", onEvict: () => evicted.push("b") }))
        log.undo()
        expect(log.getState().canRedo).toBe(true)
        log.append(makeAction({ scope: "graph", label: "c" }))
        expect(log.getState().canRedo).toBe(false)
        expect(evicted).toEqual(["b"])
    })

    test("appending after multiple undos wipes everything past cursor", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "graph", label: "a" }))
        log.append(makeAction({ scope: "graph", label: "b", onEvict: () => evicted.push("b") }))
        log.append(makeAction({ scope: "graph", label: "c", onEvict: () => evicted.push("c") }))
        log.undo()
        log.undo()
        log.append(makeAction({ scope: "graph", label: "d" }))
        expect(evicted.sort()).toEqual(["b", "c"])
        expect(log.getState().undoCount).toBe(2) // a, d
    })
})

describe("ActionLog — one-shot actions", () => {
    test("one-shot action is dropped after revert", () => {
        const log = new ActionLog()
        let evicted = 0
        log.append(makeAction({ scope: "node:img1", oneShot: true, onEvict: () => { evicted++ } }))
        log.undo()
        expect(evicted).toBe(1)
        const state = log.getState()
        expect(state.canUndo).toBe(false)
        expect(state.canRedo).toBe(false) // dropped, not parked in redo land
    })

    test("non-one-shot action remains in redo land after revert", () => {
        const log = new ActionLog()
        let evicted = 0
        log.append(makeAction({ scope: "graph", onEvict: () => { evicted++ } }))
        log.undo()
        expect(evicted).toBe(0)
        expect(log.getState().canRedo).toBe(true)
    })

    test("one-shot intermixed with redoable actions", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p1", oneShot: true }))
        log.append(makeAction({ scope: "graph", label: "g2" }))
        // log: [g1, p1, g2], cursor: 3
        expect(log.getActions().length).toBe(3)

        log.undo() // revert g2 (redoable, stays)
        expect(log.getState().undoLabel).toBe("p1")
        expect(log.getState().redoLabel).toBe("g2")
        expect(log.getActions().length).toBe(3)

        log.undo() // revert p1 (one-shot, dropped); g2 shifts down
        expect(log.getActions().length).toBe(2)
        expect(log.getState().undoLabel).toBe("g1")
        expect(log.getState().redoLabel).toBe("g2") // g2 still redoable
        expect(log.getState().canRedo).toBe(true)

        log.redo() // re-apply g2
        expect(log.getState().undoLabel).toBe("g2")
        expect(log.getState().canRedo).toBe(false)
    })
})

describe("ActionLog — scope filtering", () => {
    test("getActionsByScope returns only matching scope", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "graph", label: "g2" }))
        log.append(makeAction({ scope: "node:img2", label: "q1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))

        const graph = log.getActionsByScope("graph")
        expect(graph.length).toBe(2)
        expect(graph.map(a => a.label)).toEqual(["g1", "g2"])

        const img1 = log.getActionsByScope("node:img1")
        expect(img1.length).toBe(2)
        expect(img1.map(a => a.label)).toEqual(["p1", "p2"])

        const img2 = log.getActionsByScope("node:img2")
        expect(img2.length).toBe(1)
    })
})

describe("ActionLog — mixed-scope cursor walks", () => {
    test("Cmd+Z reverts most recent regardless of scope", () => {
        const log = new ActionLog()
        const order: string[] = []
        log.append(makeAction({ scope: "graph", label: "g1", onRevert: () => order.push("revert g1") }))
        log.append(makeAction({ scope: "node:img1", label: "p1", oneShot: true, onRevert: () => order.push("revert p1") }))
        log.append(makeAction({ scope: "graph", label: "g2", onRevert: () => order.push("revert g2") }))

        log.undo()
        log.undo()
        log.undo()

        expect(order).toEqual(["revert g2", "revert p1", "revert g1"])
    })
})

describe("ActionLog — per-scope retention", () => {
    test("graph cap defaults to 100, node default to 20", () => {
        const log = new ActionLog()
        expect(log.getScopeCap("graph")).toBe(100)
        expect(log.getScopeCap("node:any")).toBe(20)
    })

    test("custom scopeCaps and defaultScopeCap honored", () => {
        const log = new ActionLog({
            scopeCaps: new Map<Scope, number>([["graph", 5]]),
            defaultScopeCap: 3,
        })
        expect(log.getScopeCap("graph")).toBe(5)
        expect(log.getScopeCap("node:img1")).toBe(3)
    })

    test("excess actions evict oldest of the scope, others untouched", () => {
        const log = new ActionLog({
            scopeCaps: new Map<Scope, number>([["graph", 100]]),
            defaultScopeCap: 3,
        })
        const evicted: string[] = []
        for (let i = 1; i <= 4; i++) {
            log.append(makeAction({
                scope: "node:img1",
                label: `p${i}`,
                onEvict: () => evicted.push(`p${i}`),
            }))
        }
        // Cap is 3, 4 added → oldest (p1) evicted.
        expect(evicted).toEqual(["p1"])
        const remaining = log.getActionsByScope("node:img1").map(a => a.label)
        expect(remaining).toEqual(["p2", "p3", "p4"])
    })

    test("eviction does not affect other scopes", () => {
        const log = new ActionLog({ defaultScopeCap: 2 })
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "graph", label: "g2" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        log.append(makeAction({ scope: "node:img1", label: "p3" })) // evicts p1
        expect(log.getActionsByScope("graph").map(a => a.label)).toEqual(["g1", "g2"])
        expect(log.getActionsByScope("node:img1").map(a => a.label)).toEqual(["p2", "p3"])
    })

    test("eviction below cursor decrements cursor", () => {
        const log = new ActionLog({ defaultScopeCap: 2 })
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        log.append(makeAction({ scope: "node:img1", label: "p3" })) // evicts p1
        // cursor was 3 (after 3 appends), eviction of index 0 → cursor 2.
        expect(log.getCursor()).toBe(2)
        expect(log.getState().undoCount).toBe(2)
        expect(log.getState().undoLabel).toBe("p3")
    })

    test("setScopeCap trims excess immediately", () => {
        const log = new ActionLog({ defaultScopeCap: 10 })
        const evicted: string[] = []
        for (let i = 1; i <= 5; i++) {
            log.append(makeAction({
                scope: "node:img1",
                label: `p${i}`,
                onEvict: () => evicted.push(`p${i}`),
            }))
        }
        log.setScopeCap("node:img1", 2)
        expect(evicted.sort()).toEqual(["p1", "p2", "p3"])
        expect(log.getActionsByScope("node:img1").map(a => a.label)).toEqual(["p4", "p5"])
    })
})

describe("ActionLog — merge", () => {
    test("merge replaces previous when canMerge returns true and same scope", () => {
        const log = new ActionLog()
        const a1 = makeAction({
            scope: "graph",
            label: "first",
            canMerge: (other) => other.kind === "graph-snapshot",
            merge: (other) => ({ ...other, id: "merged", label: "merged" } as Action),
        })
        log.append(a1)
        log.append(makeAction({ scope: "graph", label: "second" }), { merge: true })
        expect(log.getActions().length).toBe(1)
        expect(log.getState().undoLabel).toBe("merged")
    })

    test("merge skipped when canMerge returns false", () => {
        const log = new ActionLog()
        log.append(makeAction({
            scope: "graph",
            label: "first",
            canMerge: () => false,
        }))
        log.append(makeAction({ scope: "graph", label: "second" }), { merge: true })
        expect(log.getActions().length).toBe(2)
    })

    test("merge skipped across scopes", () => {
        const log = new ActionLog()
        log.append(makeAction({
            scope: "graph",
            label: "first",
            canMerge: () => true,
            merge: (o) => o,
        }))
        log.append(makeAction({ scope: "node:img1", label: "second" }), { merge: true })
        expect(log.getActions().length).toBe(2)
    })

    test("merge: false (default) appends a new entry", () => {
        const log = new ActionLog()
        log.append(makeAction({
            scope: "graph",
            label: "first",
            canMerge: () => true,
            merge: (o) => o,
        }))
        log.append(makeAction({ scope: "graph", label: "second" }))
        expect(log.getActions().length).toBe(2)
    })
})

describe("ActionLog — levels (#823)", () => {
    test("each action records the level on screen when it was appended", () => {
        const log = new ActionLog()
        let level: string[] = []
        log.setLevelSource(() => level)
        const root = makeAction({ scope: "graph", label: "root" })
        log.append(root)
        level = ["sg-a", "sg-b"]
        const inner = makeAction({ scope: "graph", label: "inner" })
        log.append(inner)
        // The source's own array is not kept: a later change to it moves nothing.
        level.push("sg-c")
        expect(log.levelOf(root)).toEqual([])
        expect(log.levelOf(inner)).toEqual(["sg-a", "sg-b"])
    })

    test("no source: every action is on the Main Board", () => {
        const log = new ActionLog()
        const a = makeAction({ scope: "graph" })
        log.append(a)
        expect(log.levelOf(a)).toEqual([])
    })

    test("peekUndo / peekRedo name the next step without walking it", () => {
        const log = new ActionLog()
        let reverted = 0
        let applied = 0
        const a = makeAction({ scope: "graph", label: "a" })
        const b = makeAction({ scope: "graph", label: "b", onRevert: () => { reverted++ }, onApply: () => { applied++ } })
        log.append(a)
        log.append(b)
        expect(log.peekUndo()).toBe(b)
        expect(log.peekRedo()).toBe(null)
        expect(reverted).toBe(0)
        log.undo()
        expect(reverted).toBe(1)
        expect(log.peekUndo()).toBe(a)
        expect(log.peekRedo()).toBe(b)
        expect(applied).toBe(0)
    })

    test("a merge never joins two levels; within one level it still merges and keeps the level", () => {
        const log = new ActionLog()
        let level: string[] = ["sg-a"]
        log.setLevelSource(() => level)
        const mergeable = (label: string) => makeAction({
            scope: "graph", label,
            canMerge: () => true,
            merge: (other) => ({ ...other, id: `merged-${nextId++}`, label: "merged", canMerge: () => true, merge: (o: Action) => o } as Action),
        })
        log.append(mergeable("first"))
        log.append(mergeable("second"), { merge: true })
        // Liveness: same level merges.
        expect(log.getActions().length).toBe(1)
        expect(log.levelOf(log.peekUndo()!)).toEqual(["sg-a"])
        level = []
        log.append(mergeable("third"), { merge: true })
        expect(log.getActions().length).toBe(2)
        expect(log.levelOf(log.peekUndo()!)).toEqual([])
    })
})

describe("ActionLog — save point (#823 S4)", () => {
    test("a fresh log is at its save point; a step leaves it and undoing the step comes back", () => {
        const log = new ActionLog()
        expect(log.isAtSavePoint()).toBe(true)
        log.append(makeAction({ scope: "graph" }))
        expect(log.isAtSavePoint()).toBe(false)
        log.undo()
        expect(log.isAtSavePoint()).toBe(true)
    })

    test("the save point is a position: undo past it, redo back to it; a new branch leaves it", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph", label: "a" }))
        log.append(makeAction({ scope: "graph", label: "b" }))
        log.markSavePoint()
        log.undo()
        expect(log.isAtSavePoint()).toBe(false)
        log.redo()
        expect(log.isAtSavePoint()).toBe(true)
        log.undo()
        log.append(makeAction({ scope: "graph", label: "c" }))
        log.undo()
        // Back on a, but the saved b is gone with the redo branch.
        expect(log.peekUndo()?.label).toBe("a")
        expect(log.isAtSavePoint()).toBe(false)
    })

    test("a merge into the saved step leaves the save point for good", () => {
        const log = new ActionLog()
        const mergeable = (label: string) => makeAction({
            scope: "graph", label,
            canMerge: () => true,
            merge: (other) => ({ ...other, id: `merged-${nextId++}`, label: "merged" } as Action),
        })
        log.append(mergeable("first"))
        log.markSavePoint()
        log.append(mergeable("second"), { merge: true })
        // Liveness: it merged.
        expect(log.getActions().length).toBe(1)
        expect(log.isAtSavePoint()).toBe(false)
        log.undo()
        expect(log.isAtSavePoint()).toBe(false)
    })

    test("a capacity drop of a step made after the save leaves it for good; one made before does not", () => {
        const before = new ActionLog({ defaultScopeCap: 2 })
        before.append(makeAction({ scope: "node:x", label: "a0" }))
        before.append(makeAction({ scope: "node:x", label: "a1" }))
        before.markSavePoint()
        before.append(makeAction({ scope: "node:x", label: "a2" }))
        // Liveness: the cap dropped a0, made before the save.
        expect(before.getActions().map(a => a.label)).toEqual(["a1", "a2"])
        before.undo()
        expect(before.isAtSavePoint()).toBe(true)

        const after = new ActionLog({ defaultScopeCap: 2 })
        after.append(makeAction({ scope: "node:x", label: "b1" }))
        after.append(makeAction({ scope: "node:x", label: "b2" }))
        after.append(makeAction({ scope: "node:x", label: "b3" }))
        // Liveness: the cap dropped b1, made after the (fresh) save.
        expect(after.getActions().map(a => a.label)).toEqual(["b2", "b3"])
        after.undo()
        after.undo()
        // Nothing left to undo, but b1 is still applied.
        expect(after.getState().canUndo).toBe(false)
        expect(after.isAtSavePoint()).toBe(false)
    })

    test("invalidateSavePoint: no walk comes back until the next save", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph" }))
        log.markSavePoint()
        log.invalidateSavePoint()
        expect(log.isAtSavePoint()).toBe(false)
        log.undo()
        log.redo()
        expect(log.isAtSavePoint()).toBe(false)
        log.markSavePoint()
        expect(log.isAtSavePoint()).toBe(true)
    })
})

describe("ActionLog — truncateScopeAfter", () => {
    test("drops scope-matching actions with local index > fromLocalIndex", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "node:img1", label: "p1", onEvict: () => evicted.push("p1") }))
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2", onEvict: () => evicted.push("p2") }))
        log.append(makeAction({ scope: "node:img1", label: "p3", onEvict: () => evicted.push("p3") }))
        log.append(makeAction({ scope: "node:img1", label: "p4", onEvict: () => evicted.push("p4") }))

        // Keep p1, p2 (local indices 0, 1); drop p3, p4 (local indices 2, 3).
        const dropped = log.truncateScopeAfter("node:img1", 1)
        expect(dropped.map(a => a.label)).toEqual(["p3", "p4"])
        expect(evicted).toEqual(["p3", "p4"])
        expect(log.getActions().map(a => a.label)).toEqual(["p1", "g1", "p2"])
    })

    test("other scopes are untouched", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "node:img2", label: "q1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        log.append(makeAction({ scope: "node:img2", label: "q2" }))

        log.truncateScopeAfter("node:img1", 0)
        const remaining = log.getActions().map(a => a.label)
        expect(remaining).toEqual(["p1", "q1", "q2"])
    })

    test("fromLocalIndex = -1 drops all scope-matching", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        const dropped = log.truncateScopeAfter("node:img1", -1)
        expect(dropped.length).toBe(2)
        expect(log.getActions().length).toBe(0)
    })

    test("cursor shifts back when drops fall in applied half", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        log.append(makeAction({ scope: "node:img1", label: "p3" }))
        // cursor = 3 (all applied)
        log.truncateScopeAfter("node:img1", 0)
        // dropped p2 (idx 1) and p3 (idx 2), both < cursor=3 → cursor = 1
        expect(log.getCursor()).toBe(1)
        expect(log.canUndo).toBe(true)
        expect(log.canRedo).toBe(false)
    })

    test("skipEvict: true bypasses onEvict callbacks", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "node:img1", label: "p1", onEvict: () => evicted.push("p1") }))
        log.append(makeAction({ scope: "node:img1", label: "p2", onEvict: () => evicted.push("p2") }))

        log.truncateScopeAfter("node:img1", 0, { skipEvict: true })
        expect(evicted).toEqual([])
        expect(log.getActions().length).toBe(1)
    })

    test("fromLocalIndex >= scope size is a no-op", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        const dropped = log.truncateScopeAfter("node:img1", 5)
        expect(dropped.length).toBe(0)
        expect(log.getActions().length).toBe(2)
    })
})

describe("ActionLog — clear / dropScope", () => {
    test("clear evicts all actions and resets cursor", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "graph", label: "g1", onEvict: () => evicted.push("g1") }))
        log.append(makeAction({ scope: "node:img1", label: "p1", onEvict: () => evicted.push("p1") }))
        log.clear()
        expect(evicted.sort()).toEqual(["g1", "p1"])
        expect(log.getActions().length).toBe(0)
        expect(log.getCursor()).toBe(0)
    })

    test("dropScope removes one scope, leaves others", () => {
        const log = new ActionLog()
        const evicted: string[] = []
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p1", onEvict: () => evicted.push("p1") }))
        log.append(makeAction({ scope: "graph", label: "g2" }))
        log.append(makeAction({ scope: "node:img1", label: "p2", onEvict: () => evicted.push("p2") }))
        log.dropScope("node:img1")
        expect(evicted.sort()).toEqual(["p1", "p2"])
        const remaining = log.getActions().map(a => a.label)
        expect(remaining).toEqual(["g1", "g2"])
    })

    test("dropScope adjusts cursor for drops in applied half", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:img1", label: "p1" }))
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:img1", label: "p2" }))
        // cursor = 3
        log.dropScope("node:img1")
        // 2 dropped from applied half → cursor = 1
        expect(log.getCursor()).toBe(1)
        expect(log.getActions().map(a => a.label)).toEqual(["g1"])
        expect(log.canUndo).toBe(true)
        expect(log.canRedo).toBe(false)
    })
})

describe("ActionLog — getCursorByScope", () => {
    test("counts scope-matching actions in the applied half", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:a", label: "a1" }))
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:a", label: "a2" }))
        log.append(makeAction({ scope: "node:b", label: "b1" }))
        log.append(makeAction({ scope: "node:a", label: "a3" }))

        // cursor=5 (all applied). scope=node:a count = 3.
        expect(log.getCursorByScope("node:a")).toBe(3)
        expect(log.getCursorByScope("node:b")).toBe(1)
        expect(log.getCursorByScope("graph")).toBe(1)
    })

    test("decrements as undo walks past scope-matching actions", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:a", label: "a1" }))
        log.append(makeAction({ scope: "node:a", label: "a2" }))
        log.append(makeAction({ scope: "node:a", label: "a3" }))

        expect(log.getCursorByScope("node:a")).toBe(3)
        log.undo()
        expect(log.getCursorByScope("node:a")).toBe(2)
        log.undo()
        expect(log.getCursorByScope("node:a")).toBe(1)
        log.undo()
        expect(log.getCursorByScope("node:a")).toBe(0)
    })

    test("non-matching scope undo doesn't touch the count", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "node:a", label: "a1" }))
        log.append(makeAction({ scope: "graph", label: "g1" }))
        log.append(makeAction({ scope: "node:a", label: "a2" }))

        expect(log.getCursorByScope("node:a")).toBe(2)
        log.undo() // reverts a2
        expect(log.getCursorByScope("node:a")).toBe(1)
        log.undo() // reverts g1
        expect(log.getCursorByScope("node:a")).toBe(1)
        log.undo() // reverts a1
        expect(log.getCursorByScope("node:a")).toBe(0)
    })
})

describe("ActionLog — events", () => {
    test("subscribe receives appended/undone/redone/stateChanged events", () => {
        const log = new ActionLog()
        const types: string[] = []
        log.subscribe((e) => types.push(e.type))
        log.append(makeAction({ scope: "graph" }))
        log.undo()
        log.redo()
        expect(types).toContain("appended")
        expect(types).toContain("undone")
        expect(types).toContain("redone")
        expect(types).toContain("stateChanged")
    })

    test("unsubscribe stops events", () => {
        const log = new ActionLog()
        let count = 0
        const unsub = log.subscribe(() => { count++ })
        log.append(makeAction({ scope: "graph" }))
        const after = count
        unsub()
        log.append(makeAction({ scope: "graph" }))
        expect(count).toBe(after)
    })

    test("evicted event fires on retention drop", () => {
        const log = new ActionLog({ defaultScopeCap: 1 })
        let evictedCount = 0
        log.subscribe((e) => { if (e.type === "evicted") evictedCount++ })
        log.append(makeAction({ scope: "node:img1" }))
        log.append(makeAction({ scope: "node:img1" })) // evicts the first
        expect(evictedCount).toBe(1)
    })
})

// #497 hardening: reentrancy, duplicate ids, redo-land integrity

/** The guards report via console.error (they signal programmer error);
 *  spy on it so the runner's console-error tripwire doesn't fail the
 *  test AND so we can assert the refusal actually fired. */
function withConsoleErrorSpy(fn: () => void): string[] {
    const errors: string[] = []
    const orig = console.error
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")) }
    try { fn() } finally { console.error = orig }
    return errors
}

describe("ActionLog — reentrancy + duplicate-id guards (#497)", () => {
    test("append from inside revert() is refused; ledger stays aligned", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph", label: "A" }))
        let sideAppendRan = false
        log.append(makeAction({
            scope: "graph",
            label: "B",
            onRevert: () => {
                // The corruption shape: an append mid-revert would discard
                // redo land and then the cursor move would walk back over
                // the fresh record. Must be refused with zero side effects.
                log.append(makeAction({ scope: "graph", label: "SIDE" }))
                sideAppendRan = true
            },
        }))
        const guardErrors = withConsoleErrorSpy(() => {
            const undone = log.undo()
            expect(undone).not.toBe(null)
        })
        expect(sideAppendRan).toBe(true)
        expect(guardErrors.length).toBeGreaterThan(0)
        // SIDE never entered the log: two records, cursor after one undo
        // sits at 1, redo land holds exactly B.
        const state = log.getState()
        expect(log.getActions()).toHaveLength(2)
        expect(state.undoCount).toBe(1)
        expect(state.redoCount).toBe(1)
        expect(state.redoLabel).toBe("B")
        // And the surviving redo really replays: cursor walks back to the end.
        log.redo()
        expect(log.getState().canRedo).toBe(false)
        expect(log.getState().undoCount).toBe(2)
    })

    test("append from inside apply() (redo) is refused too", () => {
        const log = new ActionLog()
        log.append(makeAction({
            scope: "graph",
            label: "A",
            onApply: () => { log.append(makeAction({ scope: "graph", label: "SIDE" })) },
        }))
        log.undo()
        const guardErrors = withConsoleErrorSpy(() => { log.redo() })
        expect(guardErrors.length).toBeGreaterThan(0)
        expect(log.getActions()).toHaveLength(1)
        expect(log.getState().undoCount).toBe(1)
        expect(log.getState().redoCount).toBe(0)
    })

    test("append from a subscriber during undo playback is refused", () => {
        // The subscriber fires while the wrapper drives handle.undo(), i.e.
        // inside the replaying window — the wrapper guard catches it (the
        // native _mutating guard is defense-in-depth for raw-handle users).
        const log = new ActionLog()
        let attempted = false
        log.subscribe((e) => {
            if (e.type === "undone" && !attempted) {
                attempted = true
                log.append(makeAction({ scope: "graph", label: "LISTENER-SIDE" }))
            }
        })
        log.append(makeAction({ scope: "graph", label: "A" }))
        const guardErrors = withConsoleErrorSpy(() => { log.undo() })
        expect(attempted).toBe(true)
        expect(guardErrors.length).toBeGreaterThan(0)
        expect(log.getActions()).toHaveLength(1)
        expect(log.getState().redoCount).toBe(1)
        expect(log.getState().redoLabel).toBe("A")
    })

    test("duplicate action id is refused; the first action keeps its callbacks", () => {
        const log = new ActionLog()
        let firstReverts = 0
        let secondReverts = 0
        const dup: Action = {
            id: "dup-1", scope: "graph", kind: "graph-snapshot", label: "first",
            timestamp: Date.now(),
            apply() {}, revert() { firstReverts++ },
        }
        const imposter: Action = {
            id: "dup-1", scope: "graph", kind: "graph-snapshot", label: "second",
            timestamp: Date.now(),
            apply() {}, revert() { secondReverts++ },
        }
        log.append(dup)
        const guardErrors = withConsoleErrorSpy(() => { log.append(imposter) })
        expect(guardErrors.length).toBeGreaterThan(0)
        expect(log.getActions()).toHaveLength(1)
        expect(log.getState().undoCount).toBe(1)
        log.undo()
        expect(firstReverts).toBe(1)
        expect(secondReverts).toBe(0)
    })
})

// undo_redo's undoCount and redoCount are steps (on an artist try, one
// undo of a four-edit run answered redoCount 4). getState counts actions.
describe("ActionLog: step counts", () => {
    test("a runAsOneStep group is one step each way, as undo() and redo() walk it", () => {
        const log = new ActionLog()
        log.append(makeAction({ scope: "graph" }))
        runAsOneStep(() => {
            for (let i = 0; i < 4; i++) log.append(makeAction({ scope: "node:img" }))
        })
        log.append(makeAction({ scope: "graph" }))
        // Liveness: six actions landed.
        expect(log.getState().undoCount).toBe(6)
        expect(log.getStepCounts()).toEqual({ undoSteps: 3, redoSteps: 0 })
        log.undo()
        expect(log.getStepCounts()).toEqual({ undoSteps: 2, redoSteps: 1 })
        log.undo()
        expect(log.getState().redoCount).toBe(5)
        expect(log.getStepCounts()).toEqual({ undoSteps: 1, redoSteps: 2 })
        log.redo()
        expect(log.getStepCounts()).toEqual({ undoSteps: 2, redoSteps: 1 })
    })

    test("with no group, steps and actions agree", () => {
        const log = new ActionLog()
        for (let i = 0; i < 3; i++) log.append(makeAction({ scope: "graph" }))
        log.undo()
        const s = log.getState()
        expect(log.getStepCounts()).toEqual({ undoSteps: s.undoCount, redoSteps: s.redoCount })
    })
})
