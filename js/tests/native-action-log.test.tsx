// Native magerie.actionLog binding tests (#143 A0–A1).
//
// Storage-only contract — the binding holds records, cursor, retention
// caps, and merge slot. JS still owns apply/revert/onEvict/canMerge/
// merge semantics; these tests verify the storage half independent of
// any callback wiring.

import { describe, test, expect } from "./framework"
import type { NativeActionRecord, NativeActionLogEvent, ActionLogHandle } from "../src/magerie"

let nextId = 1
function rec(scope: string, label = "", oneShot = false): NativeActionRecord {
    return {
        id: `a-${nextId++}`,
        scope,
        kind: "test",
        label: label || `act-${nextId}`,
        timestamp: Date.now(),
        oneShot,
    }
}

function withLog(fn: (log: ActionLogHandle) => void): void {
    if (!magerie.actionLog) throw new Error("magerie.actionLog not bound")
    const log = magerie.actionLog.create()!
    try { fn(log) } finally { log.release() }
}

describe("magerie.actionLog — basic append / undo / redo", () => {
    test("starts empty", () => withLog(log => {
        const s = log.getState()
        expect(s.canUndo).toBe(false)
        expect(s.canRedo).toBe(false)
        expect(s.undoCount).toBe(0)
        expect(s.redoCount).toBe(0)
    }))

    test("append advances cursor and exposes undo state", () => withLog(log => {
        const ok = log.append(rec("graph", "edit-1"))
        expect(ok).toBe(true)
        const s = log.getState()
        expect(s.canUndo).toBe(true)
        expect(s.canRedo).toBe(false)
        expect(s.undoCount).toBe(1)
        expect(s.undoLabel).toBe("edit-1")
    }))

    test("undo retracts the cursor and surfaces redo", () => withLog(log => {
        const r = rec("graph", "x")
        log.append(r)
        const id = log.undo()
        expect(id).toBe(r.id)
        const s = log.getState()
        expect(s.canUndo).toBe(false)
        expect(s.canRedo).toBe(true)
        expect(s.redoCount).toBe(1)
        expect(s.redoLabel).toBe("x")
    }))

    test("redo re-applies and re-exposes undo", () => withLog(log => {
        const r = rec("graph", "y")
        log.append(r)
        log.undo()
        const id = log.redo()
        expect(id).toBe(r.id)
        const s = log.getState()
        expect(s.canUndo).toBe(true)
        expect(s.canRedo).toBe(false)
    }))

    test("append while in redo land discards redo entries", () => withLog(log => {
        const a = rec("graph", "a")
        const b = rec("graph", "b")
        const c = rec("graph", "c")
        log.append(a)
        log.append(b)
        log.undo()                       // cursor now between a and b
        expect(log.getState().redoCount).toBe(1)
        log.append(c)                    // discards b, appends c
        const s = log.getState()
        expect(s.canRedo).toBe(false)
        expect(s.undoCount).toBe(2)      // a + c
        expect(s.undoLabel).toBe("c")
    }))

    test("undo on empty returns null", () => withLog(log => {
        expect(log.undo()).toBe(null)
    }))

    test("redo on empty returns null", () => withLog(log => {
        expect(log.redo()).toBe(null)
    }))

    test("rejects record with empty id or scope", () => withLog(log => {
        const bad: NativeActionRecord = { ...rec("graph"), id: "" }
        expect(log.append(bad)).toBe(false)
        const bad2: NativeActionRecord = { ...rec("graph"), scope: "" }
        expect(log.append(bad2)).toBe(false)
    }))
})

describe("magerie.actionLog — oneShot", () => {
    test("oneShot action is dropped after revert (no redo)", () => withLog(log => {
        const r = rec("node:1", "paint", /*oneShot*/ true)
        log.append(r)
        log.undo()
        const s = log.getState()
        expect(s.canRedo).toBe(false)
        expect(s.canUndo).toBe(false)
        expect(log.size()).toBe(0)
    }))

    test("non-oneShot action moves to redo land", () => withLog(log => {
        const r = rec("graph", "x", false)
        log.append(r)
        log.undo()
        const s = log.getState()
        expect(s.canRedo).toBe(true)
        expect(log.size()).toBe(1)
    }))
})

