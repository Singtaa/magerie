// Native dialogs a test raises (#922 M22): expectDialog, the core
// expectation queue in DialogBindings, and the runner's check at every
// test's end. Under --test no dialog is shown; before this an alert a user
// would see passed a test unseen.

import { describe, test, expect, settle, skip, platform, stubNative, runSuiteResults, expectDialog, setDialogPolicy } from "./framework"
import type { TestResult } from "./framework"
import { isWindowsPlatform } from "../src/utils"

function alert(title: string, message = "", defaultButtonIndex = 0): { answer: () => number | undefined } {
    let answered: number | undefined
    magerie.dialog.showAlert({ title, message, buttons: ["OK", "Retry", "Cancel"], defaultButtonIndex }, (i: number) => { answered = i })
    return { answer: () => answered }
}

async function answerOf<T>(read: () => T | undefined, what: string): Promise<T> {
    await settle(what, () => read() !== undefined, { budgetMs: 2000 })
    return read() as T
}

// Runs planted tests through the runner's per-test loop under `policy`, the
// planted FAIL lines kept off the run's log.
async function planted(policy: "report" | "fail", tests: Array<{ name: string; fn: () => void | Promise<void> }>): Promise<{ results: TestResult[]; lines: string[] }> {
    const lines: string[] = []
    const previous = setDialogPolicy(policy)
    const restoreLog = stubNative(console, "log", (...args: unknown[]) => { lines.push(args.map(String).join(" ")) })
    let results: TestResult[] = []
    try { results = await runSuiteResults({ name: "planted dialogs", tests }) } finally { restoreLog(); setDialogPolicy(previous) }
    return { results, lines }
}

describe("native dialogs under --test (#922 M22)", () => {
    test("an expected alert gets the expectation's answer, on a later frame like a click", async () => {
        expectDialog({ kind: "alert", title: "Export", answer: 1 })
        const a = alert("Export failed", "disk full")
        expect(a.answer(), "not answered inside the call").toBe(undefined)
        expect(await answerOf(a.answer, "the alert's answer")).toBe(1)
        expect(magerie.dialog._takeUnexpected()).toEqual([])
        expect(magerie.dialog._takeUnmet()).toEqual([])
    })

    test("an expectation without an answer leaves the answer to the provider (the default button)", async () => {
        expectDialog({ kind: "alert", title: "Replace" })
        const a = alert("Replace the file?", "", 2)
        expect(await answerOf(a.answer, "the alert's answer")).toBe(2)
        expect(magerie.dialog._takeUnexpected()).toEqual([])
    })

    test("Open and Save expectations answer with their paths", async () => {
        expectDialog({ kind: "open", answer: ["/tmp/a.png", "/tmp/b.png"] })
        expectDialog({ kind: "save", title: "Export", answer: "/tmp/out.mp4" })
        let opened: string[] | undefined
        let saved: string | undefined
        magerie.dialog.showOpenDialog({ title: "Import images", multiple: true }, (p: string[]) => { opened = p })
        magerie.dialog.showSaveDialog({ title: "Export video", defaultName: "x.mp4" }, (p: string) => { saved = p })
        expect(await answerOf(() => opened, "the Open answer")).toEqual(["/tmp/a.png", "/tmp/b.png"])
        expect(await answerOf(() => saved, "the Save answer")).toBe("/tmp/out.mp4")
    })

    test("expectations match by kind and title, first fit first; a misfit stays queued", async () => {
        expectDialog({ kind: "alert", title: "Second", answer: 2 })
        expectDialog({ kind: "alert", title: "First", answer: 1 })
        const first = alert("First of two")
        expect(await answerOf(first.answer, "the first alert")).toBe(1)
        expect(magerie.dialog._takeUnmet(), "the alert titled Second was never raised").toEqual([{ kind: "alert", titleMatch: "Second" }])
    })

    test("a dialog no expectation names is recorded, and still answered as before", async () => {
        const a = alert("Export failed", "the codec refused the frame size", 1)
        expect(await answerOf(a.answer, "the alert's answer")).toBe(1)
        const raised = magerie.dialog._takeUnexpected()
        expect(raised.map(d => [d.kind, d.title, d.message])).toEqual([["alert", "Export failed", "the codec refused the frame size"]])
        expect(Math.abs(raised[0].atMs - Date.now()) < 60000, "atMs is Date.now time").toBe(true)
    })

    test("a malformed expectation is refused, not queued", () => {
        expect(() => expectDialog({ kind: "alert", answer: "OK" })).toThrow()
        expect(() => expectDialog({ kind: "nope" as "alert" })).toThrow()
        expect(magerie.dialog._takeUnmet()).toEqual([])
    })

    test("RED: under the fail policy an unexpected alert fails its test, naming the alert", async () => {
        const { results, lines } = await planted("fail", [
            { name: "raises an alert it never expected", fn: () => { alert("Export failed", "disk full") } },
        ])
        expect(results.map(r => r.status)).toEqual(["failed"])
        expect(results[0].error ?? "").toContain("raised an alert \"Export failed\"")
        expect(results[0].error ?? "").toContain("expectDialog({ kind: \"alert\", title: \"Export failed\" })")
        expect(lines.some(l => l.includes("(dialogs)")), "a FAIL line names the dialog check").toBe(true)
    })

    test("RED: under the fail policy an expectation never met fails its test", async () => {
        const { results } = await planted("fail", [
            { name: "expects a save panel that never comes", fn: () => { expectDialog({ kind: "save", title: "Export" }) } },
        ])
        expect(results.map(r => r.status)).toEqual(["failed"])
        expect(results[0].error ?? "").toContain("expected a save dialog titled \"Export\" that never came")
    })

    test("the suite runs under the fail policy", () => {
        const current = setDialogPolicy("fail")
        setDialogPolicy(current)
        expect(current).toBe("fail")
    })

    test("GREEN: a met expectation passes under the fail policy; report only passes either way", async () => {
        const met = await planted("fail", [
            {
                name: "expects and raises", fn: async () => {
                    expectDialog({ kind: "alert", title: "Export", answer: 0 })
                    const a = alert("Export failed")
                    await answerOf(a.answer, "the planted alert")
                },
            },
        ])
        expect(met.results.map(r => r.status)).toEqual(["passed"])
        const reported = await planted("report", [{ name: "raises unexpectedly", fn: () => { alert("Export failed") } }])
        expect(reported.results.map(r => r.status)).toEqual(["passed"])
    })

    test("Windows: an armed Save As answer still reaches a save dialog, expected without an answer or not expected at all", async () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "the armed Save As answer is the Windows document path; the Mac's goes through NSDocument"))
        const read = async (): Promise<string> => {
            let saved: string | undefined
            magerie.dialog.showSaveDialog({ title: "Save As" }, (p: string) => { saved = p })
            return answerOf(() => saved, "the Save answer")
        }
        const path = `${magerie.fs.tempDir}/m22-armed.mage`
        expect(magerie.injectDocumentCommand("answerSave", path), "the Save answer armed").toBe(true)
        expect(await read()).toBe(path)
        expect(magerie.dialog._takeUnexpected().map(d => d.kind), "unexpected, so recorded").toEqual(["save"])

        expect(magerie.injectDocumentCommand("answerSave", path)).toBe(true)
        expectDialog({ kind: "save" })
        expect(await read()).toBe(path)
        expect(magerie.dialog._takeUnexpected()).toEqual([])
    })
})
