// Feedback a person sends us (docs/design/feedback-tool.md): the public shapes.

export type FeedbackKind = "bug" | "feature" | "suggestion"

/** What the card opens with. An agent's draft carries its words and its
 *  name; a person's (Send Feedback… in the menu) starts empty. */
export interface FeedbackDraft {
    kind: FeedbackKind
    title: string
    body: string
    /** The log row starts ticked. */
    includeLogs: boolean
    /** "claude-code 2.1.4", "magerie-cli", or "" for the person themself. */
    client: string
}

/** Exactly what leaves the machine: the api's fields (api/src/lib/feedback.ts). */
export interface FeedbackReport {
    kind: FeedbackKind
    title: string
    body: string
    appVersion: string
    buildFlavor: "direct" | "steam"
    platform: "macos" | "windows"
    osVersion: string
    client: string
    logs?: string[]
}

export type FeedbackOutcome =
    | { status: "sent"; reference: string }
    | { status: "declined" }
    | { status: "failed"; error: string }

/** The board's feedback desk (app/FeedbackBridge.tsx): puts up the card and
 *  answers when the person does. A string is why no card went up. */
export interface FeedbackDesk {
    ask(draft: FeedbackDraft): Promise<FeedbackOutcome> | string
}
