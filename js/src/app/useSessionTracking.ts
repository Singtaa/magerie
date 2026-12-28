import { useEffect, useRef } from "react"
import { generateSessionDocId } from "../document"
import type { SessionTracking, SessionTrackingOptions } from "./types"

/** The open document in the crash-recovery session (useSession): tracked once
 *  the session is ready, its dirty flag, path and name kept current. A backup
 *  builds the document when it runs: an edit builds nothing (#922). */
export function useSessionTracking({ session, buildDocument, documentName, filePath, isDirty }: SessionTrackingOptions): SessionTracking {
    const sessionIdRef = useRef(generateSessionDocId())
    const trackedRef = useRef(false)
    const buildRef = useRef(buildDocument)
    buildRef.current = buildDocument
    const stateRef = useRef({ documentName, filePath, isDirty })
    stateRef.current = { documentName, filePath, isDirty }

    useEffect(() => {
        if (!session.isReady || trackedRef.current) return
        trackedRef.current = true
        const { documentName: name, filePath: path, isDirty: dirty } = stateRef.current
        session.trackDocument({
            sessionId: sessionIdRef.current,
            buildDocument: () => buildRef.current(),
            name,
            filePath: path,
            isDirty: dirty,
            viewport: { x: 0, y: 0, scale: 1 },
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session.isReady])

    useEffect(() => {
        if (!trackedRef.current) return
        session.updateDocument(sessionIdRef.current, { name: documentName, filePath, isDirty })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [documentName, filePath, isDirty])

    return { sessionId: sessionIdRef.current }
}
