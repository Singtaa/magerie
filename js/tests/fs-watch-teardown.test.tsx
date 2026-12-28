// A file watcher let go inside its debounce window (#1335). Each watch runs
// its events through a debounce timer; on the Mac the timer's queued GCD
// block captured the timer itself, so a watcher torn down after an event and
// before the window closed left a block that locked a freed mutex when it
// fired ("mutex lock failed: Invalid argument", exit 134). Phase 1's
// extensions bridge watches ~/.magerie/extensions from every App launch, so
// every App teardown in the suite could open that window. Now the block
// holds the timer's shared state, never the timer, and finds it cancelled.

import { describe, test, expect, settle, wallSleep } from "./framework"

/** Wall time: the watch timers fire on the real main queue, which a
 *  clock-pumped wait never lets run. */
const reported = (what: string, done: () => boolean) => settle(what, done, { pump: "wall", budgetMs: 3000 })

/** A fresh, empty folder of the run's own. */
function freshDir(name: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, `fs-watch-teardown-${name}-${Date.now()}`)
    const made = magerie.fs.mkdir(dir, true)
    expect(made.ok, `made ${dir}`).toBe(true)
    return dir
}

describe("a file watcher let go inside its debounce window (#1335)", () => {
    test("let go after an event, before its window ends: nothing fires, nothing crashes; a sibling watcher on the folder still reports", async () => {
        const dir = freshDir("window")
        const late: string[] = []
        const seen: string[] = []
        // The one let go: a long window, so the event is waiting in it.
        const held = magerie.fs.watch(dir, e => { late.push(e.path) }, { debounce: 1500 })
        // The liveness gate: a short window on the same folder proves the
        // event reached the watchers, and that the main queue runs while the
        // test waits.
        const quick = magerie.fs.watch(dir, e => { seen.push(e.path) }, { debounce: 100 })
        try {
            expect(magerie.fs.writeFile(magerie.fs.join(dir, "a.txt"), "a").ok).toBe(true)
            await reported("the short-window watcher reports the write", () => seen.length > 0)
            // The long window holds the same event now; let it go inside it.
            held.unsubscribe()
            // Past where its timer would have fired (1500 ms from the event).
            await wallSleep(1800)
            expect(late, "a watcher let go reports nothing after").toEqual([])
        } finally {
            quick.unsubscribe()
            magerie.fs.deleteRecursive(dir)
        }
    })

    test("several let go inside their windows, one after another, then the folder written again: still nothing from them", async () => {
        const dir = freshDir("many")
        const late: number[] = []
        const seen: string[] = []
        const quick = magerie.fs.watch(dir, e => { seen.push(e.path) }, { debounce: 100 })
        try {
            for (let i = 0; i < 4; i++) {
                const held = magerie.fs.watch(dir, () => { late.push(i) }, { debounce: 600 })
                const before = seen.length
                expect(magerie.fs.writeFile(magerie.fs.join(dir, `f${i}.txt`), String(i)).ok).toBe(true)
                await reported(`the write of f${i} reported`, () => seen.length > before)
                held.unsubscribe()
            }
            await wallSleep(900)
            expect(late, "none of the let-go watchers reports").toEqual([])
        } finally {
            quick.unsubscribe()
            magerie.fs.deleteRecursive(dir)
        }
    })
})
