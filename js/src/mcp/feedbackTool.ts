// The feedback tool (docs/design/feedback-tool.md): an agent drafts a bug
// report, a feature request or a suggestion, and the person sees it on a card
// and sends it, or not. The agent never sends: the card's Send is the person's
// own press. It waits a while for their answer, then hands back a ticket that
// waits again.
//
// Pacing, so an agent cannot pester the person with cards: after a Don't
// Send, the same agent session puts up no card for ten minutes, and agents
// together put up at most five cards an hour, sent or not. A person's own
// card (Send Feedback… in the … menu) is neither held nor counted.

import { redactLine } from "../feedback"
import type { FeedbackDraft, FeedbackKind, FeedbackOutcome } from "../feedback"
import type { ToolCallResult, ToolHandler } from "./types"
import { errorResult } from "./toolResults"

const KINDS: readonly FeedbackKind[] = ["bug", "feature", "suggestion"]
const MAX_TITLE = 120
const MAX_BODY = 4000
const ANSWER_WAIT_MS = 40_000
const DECLINE_HOLD_MS = 10 * 60_000
const MAX_CARDS_PER_HOUR = 5
const HOUR_MS = 3600_000

let now = (): number => Date.now()
// When each agent card of the last hour went up, oldest first.
const shown: number[] = []
// An agent session (or a client with none) -> when the person last declined its card.
const declinedAt = new Map<string, number>()

/** Tests: the clock the feedback pacing reads (null: the real one). Clears
 *  the cards counted and the declines held. */
export function _setFeedbackClockForTests(clock: (() => number) | null): void {
    now = clock ?? (() => Date.now())
    shown.length = 0
    declinedAt.clear()
}

/** Why no card may go up for `who` now, or null when one may. */
function paced(who: string): string | null {
    const at = now()
    const declined = declinedAt.get(who)
    if (declined !== undefined && at - declined < DECLINE_HOLD_MS) {
        return "The person chose Don't Send a moment ago. Nothing was sent; don't offer another report for now. They can still use Send Feedback… in the app's … menu."
    }
    if (declined !== undefined) declinedAt.delete(who)
    while (shown.length > 0 && at - shown[0] > HOUR_MS) shown.shift()
    if (shown.length >= MAX_CARDS_PER_HOUR) {
        return "Five feedback cards went up in the last hour. Nothing was sent; try again later. The person can still use Send Feedback… in the app's … menu."
    }
    return null
}

let waitMs = ANSWER_WAIT_MS
/** Tests: how long a call waits for the person before handing back a ticket. */
export function _setFeedbackWaitForTests(ms: number | null): void {
    waitMs = ms ?? ANSWER_WAIT_MS
}

// A card still up when its call stopped waiting, by ticket.
const waiting = new Map<string, Promise<FeedbackOutcome>>()
let nextTicket = 1

function said(outcome: FeedbackOutcome): ToolCallResult {
    switch (outcome.status) {
        case "sent":
            return {
                content: [{ type: "text", text: `The person pressed Send. Tell them, "You pressed Send, and your report went to the Magerie team. Your reference is ${outcome.reference}."` }],
                structuredContent: { status: "sent", reference: outcome.reference },
            }
        case "declined":
            return {
                content: [{ type: "text", text: "The person chose Don't Send: nothing was sent and nothing was kept. Tell them so, and don't offer it again unless they bring it up." }],
                structuredContent: { status: "declined" },
            }
        case "failed":
            return {
                content: [{ type: "text", text: `The person pressed Send, but it did not go through: ${outcome.error} Nothing was kept.` }],
                structuredContent: { status: "failed", error: outcome.error },
                isError: true,
            }
    }
}

