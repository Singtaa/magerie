import { useEffect, useRef, useState } from "react"
import type { RecoveryChoice } from "../mcp"
import type { RecoveryPrompt, RecoveryPromptOptions } from "./types"

/** Also the title an agent is told its board edits wait on (#710). */
export const RECOVER_DOCUMENT_TITLE = "Recover Document?"

/** The Recover Document question after a crash: when it's up, its dialog, and
 *  its answer. While the crashed app's lock is still taken (#1525) nothing can
 *  be restored yet: the answer is kept, and carried out when it can be.
 *
 *  Dismiss deletes the crashed board, so the dialog asks once more first, and
 *  only its buttons answer. The first answer counts: a press that arrives while
 *  Restore runs must not delete what is being restored. */
export function useRecoveryPrompt({ session, recover, dismiss }: RecoveryPromptOptions): RecoveryPrompt {
    const stillLocked = session.crashStillLocked
    const docs = session.crashInfo?.crashed ? session.crashInfo.recoverableDocuments : []
    const offered = docs.length > 0

    const [answered, setAnswered] = useState<RecoveryChoice | null>(null)
    const [asksAgain, setAsksAgain] = useState(false)
    // The state follows a render later; a second press can come before it.
    const answeredRef = useRef<RecoveryChoice | null>(null)

    const run = async (choice: RecoveryChoice) => {
        try {
            await (choice === "restore" ? recover() : dismiss())
        } catch (e) {
            // Nothing was decided: ask again.
            answeredRef.current = null
            setAnswered(null)
            setAsksAgain(false)
            throw e
        }
    }
    const runRef = useRef(run)
    runRef.current = run

    const keptRef = useRef(false)
    useEffect(() => {
        if (!keptRef.current || stillLocked) return
        keptRef.current = false
        if (offered && answeredRef.current) void runRef.current(answeredRef.current)
    }, [answered, stillLocked, offered])

    const answer = (choice: RecoveryChoice): Promise<void> => {
        if (answeredRef.current) return Promise.resolve()
        answeredRef.current = choice
        setAnswered(choice)
        if (!stillLocked) return run(choice)
        keptRef.current = true
        return Promise.resolve()
    }

    const what = docs.length === 0 ? "your board" : docs.length === 1 ? docs[0].name : `${docs.length} documents`
    const onlyButtons = { buttonsOnly: true, waiting: answered !== null }
    return {
        show: offered || stillLocked,
        dialog: asksAgain && answered === null ? {
            ...onlyButtons,
            title: "Delete the unsaved work?",
            message: `Magerie can’t restore ${what} after this.`,
            confirmLabel: "Delete",
            cancelLabel: "Go Back",
            destructive: true,
            enterConfirms: false,
            onConfirm: () => void answer("dismiss"),
            onCancel: () => setAsksAgain(false),
        } : {
            ...onlyButtons,
            title: RECOVER_DOCUMENT_TITLE,
            message: answered === "restore" ? "Restoring your board…" : answered === "dismiss" ? "One moment…" : `Magerie didn’t shut down cleanly. You can restore ${what}.`,
            confirmLabel: "Restore",
            cancelLabel: "Dismiss",
            onConfirm: () => void answer("restore"),
            onCancel: () => setAsksAgain(true),
        },
        answer,
    }
}
