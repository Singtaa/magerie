// A report from the card's fields, and sending it (docs/design/feedback-tool.md).
// The card shows what `reportFrom` returns, so the person sees the exact
// fields and log lines before Send.

import { API_BASE } from "../api-target"
import { buildChannel } from "../distribution"
import { redactLog } from "./redact"
import type { FeedbackDraft, FeedbackOutcome, FeedbackReport } from "./types"

export const LOG_LINES = 200

function two(n: number): string {
    return String(n).padStart(2, "0")
}

/** logsTool's line form: "#<seq> HH:MM:SS.mmmZ <kind> <text>". */
function logLine(l: { seq: number; unixMs: number; kind: string; text: string }): string {
    const day = ((l.unixMs % 86400000) + 86400000) % 86400000
    const at = `${two(Math.floor(day / 3600000))}:${two(Math.floor(day / 60000) % 60)}:${two(Math.floor(day / 1000) % 60)}.${String(day % 1000).padStart(3, "0")}Z`
    return `#${l.seq} ${at} ${l.kind} ${l.text}`
}

/** The newest log lines, redacted: what the card's View shows and Send sends. */
export function recentLog(): string[] {
    const read = magerie.agentLog?.read(0, LOG_LINES)
    if (!read) return []
    return redactLog(read.lines.map(logLine), magerie.fs.homeDir, LOG_LINES)
}

/** "macOS 15.5", "Windows 11 (26100)". */
export function osLabel(): string {
    const v = magerie.osVersion ?? ""
    if (magerie.platform === "windows") {
        const build = Number(v.split(".")[2] ?? "0")
        return build >= 22000 ? `Windows 11 (${build})` : `Windows ${v}`.trim()
    }
    return `macOS ${v}`.trim()
}

export function reportFrom(draft: FeedbackDraft, logs: readonly string[] | null): FeedbackReport {
    return {
        kind: draft.kind,
        title: draft.title.trim(),
        body: draft.body.trim(),
        appVersion: magerie.version,
        buildFlavor: buildChannel(),
        platform: magerie.platform === "windows" ? "windows" : "macos",
        osVersion: magerie.osVersion || "unknown",
        client: draft.client || "person",
        ...(logs && logs.length > 0 ? { logs: [...logs] } : {}),
    }
}

type Post = (url: string, body: string, done: (res: { ok: boolean; status: number; body?: string; error?: string }) => void) => void
let postImpl: Post | null = null

/** Tests: answer the POST instead of the network. */
export function _setFeedbackPostForTests(post: Post | null): void {
    postImpl = post
}

function isLocal(url: string): boolean {
    return url.startsWith("http://localhost") || url.startsWith("http://127.0.0.1") || url.startsWith("http://[::1]")
}

/** POST the report. Never retried and never queued: a failure is the
 *  person's to try again. */
export function sendReport(report: FeedbackReport): Promise<FeedbackOutcome> {
    const url = `${API_BASE}/feedback`
    const body = JSON.stringify(report)
    return new Promise(resolve => {
        const done = (res: { ok: boolean; status: number; body?: string; error?: string }) => {
            if (res.ok && res.status === 201) {
                try {
                    const reference = (JSON.parse(res.body ?? "") as { reference?: unknown }).reference
                    if (typeof reference === "string") {
                        resolve({ status: "sent", reference })
                        return
                    }
                } catch { /* answered below */ }
            }
            let error = res.error || `The server answered ${res.status}.`
            try {
                const said = (JSON.parse(res.body ?? "") as { error?: unknown }).error
                if (typeof said === "string") error = said
            } catch { /* keep the status */ }
            resolve({ status: "failed", error })
        }
        if (postImpl) { postImpl(url, body, done); return }
        // A test build resolves the api to production: never reach it from a test.
        if (__TEST_BUNDLE__ && !isLocal(url)) {
            done({ ok: false, status: 0, error: "A test build may not reach a live backend." })
            return
        }
        magerie.http.request({ url, method: "POST", headers: { "Content-Type": "application/json" }, body, timeoutSeconds: 20 }, done)
    })
}