describe("magerie.actionLog — listing + lookup", () => {
    test("get returns the stored record fields", () => withLog(log => {
        const r = rec("graph", "edit", false)
        log.append(r)
        const fetched = log.get(r.id)
        expect(fetched).not.toBe(null)
        if (fetched) {
            expect(fetched.id).toBe(r.id)
            expect(fetched.scope).toBe(r.scope)
            expect(fetched.kind).toBe(r.kind)
            expect(fetched.label).toBe(r.label)
            expect(fetched.oneShot).toBe(false)
        }
    }))

    test("undoTop / redoTop reflect cursor", () => withLog(log => {
        const a = rec("graph", "a")
        const b = rec("graph", "b")
        log.append(a)
        log.append(b)
        const top = log.undoTop()
        expect(top?.id).toBe(b.id)
        log.undo()
        const r = log.redoTop()
        expect(r?.id).toBe(b.id)
        expect(log.undoTop()?.id).toBe(a.id)
    }))

    test("listIds returns insertion order across redo land", () => withLog(log => {
        const a = rec("graph", "a")
        const b = rec("graph", "b")
        log.append(a)
        log.append(b)
        log.undo()
        const ids = log.listIds()
        expect(ids.length).toBe(2)
        expect(ids[0]).toBe(a.id)
        expect(ids[1]).toBe(b.id)
    }))

    test("listIdsByScope filters", () => withLog(log => {
        const a = rec("graph", "a")
        const b = rec("node:42", "b")
        const c = rec("graph", "c")
        log.append(a)
        log.append(b)
        log.append(c)
        const g = log.listIdsByScope("graph")
        expect(g.length).toBe(2)
        expect(g[0]).toBe(a.id)
        expect(g[1]).toBe(c.id)
        const n = log.listIdsByScope("node:42")
        expect(n.length).toBe(1)
        expect(n[0]).toBe(b.id)
    }))

    test("cursorByScope counts scope-matches before cursor", () => withLog(log => {
        const a = rec("graph", "a")
        const b = rec("node:1", "b")
        const c = rec("graph", "c")
        log.append(a)
        log.append(b)
        log.append(c)
        expect(log.cursorByScope("graph")).toBe(2)
        expect(log.cursorByScope("node:1")).toBe(1)
        log.undo()  // c
        log.undo()  // b
        expect(log.cursorByScope("graph")).toBe(1)
        expect(log.cursorByScope("node:1")).toBe(0)
    }))
})

describe("magerie.actionLog — retention caps", () => {
    test("scope cap evicts oldest scope-match on append", () => withLog(log => {
        log.setScopeCap("graph", 3)
        const ids: string[] = []
        for (let i = 0; i < 5; i++) {
            const r = rec("graph", `g${i}`)
            ids.push(r.id)
            log.append(r)
        }
        expect(log.size()).toBe(3)
        // Oldest two evicted.
        expect(log.get(ids[0])).toBe(null)
        expect(log.get(ids[1])).toBe(null)
        expect(log.get(ids[2])).not.toBe(null)
        expect(log.get(ids[4])).not.toBe(null)
    }))

    test("scope cap is per-scope (graph evictions don't touch node)", () => withLog(log => {
        log.setScopeCap("graph",    2)
        log.setScopeCap("node:7",   2)
        const g = [rec("graph"), rec("graph"), rec("graph")]
        const n = [rec("node:7"), rec("node:7")]
        log.append(g[0]); log.append(n[0]); log.append(g[1]); log.append(n[1]); log.append(g[2])
        // Graph cap = 2 → g[0] evicted. Node cap untouched.
        expect(log.get(g[0].id)).toBe(null)
        expect(log.get(g[1].id)).not.toBe(null)
        expect(log.get(g[2].id)).not.toBe(null)
        expect(log.get(n[0].id)).not.toBe(null)
        expect(log.get(n[1].id)).not.toBe(null)
    }))

    test("defaults: graph=100, others=20", () => withLog(log => {
        // Default-scope-cap is exposed via getScopeCap fallback.
        expect(log.getScopeCap("graph")).toBe(100)
        expect(log.getScopeCap("node:anything")).toBe(20)
    }))

    test("setDefaultScopeCap changes the fallback", () => withLog(log => {
        log.setDefaultScopeCap(5)
        expect(log.getDefaultScopeCap()).toBe(5)
        expect(log.getScopeCap("node:fresh")).toBe(5)
        // `graph` keeps its explicit default (100) until SetScopeCap overrides.
        expect(log.getScopeCap("graph")).toBe(100)
    }))

    test("lowering a cap below current count trims immediately", () => withLog(log => {
        log.setScopeCap("graph", 100)
        const ids: string[] = []
        for (let i = 0; i < 5; i++) {
            const r = rec("graph", `g${i}`)
            ids.push(r.id)
            log.append(r)
        }
        log.setScopeCap("graph", 2)
        expect(log.size()).toBe(2)
        expect(log.get(ids[0])).toBe(null)
        expect(log.get(ids[2])).toBe(null)
        expect(log.get(ids[3])).not.toBe(null)
        expect(log.get(ids[4])).not.toBe(null)
    }))
})

