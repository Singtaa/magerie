// The board's feedback desk (docs/design/feedback-tool.md): one card at a
// time, put up by an agent's `feedback` call or by Send Feedback… in the …
// menu, answered by the person. What it answers goes back to whoever asked;
// a successful send leaves a receipt for the person to read.

import React, { useCallback, useEffect, useRef, useState } from "react"
import type { MutableRefObject } from "react"
import { AppLayer, ConfirmDialog } from "../components"
import { useNotifications } from "../notifications"
import { FeedbackCard, recentLog, reportFrom, sendReport } from "../feedback"
import type { FeedbackDesk, FeedbackDraft, FeedbackOutcome } from "../feedback"
import { inputDispatchOrigin } from "../reconciler"

interface Ask {
    draft: FeedbackDraft
    logs: string[]
    done(outcome: FeedbackOutcome): void
}

type FeedbackView =
    | { phase: "draft" | "sending"; ask: Ask }
    | { phase: "sent"; sentAt: Date; reference: string }

/** `deskRef`: AppBoardRefs.feedbackRef, which the feedback tool and Send
 *  Feedback… ask through. */
export function FeedbackBridge({ deskRef }: { deskRef: MutableRefObject<FeedbackDesk | null> }): React.ReactElement | null {
    const { notify } = useNotifications()
    const notifyRef = useRef(notify)
    notifyRef.current = notify
    const [view, setView] = useState<FeedbackView | null>(null)
    const viewRef = useRef<FeedbackView | null>(null)
    const show = useCallback((next: FeedbackView | null) => {
        viewRef.current = next
        setView(next)
    }, [])

    useEffect(() => {
        const ref = deskRef
        const desk: FeedbackDesk = {
            ask(draft) {
                if (magerie.window?.isHeadless?.() === true) return "This Magerie is headless: nobody is here to confirm the report, so nothing was sent."
                if (viewRef.current) return "A feedback card is already open. Nothing was sent."
                return new Promise<FeedbackOutcome>(resolve => {
                    show({ phase: "draft", ask: { draft, logs: recentLog(), done: resolve } })
                })
            },
        }
        ref.current = desk
        return () => { ref.current = null }
    }, [deskRef, show])

    const onSend = useCallback((draft: FeedbackDraft) => {
        const current = viewRef.current
        if (current?.phase !== "draft") return
        const { ask } = current
        const sentAt = new Date()
        show({ phase: "sending", ask })
        void sendReport(reportFrom(draft, draft.includeLogs ? ask.logs : null)).then(outcome => {
            show(outcome.status === "sent" ? { phase: "sent", sentAt, reference: outcome.reference } : null)
            if (outcome.status === "failed") {
                notifyRef.current({ id: "feedback.failed", title: "Couldn't send feedback. Nothing was kept.", body: outcome.error, tone: "error" })
            }
            ask.done(outcome)
        })
    }, [show])

    const onDismiss = useCallback(() => {
        const current = viewRef.current
        if (!current || current.phase === "sending") return
        if (current.phase === "sent" && inputDispatchOrigin() === "agent") return
        show(null)
        if (current.phase === "draft") current.ask.done({ status: "declined" })
    }, [show])

    if (!view) return null
    return (
        <AppLayer name="dialog">
            {view.phase === "sent" ? (
                <ConfirmDialog
                    title="Sent by you"
                    message={`${view.sentAt.toLocaleString()}\nReference ${view.reference}`}
                    confirmLabel="Done"
                    cancelLabel={null}
                    onConfirm={onDismiss}
                    onCancel={onDismiss}
                />
            ) : (
                <FeedbackCard draft={view.ask.draft} logs={view.ask.logs} sending={view.phase === "sending"} error={null} onSend={onSend} onCancel={onDismiss} />
            )}
        </AppLayer>
    )
}

/** The card the … menu's Send Feedback… opens: the person writes it. */
export function personDraft(): FeedbackDraft {
    return { kind: "bug", title: "", body: "", includeLogs: true, client: "" }
}
