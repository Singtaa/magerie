// The open document's state (name, path, dirty, handle), the recents
// operations and the native-document sync. The save / open / new flows that
// mutate it live in App (js/src/app/App.tsx). The recents list is not state
// here: it is settings.recentDocuments, read where it shows.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react"
import type { RecentDocument, UseDocumentLifecycleOptions, UseDocumentLifecycleResult, DocumentHandle, DocumentUpload } from "./types"
import { deleteDraftIfDraftPath, isDraftPath } from "./draft"
import { closeDocumentHandle } from "./workingCopy"
import { baseName } from "./missingMedia"

export function useDocumentLifecycle(
    opts: UseDocumentLifecycleOptions,
): UseDocumentLifecycleResult {
    const [documentName, setDocumentName] = useState(opts.initialName)
    const [filePath, setFilePath] = useState<string | null>(null)
    const [isDirty, setIsDirtyState] = useState(false)
    const replayOfRef = useRef(opts.replayOf)
    replayOfRef.current = opts.replayOf
    const listsRecentRef = useRef(opts.listsRecent)
    listsRecentRef.current = opts.listsRecent
    const setIsDirty = useCallback((dirty: boolean) => {
        setIsDirtyState(dirty && !replayOfRef.current?.())
    }, [])
    const [upload, setUpload] = useState<DocumentUpload | null>(null)
    const [docHandle, setDocHandle] = useState<DocumentHandle | null>(null)

    const documentNameRef = useRef(documentName)
    documentNameRef.current = documentName
    const filePathRef = useRef(filePath)
    filePathRef.current = filePath
    // A save the share does not hold yet. Under way, it holds the native dot
    // and the quit sheet (a quit stops the copy-back), but not a switch to
    // another document in the window: its close waits for the copy-back.
    // Refused or failed, the window has unsaved work like any edit.
    const unsavedToShare = upload !== null && upload.kind !== "copying"
    const notOnShare = upload?.kind === "failed" || upload?.kind === "conflict"
    const isDirtyRef = useRef(isDirty)
    isDirtyRef.current = isDirty || notOnShare
    const docHandleRef = useRef<DocumentHandle | null>(docHandle)
    docHandleRef.current = docHandle

    const closeDocHandle = useCallback(() => {
        if (docHandleRef.current) {
            const path = docHandleRef.current.documentPath
            // A working copy goes once the share holds its last commit; a
            // draft's goes unsynced, since the draft is deleted.
            void closeDocumentHandle(docHandleRef.current, isDraftPath(path))
            deleteDraftIfDraftPath(path)
            setDocHandle(null)
            setUpload(null)
        }
    }, [])

    const readStoredRecentsRef = useRef(opts.readStoredRecents)
    readStoredRecentsRef.current = opts.readStoredRecents

    // Written at once, not debounced: another window's next change reads the
    // store, so it must already hold this one.
    const writeRecents = useCallback((updated: RecentDocument[]) => {
        opts.updateSettingsRef.current?.({ recentDocuments: updated }, { immediate: true })
    }, [opts.updateSettingsRef])

    // A replay window's board is a scratch clone: the take is what joins the
    // list, so Open Recent opens its replay again.
    const addRecentDocument = useCallback((opened: string) => {
        const path = replayOfRef.current?.() ?? opened
        if (listsRecentRef.current && !listsRecentRef.current(path)) return
        const entry: RecentDocument = {
            path,
            name: baseName(path),
            lastOpened: Date.now(),
        }
        const filtered = readStoredRecentsRef.current().filter(d => d.path !== path)
        writeRecents([entry, ...filtered].slice(0, 10))
    }, [writeRecents])

    const removeRecentDocument = useCallback((path: string) => {
        const stored = readStoredRecentsRef.current()
        const updated = stored.filter(d => d.path !== path)
        if (updated.length === stored.length) return
        writeRecents(updated)
    }, [writeRecents])

    const clearRecentDocuments = useCallback(() => {
        if (readStoredRecentsRef.current().length === 0) return
        writeRecents([])
    }, [writeRecents])

    // The modified dot and the save-on-close sheet. A save the share does not
    // hold yet counts: it is not done until it lands.
    useEffect(() => {
        magerie.document?.setDirty(isDirty || unsavedToShare)
    }, [isDirty, unsavedToShare])

    // The proxy icon and window title. An untitled board ("") tells native
    // the window shows no file: a reload opens none (getInitialFilePath,
    // #1028), and on macOS the window's NSDocument is untitled, so File >
    // Save asks for a path (#1072).
    useEffect(() => {
        magerie.document?.setFilePath(replayOfRef.current?.() ?? filePath ?? "")
    }, [filePath])

    // The board's name: the OS window title, and the name an agent's
    // `magerie --target Foobar` finds this window by.
    useEffect(() => {
        magerie.document?.setName?.(documentName)
    }, [documentName])

    return {
        documentName, setDocumentName, documentNameRef,
        filePath, setFilePath, filePathRef,
        isDirty, setIsDirty, isDirtyRef,
        upload, setUpload,
        docHandle, setDocHandle, docHandleRef,
        closeDocHandle,
        addRecentDocument, removeRecentDocument, clearRecentDocuments,
    }
}
