// Document Context
// Provides document handle access for components that need to read/write assets

import React, { createContext, useContext, useCallback, useMemo } from "react"
import type { DocumentHandle } from "../document"
import { embedFileToHandle, embedGeneratedFileToHandle, embedBufferToHandle } from "../document"
import { hasNativeFS } from "../fs"
import type { DocumentContextValue } from "./types"

const DocumentContext = createContext<DocumentContextValue | null>(null)

export interface DocumentProviderProps {
    /** The document handle (null if no document open) */
    handle: DocumentHandle | null
    children: React.ReactNode
}

export function DocumentProvider({ handle, children }: DocumentProviderProps) {
    const readAsset = useCallback((assetPath: string): ArrayBuffer | null => {
        if (!handle) return null
        return handle.readAsset(assetPath)
    }, [handle])

    // Both delegate to the runtime twins so the context and the above-provider
    // path cannot drift on the rule that matters: a ref comes back only when
    // the bytes were actually written. See app/embedFileToHandle.ts.
    const embedFile = useCallback((externalPath: string): string | null => {
        if (!handle || !hasNativeFS()) return null
        return embedFileToHandle(handle, externalPath)
    }, [handle])

    const embedGeneratedFile = useCallback((path: string): string | null => {
        if (!handle || !hasNativeFS()) return null
        return embedGeneratedFileToHandle(handle, path)
    }, [handle])

    const embedBuffer = useCallback((data: ArrayBuffer, extension: string): string | null => {
        if (!handle) return null
        return embedBufferToHandle(handle, data, extension)
    }, [handle])

    const value = useMemo<DocumentContextValue>(() => ({
        handle,
        readAsset,
        embedFile,
        embedGeneratedFile,
        embedBuffer,
    }), [handle, readAsset, embedFile, embedGeneratedFile, embedBuffer])

    return (
        <DocumentContext.Provider value={value}>
            {children}
        </DocumentContext.Provider>
    )
}

/**
 * Access the document context, returning null if not within a DocumentProvider.
 */
export function useDocumentOptional(): DocumentContextValue | null {
    return useContext(DocumentContext)
}