describe("magerie.actionLog — truncate / dropScope / clear", () => {
    test("truncate drops listed ids and adjusts cursor", () => withLog(log => {
        const a = rec("graph")
        const b = rec("graph")
        const c = rec("graph")
        log.append(a); log.append(b); log.append(c)
        const dropped = log.truncate([a.id, c.id])
        expect(dropped.length).toBe(2)
        // b is left; cursor should now be 1 (one applied action remaining).
        expect(log.size()).toBe(1)
        expect(log.cursor()).toBe(1)
        expect(log.get(b.id)).not.toBe(null)
    }))

    test("truncateScopeAfter drops scope-matches beyond fromLocalIndex", () => withLog(log => {
        const a = rec("graph")
        const b = rec("node:1")
        const c = rec("graph")
        const d = rec("graph")
        log.append(a); log.append(b); log.append(c); log.append(d)
        const dropped = log.truncateScopeAfter("graph", 0)
        // graph-local index 0 = a (kept). c, d both > 0 → dropped.
        expect(dropped.length).toBe(2)
        expect(log.get(c.id)).toBe(null)
        expect(log.get(d.id)).toBe(null)
        expect(log.get(a.id)).not.toBe(null)
        expect(log.get(b.id)).not.toBe(null)
    }))

    test("dropScope drops every scope-match", () => withLog(log => {
        const a = rec("graph")
        const b = rec("node:7")
        const c = rec("graph")
        log.append(a); log.append(b); log.append(c)
        const dropped = log.dropScope("graph")
        expect(dropped.length).toBe(2)
        expect(log.size()).toBe(1)
        expect(log.get(b.id)).not.toBe(null)
    }))

    test("dropScope clears the scope's retention cap (#245)", () => withLog(log => {
        // A dropped scope's retention cap must not linger — otherwise the
        // per-epoch image-history scopes minted on each disconnect-bake leak
        // a _scopeCaps entry that is never reclaimed.
        log.setScopeCap("node:img:1", 5)
        expect(log.getScopeCap("node:img:1")).toBe(5)
        log.append(rec("node:img:1"))
        log.dropScope("node:img:1")
        expect(log.getScopeCap("node:img:1")).toBe(20)   // back to the per-node default

        // Cleared even when the scope has no actions to drop.
        log.setScopeCap("node:img:2", 7)
        log.dropScope("node:img:2")
        expect(log.getScopeCap("node:img:2")).toBe(20)
    }))

    test("clear wipes everything", () => withLog(log => {
        log.append(rec("graph"))
        log.append(rec("graph"))
        log.clear()
        expect(log.size()).toBe(0)
        expect(log.cursor()).toBe(0)
        const s = log.getState()
        expect(s.canUndo).toBe(false)
        expect(s.canRedo).toBe(false)
    }))
})

describe("magerie.actionLog — merge slot", () => {
    test("append with merge replaces previous slot atomically", () => withLog(log => {
        const a = rec("graph", "tick-1")
        const b = rec("graph", "tick-2")
        log.append(a)
        const merged: NativeActionRecord = { ...a, id: "merged-1", label: "tick-2" }
        const ok = log.append(b, { merge: true, mergedRecord: merged })
        expect(ok).toBe(true)
        // Single slot, original `a` and `b` both replaced by `merged`.
        expect(log.size()).toBe(1)
        expect(log.cursor()).toBe(1)
        expect(log.get("merged-1")).not.toBe(null)
        expect(log.get(a.id)).toBe(null)
        expect(log.get(b.id)).toBe(null)
        expect(log.getState().undoLabel).toBe("tick-2")
    }))

    test("merge without mergedRecord is rejected", () => withLog(log => {
        log.append(rec("graph"))
        const ok = log.append(rec("graph"), { merge: true })
        expect(ok).toBe(false)
    }))
})

