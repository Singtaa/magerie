// Public shape for the app notification system.
//
// A notification is a passive, non-modal message anchored under the top-right
// tool pill. It never steals focus and never blocks the board. Anything that
// needs to interrupt the user belongs in a ConfirmDialog, not here; anything
// that reports the progress of an operation belongs in `progress/`.

/**
 * Severity / emphasis. Drives the left tone bar and how loud the action
 * button reads:
 * - `accent`  — something the user probably wants to act on now (update ready)
 * - `neutral` — quiet, informational, safely ignorable (sign-in nudge)
 * - `success` / `warning` / `error` — operation outcomes
 */
export type NotificationTone = "neutral" | "accent" | "success" | "warning" | "error"

export interface NotificationAction {
    /** Button label. Keep it a verb fragment: "Restart", "Sign in", "Reveal". */
    label: string
    onPress: () => void
    /**
     * Dismiss the notification after the action fires. Default true — an
     * action that leaves the notification standing reads as a no-op.
     */
    dismissOnPress?: boolean
}

export interface NotificationSpec {
    /**
     * Stable identity. Re-notifying with the same id updates the card in
     * place (no re-enter animation, no duplicate), which is what a state-
     * driven publisher wants.
     */
    id: string
    /** One-line headline. Fragment, not a sentence. */
    title: string
    /** Optional second line. Wraps. */
    body?: string
    tone?: NotificationTone
    action?: NotificationAction
    /** Render the dismiss affordance. Default true. */
    dismissible?: boolean
    /**
     * Auto-dismiss after this many ms. Omit (or 0) for sticky. The countdown
     * pauses while the pointer is over the card so a notification can't
     * vanish out from under someone reading it.
     */
    durationMs?: number
    /** Fired on dismiss — user click, auto-expiry, or `clear()`. */
    onDismiss?: () => void
    /**
     * Higher sorts nearer the tool pill. Default 0. Use it to keep an urgent
     * notification pinned above chatter rather than hiding the chatter.
     */
    priority?: number
}

/** Imperative surface handed out by `useNotifications()`. */
export interface NotificationsApi {
    /** Insert, or update an existing notification with the same id. */
    notify(spec: NotificationSpec): void
    /** Begin the exit fade for `id`. No-op if unknown or already exiting. */
    dismiss(id: string): void
    /** Dismiss everything. */
    clear(): void
}

/** Provider-internal render record. Not part of the publisher-facing API. */
export interface NotificationEntry extends NotificationSpec {
    /** Insertion order, for a stable sort within a priority band. */
    seq: number
    /**
     * Bumped by every notify() of this id. The card's `durationMs` countdown
     * restarts on it, so a replaced card gets its own full time.
     */
    revision: number
    /** Opacity target. False for the first frame (enter) and while exiting. */
    shown: boolean
    /** Exiting entries keep their slot until the fade completes. */
    exiting: boolean
}
