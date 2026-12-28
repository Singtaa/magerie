// dialogs.ts: the native dialogs a test raises (#922 M22).
//
// Under --test no dialog is shown: the provider answers an alert with its
// default button and an Open or Save panel as cancelled. So an "Export
// failed" alert a user would see passed a test unseen. Now every dialog
// first meets the test's expectations (magerie.dialog._expect, DialogBindings):
// a test that means to raise one says so with expectDialog, and the runner
// checks at every test's end what was raised with no expectation, and what
// was expected and never came.
//
// The runner also takes the list at each test's START: a dialog raised there
// came after the previous test ended (async work outliving its test), and is
// reported against that test, never the one about to run. It fails nothing,
// since that test's result is already counted; the discovery runs on both
// platforms found none.
//
// "native": a window the app showed WITHOUT
// magerie.dialog, which under --test shows none: an NSDocument sheet, a
// system panel (macOS; the provider's watch, AppleForeignWindowWatch). Its
// title is "<sheet|panel|modal|window> <class>[ \"<title>\"]". An unexpected
// one is closed as its Cancel would close it, so it never stands on the
// screen past its test; an app-modal one is aborted at once.

export type DialogKind = "alert" | "open" | "save" | "native"

export interface ExpectedDialog {
    kind: DialogKind
    /** A substring of the dialog's title; omitted matches any title. */
    title?: string
    /** alert: the button index to press; open: the paths; save: the path.
     *  Omitted: answered as any dialog under --test (default button, or
     *  cancelled; on Windows an armed Save As answer). */
    answer?: number | string[] | string
}

export interface DialogReport {
    /** The test it is reported against. */
    test: string
    /** during: raised while the test ran; after: raised after it ended,
     *  before the next test started; unmet: expected, never raised. */
    when: "during" | "after" | "unmet"
    kind: DialogKind
    title: string
    message: string
    /** during: ms after the test started; after: ms after it ended. */
    atMs: number
}

/** The test will raise this dialog; an expectation it never meets fails the
 *  test, as does a dialog it raises with none. */
export function expectDialog(expected: ExpectedDialog): void {
    const ok = magerie.dialog._expect({
        kind: expected.kind,
        titleMatch: expected.title ?? "",
        ...(expected.answer !== undefined ? { answer: expected.answer } : {}),
    })
    if (!ok) throw new Error(`expectDialog: ${JSON.stringify(expected)} is not a dialog expectation (kind alert/open/save/native; answer a number, a string array or a string to match)`)
}

/** "fail" (the suite's policy) fails the test; "report" lists what each
 *  test raised unexpectedly and passes it (the framework's self-tests). */
export type DialogPolicy = "report" | "fail"
let policy: DialogPolicy = "fail"

/** Framework self-tests: switch the policy, get the previous one back. */
export function setDialogPolicy(next: DialogPolicy): DialogPolicy {
    const previous = policy
    policy = next
    return previous
}

const available = () => typeof magerie !== "undefined" && typeof magerie.dialog?._takeUnexpected === "function"

let lastTest: string | null = null
let lastEndMs = 0

/** At a test's start: the dialogs raised since the previous test ended,
 *  reported against it. Returns the start time for testEnded. */
export function dialogsAtTestStart(reports: DialogReport[]): number {
    if (available()) {
        const late = magerie.dialog._takeUnexpected()
        for (const d of late) {
            reports.push({ test: lastTest ?? "(before the first test)", when: "after", kind: d.kind, title: d.title, message: d.message, atMs: Math.round(d.atMs - lastEndMs) })
        }
    }
    return Date.now()
}

/** At a test's end: its unexpected dialogs and unmet expectations, added to
 *  `reports`; the failure message under "fail", else null. */
export function dialogsAtTestEnd(test: string, startMs: number, reports: DialogReport[]): string | null {
    lastTest = test
    lastEndMs = Date.now()
    if (!available()) return null
    const raised = magerie.dialog._takeUnexpected()
    const unmet = magerie.dialog._takeUnmet()
    for (const d of raised) reports.push({ test, when: "during", kind: d.kind, title: d.title, message: d.message, atMs: Math.round(d.atMs - startMs) })
    for (const e of unmet) reports.push({ test, when: "unmet", kind: e.kind, title: e.titleMatch, message: "", atMs: 0 })
    if (policy !== "fail" || (raised.length === 0 && unmet.length === 0)) return null
    const lines = [
        ...raised.map(d => `raised ${describe(d.kind, d.title, d.message)} that no expectDialog named: expectDialog({ kind: "${d.kind}", title: ${JSON.stringify(d.title)} })`),
        ...unmet.map(e => `expected ${kindText(e.kind)}${e.titleMatch ? ` titled ${JSON.stringify(e.titleMatch)}` : ""} that never came`),
    ]
    return lines.join("; ")
}

function kindText(kind: DialogKind): string {
    return kind === "alert" ? "an alert" : kind === "native" ? "a native window" : `a ${kind} dialog`
}

function describe(kind: DialogKind, title: string, message: string): string {
    const what = kindText(kind)
    return `${what} ${JSON.stringify(title)}${message ? ` (${JSON.stringify(message.length > 80 ? message.slice(0, 80) + "..." : message)})` : ""}`
}

/** The run's summary: every report, one line each, up to `limit`. */
export function summarizeDialogs(reports: DialogReport[], limit = 200): string[] {
    if (reports.length === 0) return []
    const count = (w: DialogReport["when"]) => reports.filter(r => r.when === w).length
    const lines = [`Native dialogs no expectDialog named (#922 M22, ${policy === "fail" ? "failing" : "report only"}): ${count("during")} during a test, ${count("after")} after their test ended, ${count("unmet")} expected and never raised`]
    for (const r of reports.slice(0, limit)) {
        const at = r.when === "during" ? `+${r.atMs} ms into the test` : r.when === "after" ? `${r.atMs} ms after it ended` : "never raised"
        lines.push(`  DIALOG ${r.when} ${r.kind} ${JSON.stringify(r.title)}${r.message ? ` ${JSON.stringify(r.message.slice(0, 80))}` : ""} | ${r.test} | ${at}`)
    }
    if (reports.length > limit) lines.push(`  ... and ${reports.length - limit} more`)
    return lines
}