describe("magerie.actionLog — onChange events", () => {
    test("appended event fires with action id", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.onChange(ev => events.push(ev))
        const r = rec("graph", "z")
        log.append(r)
        const appended = events.find(e => e.kind === "appended")
        expect(appended).not.toBe(undefined)
        if (appended && appended.kind === "appended") {
            expect(appended.actionId).toBe(r.id)
        }
        const state = events.find(e => e.kind === "stateChanged")
        expect(state).not.toBe(undefined)
    }))

    test("undone / redone events fire", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.onChange(ev => events.push(ev))
        const r = rec("graph", "u")
        log.append(r)
        events.length = 0
        log.undo()
        expect(events.some(e => e.kind === "undone" && e.actionId === r.id)).toBe(true)
        events.length = 0
        log.redo()
        expect(events.some(e => e.kind === "redone" && e.actionId === r.id)).toBe(true)
    }))

    test("evicted event surfaces reason", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.onChange(ev => events.push(ev))
        log.setScopeCap("graph", 1)
        const a = rec("graph", "a")
        const b = rec("graph", "b")
        log.append(a)
        log.append(b)  // forces eviction of `a`
        const ev = events.find(e => e.kind === "evicted")
        expect(ev).not.toBe(undefined)
        if (ev && ev.kind === "evicted") {
            expect(ev.actionId).toBe(a.id)
            expect(ev.evictReason).toBe("capacity")
        }
    }))

    test("merged event carries both ids", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.onChange(ev => events.push(ev))
        const a = rec("graph", "tick")
        log.append(a)
        events.length = 0
        const merged: NativeActionRecord = { ...a, id: "m-1", label: "tick-2" }
        log.append(rec("graph", "tick-2"), { merge: true, mergedRecord: merged })
        const ev = events.find(e => e.kind === "merged")
        expect(ev).not.toBe(undefined)
        if (ev && ev.kind === "merged") {
            expect(ev.actionId).toBe("m-1")
            expect(ev.mergedFromId).toBe(a.id)
        }
    }))

    test("clear emits cleared event after per-action evicted events", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.append(rec("graph"))
        log.append(rec("graph"))
        log.onChange(ev => events.push(ev))
        log.clear()
        const evicted = events.filter(e => e.kind === "evicted")
        const cleared = events.find(e => e.kind === "cleared")
        expect(evicted.length).toBe(2)
        expect(cleared).not.toBe(undefined)
        for (const ev of evicted) {
            if (ev.kind === "evicted") expect(ev.evictReason).toBe("clear")
        }
    }))

    test("setting onChange(null) clears", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        log.onChange(ev => events.push(ev))
        log.append(rec("graph"))
        const seen = events.length
        log.onChange(null)
        log.append(rec("graph"))
        expect(events.length).toBe(seen)
    }))

    test("redoDiscard fires when appending into redo land", () => withLog(log => {
        const events: NativeActionLogEvent[] = []
        const a = rec("graph")
        const b = rec("graph")
        log.append(a)
        log.append(b)
        log.undo()
        log.onChange(ev => events.push(ev))
        log.append(rec("graph"))
        const ev = events.find(e => e.kind === "evicted" && (e as { kind: "evicted"; evictReason: string }).evictReason === "redoDiscard")
        expect(ev).not.toBe(undefined)
        if (ev && ev.kind === "evicted") {
            expect(ev.actionId).toBe(b.id)
        }
    }))
})

describe("magerie.actionLog — registry", () => {
    test("create + list + release lifecycle", () => {
        if (!magerie.actionLog) throw new Error("not bound")
        const beforeIds = magerie.actionLog.list()
        const log = magerie.actionLog.create()!
        const after = magerie.actionLog.list()
        expect(after.length).toBe(beforeIds.length + 1)
        expect(after.includes(log.id)).toBe(true)

        // get resolves to a usable handle.
        const fetched = magerie.actionLog.get(log.id)
        expect(fetched).not.toBe(null)
        if (fetched) expect(fetched.id).toBe(log.id)

        log.release()
        const post = magerie.actionLog.list()
        expect(post.includes(log.id)).toBe(false)
        expect(magerie.actionLog.get(log.id)).toBe(null)
    })
})
