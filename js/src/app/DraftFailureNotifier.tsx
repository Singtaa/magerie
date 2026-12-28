// An untitled board runs on a draft .mage (document/draft.ts): undo eviction,
// brush thumbnails and crash backups all write into it. When no draft can be
// made, the card stands until a document is in hand (#949). Renders nothing.

import { useEffect, useRef, useState } from "react"
import { useNotificationsOptional } from "../notifications"
import { createDraftDocument, hasArchive } from "../document"
import type { DocumentHandle } from "../document"

export const DRAFT_FAILED_NOTICE_ID = "document.draft-failed"

// The last attempt's failure; `seq` raises the card again after a dismiss.
let draftFailure: { message: string; seq: number } | null = null
let failures = 0
const listeners = new Set<() => void>()

function setDraftError(message: string | null): void {
    if (message === null && draftFailure === null) return
    draftFailure = message === null ? null : { message, seq: ++failures }
    for (const listener of listeners) listener()
}

/** The board's draft; null, with the card raised, when none can be made. */
export function openDraft(name: string, draftsDir: string | null, what = "draft document"): DocumentHandle | null {
    if (!hasArchive()) return null
    const draft = createDraftDocument(name, draftsDir)
    if (draft.ok) {
        setDraftError(null)
        return draft.value
    }
    console.warn(`[App] failed to create ${what}:`, draft.error.message)
    setDraftError(draft.error.message)
    return null
}

export function DraftFailureNotifier({ hasDocument, onSave }: { hasDocument: boolean; onSave: () => void }): null {
    const api = useNotificationsOptional()
    const [failure, setFailure] = useState(draftFailure)
    useEffect(() => {
        const listener = () => setFailure(draftFailure)
        listeners.add(listener)
        return () => { listeners.delete(listener) }
    }, [])
    const onSaveRef = useRef(onSave)
    onSaveRef.current = onSave
    const shown = failure !== null && !hasDocument
    const seq = failure?.seq ?? 0
    useEffect(() => {
        if (!api) return
        if (!shown) { api.dismiss(DRAFT_FAILED_NOTICE_ID); return }
        api.notify({
            id: DRAFT_FAILED_NOTICE_ID,
            title: "Board not protected",
            body: "No draft file could be made, so crash recovery and older undo steps can't keep this board's paint. Save to protect it.",
            tone: "error",
            action: { label: "Save", onPress: () => onSaveRef.current() },
        })
    }, [api, shown, seq])
    return null
}
