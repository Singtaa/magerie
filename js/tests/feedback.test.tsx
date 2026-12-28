// Send feedback (docs/design/feedback-tool.md). The redaction a report's log
// lines go through, on the line shapes Magerie's log really writes; and the
// card end to end: an agent's `feedback` call over the native request path
// puts it up, the agent's own click on Send is refused, the person's sends
// exactly what the card shows, Don't Send sends nothing, a slow answer hands
// back a ticket, and a headless Magerie refuses. And the magerie shell verb on
// both launchers.

import React, { useRef } from "react"
import type { MutableRefObject } from "react"
import { View } from "magerie-react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, withAppProviders, flushAll, click, elementExists, getText, expectElement, auditLayout } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec } from "./terminal-cli-harness"
import { redactLine, redactLog } from "../src/feedback"
import { _setFeedbackPostForTests, _setFeedbackLiveForTests } from "../src/feedback/testing"
import { FEEDBACK_LIVE, registerFeedbackCommand } from "../src/feedback"
import { TitleBar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { CommandRegistry, registerAppCommands, CMD } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import type { FeedbackDesk, FeedbackReport } from "../src/feedback"
import { FeedbackBridge, personDraft } from "../src/app"
import { createMCPContext, createMCPServer, createTransportHandler, getAllTools, BOARD_INSTRUCTIONS } from "../src/mcp"
import { _setFeedbackWaitForTests, _setFeedbackClockForTests } from "../src/mcp/testing"
import type { MCPAppRefs, MCPServer } from "../src/mcp"
import { SettingsProvider } from "../src/settings"
import { NotificationArea, NotificationProvider } from "../src/notifications"

const MAC_HOME = "/Users/ada"
const WIN_HOME = "C:\\Users\\Ada"

describe("feedback: log lines are redacted before the card shows them", () => {
    test("a path keeps its last part; under the home folder the folders go too", () => {
        expect(redactLine("#41 22:52:54.146Z stderr ScriptLoader: Loaded bundle from /Users/ada/Projects/magerie/js/dist/test-bundle-0-4.js", MAC_HOME))
            .toBe("#41 22:52:54.146Z stderr ScriptLoader: Loaded bundle from ~/…/test-bundle-0-4.js")
        expect(redactLine("#42 22:52:55.002Z stderr [video] thumbnail failed for /Users/ada/Projects/x/build/test-output/scratch-folders/recipe-video-press-14/footage.mp4: Cannot Open", MAC_HOME))
            .toBe("#42 22:52:55.002Z stderr [video] thumbnail failed for ~/…/footage.mp4: Cannot Open")
        expect(redactLine("#16 10:01:02.003Z console [doc] saved /Users/ada/castle.mage", MAC_HOME)).toBe("#16 10:01:02.003Z console [doc] saved ~/castle.mage")
        expect(redactLine("#15 10:01:02.003Z console [cwd] /Users/ada", MAC_HOME)).toBe("#15 10:01:02.003Z console [cwd] ~")
        expect(redactLine("#14 10:01:02.003Z console [doc] opened /Volumes/Work/boards/castle.mage (2 MB)", MAC_HOME)).toBe("#14 10:01:02.003Z console [doc] opened <path>/castle.mage (2 MB)")
    })

    test("under a known root a folder may hold spaces; two paths on a line redact more, never less", () => {
        expect(redactLine("#21 10:01:02.003Z console [doc] opened /Users/ada/Private Folder/castle.mage", MAC_HOME)).toBe("#21 10:01:02.003Z console [doc] opened ~/…/castle.mage")
        expect(redactLine("#22 10:01:02.003Z console [doc] opened /Volumes/My Work/boards 2026/castle.mage (2 MB)", MAC_HOME)).toBe("#22 10:01:02.003Z console [doc] opened <path>/castle.mage (2 MB)")
        expect(redactLine("#23 10:01:02.003Z stderr saved C:\\Users\\ada\\My Documents\\Art Work\\castle.mage, ok", WIN_HOME)).toBe("#23 10:01:02.003Z stderr saved ~/…/castle.mage, ok")
        expect(redactLine("#24 10:01:02.003Z console copy /Users/ada/a.txt to /Users/ada/b.txt", MAC_HOME)).toBe("#24 10:01:02.003Z console copy ~/…/b.txt")
        expect(redactLine("#25 10:01:02.003Z console /usr/local/lib/libfoo.dylib loaded", MAC_HOME)).toBe("#25 10:01:02.003Z console <path>/libfoo.dylib loaded")
    })

    test("a Windows path, its home spelled in another case", () => {
        expect(redactLine("#7 10:01:02.003Z stderr [session] log C:\\Users\\ada\\AppData\\Local\\Magerie\\session\\logs\\4242.log", WIN_HOME))
            .toBe("#7 10:01:02.003Z stderr [session] log ~/…/4242.log")
        expect(redactLine("#8 10:01:02.003Z stderr opened D:\\Art\\clients\\castle.mage", WIN_HOME)).toBe("#8 10:01:02.003Z stderr opened <path>/castle.mage")
    })

    test("URLs: this machine and ours keep their host, any other goes; emails go", () => {
        expect(redactLine("#1 08:35:10.801Z console MCP server started on http://127.0.0.1:7970/mcp", MAC_HOME)).toBe("#1 08:35:10.801Z console MCP server started on http://127.0.0.1:7970/…")
        expect(redactLine("#10 10:01:02.003Z console [license] POST https://api.magerie.com/v1/license/activate ok", MAC_HOME)).toBe("#10 10:01:02.003Z console [license] POST https://api.magerie.com/… ok")
        expect(redactLine("#9 10:01:02.003Z console [share] GET https://cdn.example.net/s/abc?sig=xyz failed 403", MAC_HOME)).toBe("#9 10:01:02.003Z console [share] GET <url> failed 403")
        expect(redactLine("#11 10:01:02.003Z console [license] activated for ada.lovelace@example.com", MAC_HOME)).toBe("#11 10:01:02.003Z console [license] activated for <email>")
    })

    test("anything shaped like a credential goes", () => {
        expect(redactLine("#12 10:01:02.003Z console [http] Authorization: Bearer sk-abcdef1234567890XYZ", MAC_HOME)).toBe("#12 10:01:02.003Z console [http] Authorization: Bearer <redacted>")
        expect(redactLine("#13 10:01:02.003Z console [addons] token=3f9a8b7c6d5e4f3a2b1c retry", MAC_HOME)).toBe("#13 10:01:02.003Z console [addons] token=<redacted> retry")
        expect(redactLine("#18 10:01:02.003Z console [addons] sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 ok", MAC_HOME)).toBe("#18 10:01:02.003Z console [addons] sha256 <redacted> ok")
        expect(redactLine("#19 10:01:02.003Z console [r2] key aGVsbG8gd29ybGQgdGhpcyBpcyBhIHNlY3JldCBrZXkxMjM0NQ== done", MAC_HOME)).toBe("#19 10:01:02.003Z console [r2] key <redacted> done")
    })

    test("ordinary lines pass untouched", () => {
        const lines = [
            "#88 08:36:06.870Z tool ui_element error 1 ms: ui_element: no element with testID \"context-menu-item-1-label\". Similar testIDs: context-menu, context-menu-item-2",
            "#3 08:35:10.814Z console     61ms (+  0ms)  module-init-complete",
            "#17 10:01:02.003Z console ratio 3/4 at 50%, crop 1/2",
            "#20 08:35:10.834Z stderr [headless] board 1600x1000 at 2.0x, no window",
        ]
        for (const l of lines) expect(redactLine(l, MAC_HOME)).toBe(l)
    })

    test("redactLog keeps the newest lines, each capped at the api's 500 characters", () => {
        const lines = Array.from({ length: 250 }, (_, i) => `#${i} 10:00:00.000Z console line ${i}`)
        lines[249] = `#249 10:00:00.000Z console ${"x".repeat(900)}`
        const out = redactLog(lines, MAC_HOME)
        expect(out.length).toBe(200)
        expect(out[0]).toBe("#50 10:00:00.000Z console line 50")
        expect(out[199].length).toBe(500)
        expect(out[199].endsWith("…")).toBe(true)
    })

    // A review of the redactor: file URLs, forward-slash
    // drive paths, a folder at a path's end, and quoted or cookie secrets.
    test("a file URL, a forward-slash drive path and a folder at the end keep no folder name", () => {
        expect(redactLine("#30 10:01:02.003Z console [doc] opened file:///Users/ada/Private%20Folder/draft.mage", MAC_HOME)).toBe("#30 10:01:02.003Z console [doc] opened ~/…/draft.mage")
        expect(redactLine("#31 10:01:02.003Z console [doc] opened file://localhost/Volumes/My%20Work/draft.mage ok", MAC_HOME)).toBe("#31 10:01:02.003Z console [doc] opened <path>/draft.mage ok")
        expect(redactLine("#32 10:01:02.003Z stderr opened file:///C:/Users/ada/Private%20Folder/draft.mage", WIN_HOME)).toBe("#32 10:01:02.003Z stderr opened ~/…/draft.mage")
        expect(redactLine("#33 10:01:02.003Z stderr opened C:/Users/ada/Private Folder/draft.mage", WIN_HOME)).toBe("#33 10:01:02.003Z stderr opened ~/…/draft.mage")
        expect(redactLine("#34 10:01:02.003Z console [cwd] /Users/ada/Private Folder", MAC_HOME)).toBe("#34 10:01:02.003Z console [cwd] ~/…")
        expect(redactLine("#35 10:01:02.003Z console [cwd] /Users/ada/Projects", MAC_HOME)).toBe("#35 10:01:02.003Z console [cwd] ~/…")
        expect(redactLine("#36 10:01:02.003Z stderr share \\\\server\\home\\Users\\ada\\", WIN_HOME)).toBe("#36 10:01:02.003Z stderr share <path>")
        expect(redactLine("#37 10:01:02.003Z console [doc] opened /Users/ada/Private Folder/my draft.mage (2 MB)", MAC_HOME)).toBe("#37 10:01:02.003Z console [doc] opened ~/… (2 MB)")
        expect(redactLine("#38 10:01:02.003Z console [cwd] /Users/ada/Projects opened castle.mage", MAC_HOME)).toBe("#38 10:01:02.003Z console [cwd] ~/…")
        expect(redactLine("#39 10:01:02.003Z console [doc] opened file:///Users/ada/Private%20Folder/my%20draft.mage", MAC_HOME)).toBe("#39 10:01:02.003Z console [doc] opened ~/…/my draft.mage")
    })

    test("a cookie, a quoted password of several words and a quoted email go", () => {
        expect(redactLine("#40 10:01:02.003Z console [http] Cookie: sessionid=k2Jd9; theme=dark", MAC_HOME)).toBe("#40 10:01:02.003Z console [http] Cookie: <redacted>")
        expect(redactLine("#41 10:01:02.003Z console [http] Set-Cookie: sid=abc123; Path=/; HttpOnly", MAC_HOME)).toBe("#41 10:01:02.003Z console [http] Set-Cookie: <redacted>")
        expect(redactLine("#42 10:01:02.003Z console [addons] sessionid=k2Jd9x retry", MAC_HOME)).toBe("#42 10:01:02.003Z console [addons] sessionid=<redacted> retry")
        expect(redactLine("#43 10:01:02.003Z console [cfg] password: \"correct horse battery staple\" set", MAC_HOME)).toBe("#43 10:01:02.003Z console [cfg] password: \"<redacted>\" set")
        expect(redactLine("#44 10:01:02.003Z console [cfg] {\"secret\":\"two words\",\"n\":1}", MAC_HOME)).toBe("#44 10:01:02.003Z console [cfg] {\"secret\":\"<redacted>\",\"n\":1}")
        expect(redactLine("#45 10:01:02.003Z console [license] activated for \"ada lovelace\"@example.com", MAC_HOME)).toBe("#45 10:01:02.003Z console [license] activated for <email>")
    })
})

const PORT = TEST_PORTS.feedbackCard
const SESSION = "feedback-test-session"
// The session the next initialize mints, and the one post() speaks as.
let mintSid = SESSION
let sid = SESSION
const REFERENCE = "FB-7K3M9QX2"

let deskRef: MutableRefObject<FeedbackDesk | null> = { current: null }
let headless = false
let posted: FeedbackReport[] = []

function Harness() {
    const ref = useRef<FeedbackDesk | null>(null)
    deskRef = ref
    return (
        <SettingsProvider>
            <NotificationProvider>
                <View testID="feedback-root" style={{ width: 1200, height: 760 }}>
                    <FeedbackBridge deskRef={ref} />
                    <NotificationArea />
                </View>
            </NotificationProvider>
        </SettingsProvider>
    )
}

function mountCard(): MCPServer {
    mountTestHarness(withAppProviders(<Harness />))
    flushAll()
    const refs: MCPAppRefs = {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "feedback.mage",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        isHeadless: () => headless,
        feedback: () => deskRef.current,
    }
    return createMCPServer(createMCPContext(refs))
}

/** POST one JSON-RPC message to the native server as the test agent's session. */
async function post(message: unknown): Promise<{ status: number; body: string }> {
    let got: { status: number; body: string } | null = null
    magerie.http.request({
        url: `http://127.0.0.1:${PORT}/mcp`, method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Session-Id": sid },
        body: JSON.stringify(message), timeoutSeconds: 20,
    }, r => { got = { status: r.status, body: r.body ?? "" } })
    const start = Date.now()
    while (!got && Date.now() - start < 22000) {
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
    if (!got) throw new Error("no answer from the native server")
    return got
}

interface Answer {
    isError?: boolean
    text: string
    structured: Record<string, unknown>
}

let nextId = 10
async function call(name: string, args: Record<string, unknown>): Promise<Answer> {
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } })
    expect(res.status).toBe(200)
    const out = JSON.parse(res.body) as { result: { content: Array<{ text: string }>; isError?: boolean; structuredContent?: Record<string, unknown> } }
    return { isError: out.result.isError, text: out.result.content[0]?.text ?? "", structured: out.result.structuredContent ?? {} }
}

