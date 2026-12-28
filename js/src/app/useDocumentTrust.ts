// A `.mage` from disk can carry JavaScript nodes whose setup runs arbitrary
// native-API code. The executor arms none while the document is untrusted;
// this decides trust per document. A file with a JS node is untrusted until
// the user grants it; a new or draft document is trusted (the user wrote the
// code). Decided once per document (documentSwitchKey: an open, a new
// document or a recovery), so neither a Save As nor moving between levels
// re-gates it, and from the whole document: JavaScript inside a Subgraph, or
// inside a layer filter's Subgraph, runs on the board's pass like any other
// (#894).

import { useState, useEffect, useCallback, type MutableRefObject } from "react"
import { documentRequiresTrustPrompt } from "../document"
import { forEachNodeDeep } from "../graph-model"
import { setJavaScriptDocumentTrusted, setJavaScriptTrustBlockedHandler } from "../nodes"
import type { Graph } from "../node-graph"
import type { UseDocumentTrustOptions, UseDocumentTrustResult } from "./types"

export function useDocumentTrust(opts: UseDocumentTrustOptions): UseDocumentTrustResult {
    const { documentSwitchKey, filePathRef, getRootGraph } = opts
    const [showTrustPrompt, setShowTrustPrompt] = useState(false)

    useEffect(() => {
        const types: string[] = []
        forEachNodeDeep(getRootGraph().nodes, n => { types.push(n.type) })
        const needsTrust = documentRequiresTrustPrompt(filePathRef.current, types)
        setJavaScriptDocumentTrusted(!needsTrust)
        setShowTrustPrompt(needsTrust)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [documentSwitchKey])

    // Declining is not a dead end: running a JS node later brings it back.
    useEffect(() => {
        setJavaScriptTrustBlockedHandler(() => setShowTrustPrompt(true))
        return () => setJavaScriptTrustBlockedHandler(null)
    }, [])

    const trustDocument = useCallback(() => {
        setJavaScriptDocumentTrusted(true)
        setShowTrustPrompt(false)
    }, [])

    const declineTrust = useCallback(() => {
        setShowTrustPrompt(false)
    }, [])

    return { showTrustPrompt, trustDocument, declineTrust }
}
