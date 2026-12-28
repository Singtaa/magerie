// The magerie command on the user's PATH (Windows install hooks, Steam first
// launch): the planner that decides what the user PATH value becomes
// (src/core/os/CommandPath.h). Pure, so it runs on both platforms; the
// registry read and write around it are WindowsCommandPath.cpp's.
//
// Why: a cold agent's first move is `which magerie`; with the command off
// PATH the default model gave up (docs/design/driving-magerie.md section 6).

import { describe, test, expect } from "./framework"

const BS = String.fromCharCode(92)
const w = (s: string) => s.split("/").join(BS)
const DIR = w("C:/Users/a/AppData/Local/Magerie/current/Resources/bin")
const plan = (op: "add" | "remove", path: string, holders: string[] = [], vars: string[] = [], recorded: string = DIR) =>
    magerie.mcp._commandPathPlanForTests(op, path, DIR, holders, vars, recorded)

describe("command path: an install adds the folder", () => {
    test("appends the folder to the user PATH", () => {
        expect(plan("add", w("C:/Tools;%USERPROFILE%/bin"))).toBe(w("C:/Tools;%USERPROFILE%/bin;") + DIR)
    })

    test("an empty or missing PATH becomes just the folder", () => {
        expect([plan("add", ""), plan("add", "  ")]).toEqual([DIR, DIR])
    })

    test("a trailing ';' leaves no empty entry before ours; inner empties stay", () => {
        expect(plan("add", w("C:/A;;C:/B;"))).toBe(w("C:/A;;C:/B;") + DIR)
    })

    test("already there (any case, either slash, a trailing slash, quoted, or through a %VAR%): no change", () => {
        expect(plan("add", w("C:/Tools;") + DIR.toUpperCase())).toBe(null)
        expect(plan("add", DIR.split(BS).join("/") + "/")).toBe(null)
        expect(plan("add", "\"" + DIR + "\"")).toBe(null)
        expect(plan("add", w("%LOCALAPPDATA%/Magerie/current/Resources/bin"), [], ["LOCALAPPDATA", w("C:/Users/a/AppData/Local")])).toBe(null)
    })

    test("another folder already holds a magerie command (an older install, the person's own): it is left to win", () => {
        expect(plan("add", w("C:/Tools;D:/Magerie/Resources/bin"), [w("D:/Magerie/Resources/bin")])).toBe(null)
        // Liveness: the same PATH with no holder gets the folder.
        expect(plan("add", w("C:/Tools;D:/Magerie/Resources/bin"))).toBe(w("C:/Tools;D:/Magerie/Resources/bin;") + DIR)
    })
})

describe("command path: an uninstall removes only ours", () => {
    test("removes the folder, every other entry stays as written", () => {
        expect(plan("remove", w("C:/Tools;") + DIR + w(";%USERPROFILE%/bin;;C:/Z"))).toBe(w("C:/Tools;%USERPROFILE%/bin;;C:/Z"))
    })

    test("an entry spelt otherwise is not the one the install wrote: it stays (re-review, medium 8)", () => {
        expect(plan("remove", DIR.toLowerCase() + BS + w(";C:/Tools"))).toBe(null)
    })

    test("the person's alias after Magerie's entry stays: the recorded entry goes (re-review, medium 8)", () => {
        const alias = `"${DIR}"`
        expect(plan("remove", DIR + w(";C:/Tools;") + alias)).toBe(w("C:/Tools;") + alias)
    })

    test("a PATH without the folder is left alone, a neighbour that only starts the same included", () => {
        expect(plan("remove", w("C:/Tools;") + DIR + "2")).toBe(null)
        expect(plan("remove", "")).toBe(null)
    })

    test("an entry the install did not add is the person's: it stays (Codex review medium 8)", () => {
        // The person put the folder on PATH before the install, which then
        // skipped it and recorded nothing.
        const theirs = w("C:/Tools;") + DIR
        expect(plan("add", theirs)).toBe(null)
        expect(plan("remove", theirs, [], [], "")).toBe(null)
        // Liveness: the install's own record takes the same entry away.
        expect(plan("remove", theirs)).toBe(w("C:/Tools"))
    })

    test("two exact copies of the recorded entry: which is Magerie's cannot be told, so both stay (medium 8, round 3)", () => {
        // The install appends only where no copy stands, so one copy is
        // what it leaves; a second is the person's, before or after it.
        expect(plan("remove", DIR + w(";C:/Tools;") + DIR)).toBe(null)
        expect(plan("remove", w("C:/X;") + DIR + w(";C:/Y;") + DIR)).toBe(null)
        // Liveness: one copy goes.
        expect(plan("remove", w("C:/X;") + DIR + w(";C:/Y"))).toBe(w("C:/X;C:/Y"))
    })

    test("add then remove gives the PATH back", () => {
        const before = w("C:/Tools;%USERPROFILE%/bin")
        expect(plan("remove", plan("add", before)!)).toBe(before)
    })
})

// The whole edit (read, plan, write, the record), over strings in place of
// the registry: the re-review's medium 8.
describe("command path: the edit keeps what someone else wrote, and the record", () => {
    const edit = (op: "add" | "remove", path: string, dir: string, record: string, race?: string, recordRace?: string) =>
        magerie.mcp._commandPathEditForTests(op, path, dir, record, race, recordRace)
    const NEW = w("C:/New")

    test("an install records the entry it appended; the uninstall takes it and clears the record", () => {
        const added = edit("add", w("C:/Tools"), DIR, "")
        expect(added).toEqual({ ok: true, path: w("C:/Tools;") + DIR, record: DIR })
        expect(edit("remove", added.path, DIR, added.record)).toEqual({ ok: true, path: w("C:/Tools"), record: "" })
    })

    test("a PATH edit landing after the uninstall reads it is kept", () => {
        const r = edit("remove", w("C:/Tools;") + DIR, DIR, DIR, w("C:/Tools;") + DIR + ";" + NEW)
        expect(r).toEqual({ ok: true, path: w("C:/Tools;") + NEW, record: "" })
    })

    test("a PATH edit landing after the install reads it is kept", () => {
        const r = edit("add", w("C:/Tools"), DIR, "", w("C:/Tools;") + NEW)
        expect(r).toEqual({ ok: true, path: w("C:/Tools;") + NEW + ";" + DIR, record: DIR })
    })

    test("a record another install saves while the uninstall works stays (medium 8, round 3)", () => {
        const other = w("C:/Other/Resources/bin")
        const r = edit("remove", w("C:/Tools;") + DIR, DIR, DIR, undefined, other)
        // Liveness: the entry went.
        expect(r.path).toBe(w("C:/Tools"))
        expect(r.record).toBe(other)
    })

    test("an uninstall of another folder keeps this one's record", () => {
        const other = w("C:/Other/Resources/bin")
        const r = edit("remove", w("C:/Tools;") + DIR, other, DIR)
        expect(r).toEqual({ ok: true, path: w("C:/Tools;") + DIR, record: DIR })
    })
})