async function until(what: string, ok: () => boolean): Promise<void> {
    const start = Date.now()
    while (!ok()) {
        if (Date.now() - start > 10000) throw new Error(`timed out waiting for ${what}`)
        flushAll()
        await new Promise(r => setTimeout(r, 16))
    }
}

/** A new agent session: an initialize that mints `session`, which post() then speaks as. */
async function initialize(session: string, clientInfo: { name: string; version: string } = { name: "test-agent", version: "9.1" }): Promise<void> {
    mintSid = session
    sid = session
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo } })
    expect(init.status).toBe(200)
}

async function startServer(clientInfo?: { name: string; version: string }): Promise<void> {
    const server = mountCard()
    expect(magerie.mcp.startServer(PORT, createTransportHandler(server, { sessionIdFactory: () => mintSid }))).toBe(true)
    await initialize(SESSION, clientInfo)
}

const DRAFT = { kind: "bug", title: "Blur radius slider jumps", body: "Dragging the radius slider on a Blur node jumps from 5 to 40 at once." }

describe("feedback: an agent drafts it, only the person sends", () => {
    let clock = 1_000_000
    beforeEach(() => {
        // The card is built ahead of the api route: these run it as live.
        _setFeedbackLiveForTests(true)
        headless = false
        posted = []
        clock = 1_000_000
        _setFeedbackClockForTests(() => clock)
        _setFeedbackPostForTests((_url, body, done) => {
            posted.push(JSON.parse(body) as FeedbackReport)
            done({ ok: true, status: 201, body: JSON.stringify({ reference: REFERENCE }) })
        })
    })
    afterEach(() => {
        magerie.mcp.stopServer()
        _setFeedbackPostForTests(null)
        _setFeedbackWaitForTests(null)
        _setFeedbackClockForTests(null)
        _setFeedbackLiveForTests(null)
    })

    test("the card shows the draft, folds the detail, refuses the agent's click on Send and sends the person's", async () => {
        await startServer()
        // A line under the home folder, so the log the card offers has one to redact.
        console.log(`[feedback-test] opened ${magerie.fs.homeDir}/Private Folder/castle.mage`)
        const answered = call("feedback", DRAFT)
        await until("the card", () => elementExists("feedback-card"))

        expectElement("feedback-card-title").toBeVisible()
        expectElement("feedback-card-title").toMeetWCAG("AA")
        expectElement("feedback-card-title").toBeInsideOf("feedback-card")
        expect(getText("feedback-card-title")).toBe("Send feedback to Magerie?")
        expect(getText("feedback-card-from")).toBe("Your agent wrote this bug report. Nothing is sent until you press Send.")
        expectElement("feedback-card-from").toBeVisible()
        expectElement("feedback-card-from").toMeetWCAG("AA")
        expectElement("feedback-card-from").toBeInsideOf("feedback-card")
        expectElement("feedback-send-label").toBeVisible()
        expectElement("feedback-send-label").toMeetWCAG("AA")
        expectElement("feedback-cancel-label").toBeVisible()
        expectElement("feedback-cancel-label").toMeetWCAG("AA")
        expectElement("feedback-receive-label").toBeVisible()
        expectElement("feedback-receive-label").toMeetWCAG("AA")
        expectElement("feedback-receive-label").toBeInsideOf("feedback-card")
        expectElement("feedback-send").toBeInsideOf("feedback-card")
        expect(auditLayout("feedback-card").filter(i => i.severity === "error")).toHaveLength(0)

        // Folded: one row. Open it: the version, the agent, the log row.
        expect(elementExists("feedback-receive-detail")).toBe(false)
        expect(click("feedback-receive")).toBe(true)
        expectElement("feedback-receive-detail").toBeVisible()
        expectElement("feedback-receive-detail").toBeInsideOf("feedback-card")
        expect(getText("feedback-receive-agent")).toBe("Agent: test-agent 9.1")
        expectElement("feedback-receive-app").toBeVisible()
        expectElement("feedback-receive-app").toMeetWCAG("AA")
        expectElement("feedback-receive-never").toBeVisible()
        expectElement("feedback-receive-never").toMeetWCAG("AA")
        expectElement("feedback-receive-never").toBeInsideOf("feedback-card")
        expect(auditLayout("feedback-card").filter(i => i.severity === "error")).toHaveLength(0)

        // The agent presses Send itself: refused, nothing posted.
        const agentClick = await call("ui_click", { testId: "feedback-send" })
        expect(agentClick.isError).toBe(undefined)
        expect(getText("feedback-card-error")).toBe("Only you can press Send.")
        expect(posted.length).toBe(0)
        expect(elementExists("confirm-dialog")).toBe(false)

        // The person presses it.
        const beforeSend = Date.now()
        expect(click("feedback-send")).toBe(true)
        const afterSend = Date.now()
        const done = await answered
        expect(done.structured).toEqual({ status: "sent", reference: REFERENCE })
        // Give the agent words to relay the person's action and the reference.
        expect(done.text).toBe(`The person pressed Send. Tell them, "You pressed Send, and your report went to the Magerie team. Your reference is ${REFERENCE}."`)
        expect(posted.length).toBe(1)
        const report = posted[0]
        expect({ kind: report.kind, title: report.title, body: report.body, client: report.client, appVersion: report.appVersion, osVersion: report.osVersion })
            .toEqual({ kind: "bug", title: DRAFT.title, body: DRAFT.body, client: "test-agent 9.1", appVersion: magerie.version, osVersion: magerie.osVersion })
        // The log went (a bug ticks it), redacted: the home folder never leaves.
        const logs = report.logs ?? []
        expect(logs.some(l => l.includes("[feedback-test] opened ~/…/castle.mage"))).toBe(true)
        expect(JSON.stringify(report).includes(magerie.fs.homeDir)).toBe(false)
        flushAll()
        expect(elementExists("feedback-card")).toBe(false)
        expect(getText("confirm-dialog-title")).toBe("Sent by you")
        for (const id of ["confirm-dialog-title", "confirm-dialog-message", "confirm-dialog-confirm-label"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toMeetWCAG("AA")
            expectElement(id).toBeInsideOf("confirm-dialog")
        }
        expect(getText("confirm-dialog-confirm-label")).toBe("Done")
        expect([beforeSend, afterSend].map(at => `${new Date(at).toLocaleString()}\nReference ${REFERENCE}`))
            .toContain(getText("confirm-dialog-message"))
        expect(auditLayout("confirm-dialog").filter(i => i.severity === "error")).toHaveLength(0)

        expect((await call("ui_click", { testId: "confirm-dialog-confirm" })).isError).toBe(undefined)
        expectElement("confirm-dialog-title").toBeVisible()
        expect((await call("feedback", DRAFT)).text).toBe("A feedback card is already open. Nothing was sent.")
        expect(click("confirm-dialog-confirm")).toBe(true)
        expect(elementExists("confirm-dialog")).toBe(false)
    })

    // The review: an agent's event posted to the OS queue
    // (ui_pointer os, ui_wheel os, ui_os_key) runs after its request has
    // returned, and was taken for a person's. It stays the agent's.
    test("the agent's press on Send through the OS queue is refused too", async () => {
        await startServer()
        const answered = call("feedback", DRAFT)
        await until("the card", () => elementExists("feedback-card"))
        const at = /center (\d+),(\d+)/.exec((await call("ui_element", { testId: "feedback-send" })).text)
        expect(at !== null).toBe(true)
        const [x, y] = [Number(at![1]), Number(at![2])]
        expect((await call("ui_pointer", { type: "down", x, y, os: true })).isError).toBe(undefined)
        expect((await call("ui_pointer", { type: "up", x, y, os: true })).isError).toBe(undefined)
        await until("the posted press to land", () => !elementExists("feedback-card") || elementExists("feedback-card-error"))
        expect(posted.length).toBe(0)
        expect(getText("feedback-card-error")).toBe("Only you can press Send.")

        // Liveness: the person's press on the same spot sends.
        expect(click("feedback-send")).toBe(true)
        expect((await answered).structured).toEqual({ status: "sent", reference: REFERENCE })
        expect(posted.length).toBe(1)
    })

    test("Don't Send sends nothing and tells the agent", async () => {
        await startServer()
        const answered = call("feedback", { ...DRAFT, kind: "suggestion" })
        await until("the card", () => elementExists("feedback-card"))
        expect(getText("feedback-card-from")).toBe("Your agent wrote this suggestion. Nothing is sent until you press Send.")
        expect(click("feedback-cancel")).toBe(true)
        const done = await answered
        expect(done.structured).toEqual({ status: "declined" })
        expect(done.text).toBe("The person chose Don't Send: nothing was sent and nothing was kept. Tell them so, and don't offer it again unless they bring it up.")
        expect(posted.length).toBe(0)
        expect(elementExists("feedback-card")).toBe(false)
    })

    test("after Don't Send, the same agent session opens no card for ten minutes; another session can", async () => {
        await startServer()
        const answered = call("feedback", DRAFT)
        await until("the card", () => elementExists("feedback-card"))
        expect(click("feedback-cancel")).toBe(true)
        expect((await answered).structured).toEqual({ status: "declined" })

        // At once, and nine minutes on: refused, no card. (A card that did
        // go up would answer waiting at once, not hold the call.)
        _setFeedbackWaitForTests(300)
        const again = await call("feedback", DRAFT)
        expect(again.isError).toBe(true)
        expect(again.text).toBe("The person chose Don't Send a moment ago. Nothing was sent; don't offer another report for now. They can still use Send Feedback… in the app's … menu.")
        expect(elementExists("feedback-card")).toBe(false)
        clock += 9 * 60_000
        expect((await call("feedback", DRAFT)).isError).toBe(true)
        expect(elementExists("feedback-card")).toBe(false)
        _setFeedbackWaitForTests(null)

        // Another agent session is not held back by this one's decline.
        await initialize("feedback-test-other")
        const other = call("feedback", DRAFT)
        await until("the other session's card", () => elementExists("feedback-card"))
        expect(click("feedback-cancel")).toBe(true)
        expect((await other).structured).toEqual({ status: "declined" })

        // Ten minutes after its decline, the first session may ask again.
        sid = SESSION
        clock += 60_000
        const later = call("feedback", DRAFT)
        await until("the card after the cooldown", () => elementExists("feedback-card"))
        expect(click("feedback-cancel")).toBe(true)
        expect((await later).structured).toEqual({ status: "declined" })
    })

    test("the card names the agent with any email in its name removed, and sends the same", async () => {
        await startServer({ name: "ada.lovelace@example.com's agent", version: "1.0" })
        const answered = call("feedback", DRAFT)
        await until("the card", () => elementExists("feedback-card"))
        expect(click("feedback-receive")).toBe(true)
        expect(getText("feedback-receive-agent")).toBe("Agent: <email>'s agent 1.0")
        expect(click("feedback-send")).toBe(true)
        expect((await answered).structured.status).toBe("sent")
        expect(posted.length).toBe(1)
        expect(posted[0].client).toBe("<email>'s agent 1.0")
    })

    test("a slow answer hands back a ticket, and the ticket waits for it", async () => {
        _setFeedbackWaitForTests(300)
        await startServer()
        const first = await call("feedback", DRAFT)
        expect(first.structured.status).toBe("waiting")
        const ticket = first.structured.ticket as string
        expect(typeof ticket).toBe("string")
        // The card stays up for the person.
        expect(elementExists("feedback-card")).toBe(true)
        // A second report while it is up is refused, not stacked.
        const second = await call("feedback", DRAFT)
        expect(second.isError).toBe(true)
        expect(second.text).toBe("A feedback card is already open. Nothing was sent.")

        _setFeedbackWaitForTests(10000)
        const waited = call("feedback", { ticket })
        await new Promise(r => setTimeout(r, 100))
        expect(click("feedback-send")).toBe(true)
        expect((await waited).structured).toEqual({ status: "sent", reference: REFERENCE })
        expect(posted.length).toBe(1)
    })

    test("the person's own card: no agent line, no question, Send waits for a title and text", async () => {
        await startServer()
        const asked = deskRef.current?.ask(personDraft())
        expect(asked instanceof Promise).toBe(true)
        flushAll()
        expect(getText("feedback-card-title")).toBe("Send feedback to Magerie")
        expect(elementExists("feedback-card-from")).toBe(false)
        expect(click("feedback-send")).toBe(true)
        expect(elementExists("feedback-card")).toBe(true)
        expect(posted.length).toBe(0)
        expect(click("feedback-cancel")).toBe(true)
        expect(await asked).toEqual({ status: "declined" })
    })

    test("a headless Magerie puts up no card", async () => {
        headless = true
        await startServer()
        const res = await call("feedback", DRAFT)
        expect(res.isError).toBe(true)
        expect(res.text.includes("headless")).toBe(true)
        // Liveness: the desk is there; headless alone refused.
        expect(deskRef.current !== null).toBe(true)
        expect(elementExists("feedback-card")).toBe(false)
    })

    test("five agent cards an hour, sent or not, then no card goes up", async () => {
        await startServer()
        // Three sent, two left waiting and then answered: five cards shown.
        for (let i = 0; i < 3; i++) {
            const answered = call("feedback", DRAFT)
            await until("the card", () => elementExists("feedback-card"))
            expect(click("feedback-send")).toBe(true)
            expect((await answered).structured.status).toBe("sent")
            flushAll()
            expect(click("confirm-dialog-confirm")).toBe(true)
        }
        for (let i = 0; i < 2; i++) {
            await initialize(`feedback-test-cap-${i}`)
            const answered = call("feedback", DRAFT)
            await until("the card", () => elementExists("feedback-card"))
            expect(click("feedback-cancel")).toBe(true)
            expect((await answered).structured.status).toBe("declined")
        }
        await initialize("feedback-test-cap-last")
        _setFeedbackWaitForTests(300)
        const refused = await call("feedback", DRAFT)
        expect(refused.isError).toBe(true)
        expect(refused.text).toBe("Five feedback cards went up in the last hour. Nothing was sent; try again later. The person can still use Send Feedback… in the app's … menu.")
        expect(elementExists("feedback-card")).toBe(false)
        expect(posted.length).toBe(3)
        _setFeedbackWaitForTests(null)

        // An hour after the first, one more may go up.
        clock += 3600_000 + 1
        const answered = call("feedback", DRAFT)
        await until("the card an hour on", () => elementExists("feedback-card"))
        expect(click("feedback-cancel")).toBe(true)
        expect((await answered).structured.status).toBe("declined")
    })
})

// `magerie feedback` on both launchers: what each form sends over /cli, and
// the usage errors that send nothing. The card behind the tool is the suite
// above; this pins the shell side, in a real Terminal node shell against the
// native loopback server, like the other terminal-cli suites.
describeIf(AVAILABLE, "feedback: the magerie shell verb sends the feedback tool's arguments", () => {
    test("each form sends its arguments; a bad kind or a missing text is exit 2 and sends nothing", { timeout: 90000 }, async () => {
        const mcp = mcpOf()!
        const sent: string[] = []
        expect(mcp.startServer(TEST_PORTS.feedbackCli, (req) => {
            if (req.path.startsWith("/cli")) sent.push(req.body ?? "")
            return { status: 200, contentType: "text/plain", body: "FEEDBACK-CLI-OK" }
        })).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer FEEDBACK-CLI-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer FEEDBACK-CLI-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const url = `http://127.0.0.1:${TEST_PORTS.feedbackCli}/mcp`
        const command = (args: string, tag: string, stdin = "") => WINDOWS
            ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; ${stdin ? `'${stdin}' | ` : ""}& '${cli}' feedback ${args}; echo "${tag}=$LASTEXITCODE"`
            : `${stdin ? `printf '${stdin}' | ` : ""}MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${cli} feedback ${args}; echo ${tag}=$?`
        const call = (i: number) => JSON.parse(sent[i]) as { op: string; tool: string; args: Record<string, unknown> }
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            const go = async (args: string, tag: string, stdin = "") => {
                await run(id, command(args, tag, stdin), new RegExp(`(^|\\n)${tag}=\\d+`, "m"), `feedback ${tag}`)
                return Number(new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))![2])
            }

            expect(await go("bug 'Blur slider jumps to 0' 'Drag it: it snaps back'", "fbbug")).toBe(0)
            expect(screen(id).includes("FEEDBACK-CLI-OK")).toBe(true)
            expect(sent.length).toBe(1)
            expect(call(0).op).toBe("call")
            expect(call(0).tool).toBe("feedback")
            expect(call(0).args).toEqual({ kind: "bug", title: "Blur slider jumps to 0", body: "Drag it: it snaps back" })

            expect(await go("feature 'Ruler guides' 'Snap to a guide' --no-logs", "fbfeat")).toBe(0)
            expect(call(1).args).toEqual({ kind: "feature", title: "Ruler guides", body: "Snap to a guide", includeLogs: false })

            expect(await go("suggestion 'From a pipe' -", "fbpipe", "Text from stdin")).toBe(0)
            expect(call(2).args.kind).toBe("suggestion")
            expect(String(call(2).args.body).trim()).toBe("Text from stdin")

            expect(await go("--ticket fb-3", "fbticket")).toBe(0)
            expect(call(3).args).toEqual({ ticket: "fb-3" })

            // Usage errors: exit 2, and nothing reaches the app.
            expect(await go("praise 'Nice' 'Very'", "fbkind")).toBe(2)
            expect(await go("bug 'Only a title'", "fbnotext")).toBe(2)
            expect(await go("bug 'T' 'B' --verbose", "fbflag")).toBe(2)
            expect(sent.length).toBe(4)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })
})

// Send Feedback stays dark until its api route is live (feedback/live.ts): with
// FEEDBACK_LIVE off a person finds no menu item and no command, and an agent is
// offered no feedback tool, so nobody writes a report the server answers with
// "Not found" (0.1.35). The flip commit turns it on beside the
// website's flag.
describe("feedback: dark until it goes live", () => {
    afterEach(() => _setFeedbackLiveForTests(null))

    function MenuHarness() {
        return (
            <SettingsProvider>
                <ThemeProvider>
                    <View testID="feedback-menu-root" style={{ width: 1200, height: 600 }}>
                        <TitleBar documentName="Test" isDirty={false} onAction={() => {}} recentDocuments={[]} />
                    </View>
                </ThemeProvider>
            </SettingsProvider>
        )
    }

    test("this build ships it off", () => {
        expect(FEEDBACK_LIVE).toBe(false)
    })

    test("off, the … menu lists Settings and no Send Feedback…; on, Send Feedback… is there", () => {
        registerUiIcons()
        registerAppIcons()
        _setFeedbackLiveForTests(false)
        mountTestHarness(<MenuHarness />)
        click("titlebar-menu-button")
        expectElement("titlebar-menu-item-settings").toBeVisible()
        expect(elementExists("titlebar-menu-item-feedback")).toBe(false)

        _setFeedbackLiveForTests(true)
        mountTestHarness(<MenuHarness />)
        click("titlebar-menu-button")
        expectElement("titlebar-menu-item-feedback").toBeVisible()
    })

    test("off, the Omni menu has no Send Feedback… command; on, it has", () => {
        _setFeedbackLiveForTests(false)
        const off = new CommandRegistry<AppCommandContext>()
        registerAppCommands(off)
        registerFeedbackCommand(off)
        expect(off.has(CMD.OPEN_SETTINGS)).toBe(true)
        expect(off.has(CMD.SEND_FEEDBACK)).toBe(false)

        _setFeedbackLiveForTests(true)
        const on = new CommandRegistry<AppCommandContext>()
        registerAppCommands(on)
        registerFeedbackCommand(on)
        expect(on.has(CMD.SEND_FEEDBACK)).toBe(true)
    })

    test("off, an agent is offered no feedback tool and the orientation names none; on, the tool is there", () => {
        _setFeedbackLiveForTests(false)
        const names = getAllTools().map(t => t.definition.name)
        expect(names.includes("picture")).toBe(true)
        expect(names.includes("feedback")).toBe(false)
        expect(BOARD_INSTRUCTIONS.includes("feedback is how")).toBe(false)

        _setFeedbackLiveForTests(true)
        expect(getAllTools().map(t => t.definition.name).includes("feedback")).toBe(true)
    })
})