function await_(answer: Promise<FeedbackOutcome>, ticket: string): Promise<ToolCallResult> {
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            waiting.set(ticket, answer)
            const secs = Math.round(waitMs / 1000)
            resolve({
                content: [{ type: "text", text: `The card is up and the person has not answered in ${secs} s. Call feedback again with {"ticket":"${ticket}"} to keep waiting; nothing is sent unless they press Send.` }],
                structuredContent: { status: "waiting", ticket },
            })
        }, waitMs)
        void answer.then(outcome => {
            clearTimeout(timer)
            waiting.delete(ticket)
            resolve(said(outcome))
        })
    })
}

export const feedbackTool: ToolHandler = {
    definition: {
        name: "feedback",
        title: "Send Feedback to Magerie",
        description:
            "How a person reports a bug in Magerie, asks for a feature or suggests an idea to the Magerie team: you draft " +
            "it, they send it. Use it whenever the person asks to report something to Magerie, its team or its developers, " +
            "or to send feedback, or agrees when you offer. A card shows them your title and text " +
            "(they may edit both), what else goes (the app and OS version, your name, and for a bug Magerie's recent " +
            "log with paths and secrets removed), and Send and Don't Send. Only the person can press Send. Answers " +
            "sent with a reference, declined, or waiting with a ticket after 40 s. Write it as the person would: what " +
            "they did, what happened, what they expected; nothing from their documents.",
        inputSchema: {
            type: "object",
            properties: {
                kind: { type: "string", enum: [...KINDS], description: "bug, feature (a feature request) or suggestion." },
                title: { type: "string", description: `One line, up to ${MAX_TITLE} characters.` },
                body: { type: "string", description: `The report, up to ${MAX_BODY} characters.` },
                includeLogs: { type: "boolean", description: "Offer Magerie's recent log (redacted) with it. Default: true for a bug, false otherwise. The person can untick it." },
                ticket: { type: "string", description: "Keep waiting on a card an earlier call left up (its answer said waiting). With a ticket, nothing else is read." },
            },
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    handle(args, ctx, call) {
        if (typeof args.ticket === "string") {
            const answer = waiting.get(args.ticket)
            if (!answer) return errorResult(`No card is waiting under ${args.ticket}: it was answered (the answer went to an earlier call), or Magerie restarted.`)
            return await_(answer, args.ticket)
        }
        const kind = args.kind
        if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) return errorResult(`feedback needs a kind: ${KINDS.join(", ")}.`)
        const title = typeof args.title === "string" ? args.title.trim() : ""
        const body = typeof args.body === "string" ? args.body.trim() : ""
        if (!title) return errorResult("feedback needs a title: one line saying what it is about.")
        if (!body) return errorResult("feedback needs a body: what happened, or what the person would like.")
        if (title.length > MAX_TITLE) return errorResult(`The title is ${title.length} characters; keep it to ${MAX_TITLE}.`)
        if (body.length > MAX_BODY) return errorResult(`The body is ${body.length} characters; keep it to ${MAX_BODY}.`)
        if (ctx.isHeadless?.() === true) return errorResult("This Magerie is headless: nobody is here to confirm a report, so nothing was sent. Ask the person to use Send Feedback… in the app's … menu.")
        const desk = ctx.feedback?.() ?? null
        if (!desk) return errorResult("Feedback cannot be sent from this Magerie.")
        // The card names the agent, and the report carries the name: a name
        // is whatever the client sent, so it goes through the log's redaction.
        const client = redactLine(call?.client || "an agent", magerie.fs.homeDir)
        const who = call?.session ?? client
        const held = paced(who)
        if (held) return errorResult(held)
        const draft: FeedbackDraft = {
            kind: kind as FeedbackKind,
            title,
            body,
            includeLogs: typeof args.includeLogs === "boolean" ? args.includeLogs : kind === "bug",
            client,
        }
        const answer = desk.ask(draft)
        if (typeof answer === "string") return errorResult(answer)
        shown.push(now())
        void answer.then(outcome => { if (outcome.status === "declined") declinedAt.set(who, now()) })
        return await_(answer, `fb-${nextTicket++}`)
    },
}
