// Send Feedback stays dark until its api route is live
// (docs/design/feedback-tool.md "At release"). While FEEDBACK_LIVE is false a
// person finds no Send Feedback… in the … menu or the Omni menu, and an agent
// is offered no `feedback` tool, so no report is written into a 404. The flip
// commit sets it true beside the website's FEEDBACK_LIVE.

export const FEEDBACK_LIVE = false

let override: boolean | null = null

/** Whether Send Feedback is offered: FEEDBACK_LIVE, or a test's override. */
export function feedbackLive(): boolean {
    return override ?? FEEDBACK_LIVE
}

/** Test-only (through ./testing): null goes back to FEEDBACK_LIVE. */
export function _setFeedbackLiveForTests(on: boolean | null): void {
    override = on
}
