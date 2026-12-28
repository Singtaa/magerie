// The owner file beside the user's document (native side in
// src/core/storage/DocumentOwner.h).
//
// The same .mage open on two machines over SMB can be corrupted: SQLite's
// locks do not hold there. So before the app adopts a path (Open, Open
// Recent, the launch file, Save As onto another file) it claims the path's
// owner file, and when another window has it (another machine, or another
// Magerie here), the person is asked first; Cancel is the default. Whatever
// path the app is on is claimed, however it got there: a Restore or an
// agent's save, with nobody asked, only tells when someone else has it. The
// file goes when the app's path moves off it, and a heartbeat that finds
// another window took it tells this one once.
//
// An owner file that cannot be made (a read-only folder) never blocks the
// open: it goes ahead, and the console says why.

import { useCallback, useEffect, useRef, useState } from "react"
import type { DocumentOwnerClaim, DocumentOwnerHolder } from "../magerie"
import { isWindowsPlatform } from "../utils"
import { whenWorkingCopySettled } from "../document"
import type { OwnerAsk, OwnerPrompt, UseDocumentOwnerResult } from "./types"

function holderName(holder: DocumentOwnerHolder | null): string {
    if (!holder) return "another computer"
    if (holder.sameMachine) return isWindowsPlatform() ? "this PC" : "this Mac"
    return holder.machine || "another computer"
}

/** "16:10", the time on this machine's clock. */
function ownerClock(ms: number): string {
    const d = new Date(ms)
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`
}

/** The words: show, don't tell. */
export function heldPromptWords(holder: DocumentOwnerHolder | null, ask: OwnerAsk): { title: string; message: string; confirmLabel: string } {
    const risk = "Saving from both can damage the file."
    return {
        title: `Open on ${holderName(holder)}`,
        message: holder && holder.openedMs > 0 ? `Since ${ownerClock(holder.openedMs)}. ${risk}` : risk,
        confirmLabel: ask === "save" ? "Save Anyway" : "Open Anyway",
    }
}

export function lostPromptWords(holder: DocumentOwnerHolder | null): { title: string; message: string } {
    const risk = "Saving here can overwrite their work."
    return {
        title: `Opened on ${holderName(holder)}`,
        message: holder && holder.openedMs > 0 ? `At ${ownerClock(holder.openedMs)}. ${risk}` : risk,
    }
}

function claimNative(path: string, takeOver: boolean): Promise<DocumentOwnerClaim | null> {
    return new Promise(resolve => {
        const api = typeof magerie !== "undefined" ? magerie.document : undefined
        if (!api?.claimOwner) {
            resolve(null)
            return
        }
        api.claimOwner(path, takeOver, resolve)
    })
}

function warnUnavailable(path: string, claim: DocumentOwnerClaim | null): void {
    if (claim?.outcome === "unavailable") {
        console.warn(`[document-owner] no owner file for ${path}: ${claim.reason}`)
    }
}

export function useDocumentOwner(filePath: string | null): UseDocumentOwnerResult {
    const [prompt, setPrompt] = useState<OwnerPrompt | null>(null)
    const filePathRef = useRef(filePath)
    filePathRef.current = filePath
    // Whether each claim found the path already this window's, for abandonClaim.
    const heldBeforeRef = useRef(new Map<string, boolean>())
    // Paths claimDocument has claimed for an adoption still to come: the
    // path-change effect needs no claim of its own for them (#922).
    const claimedRef = useRef(new Set<string>())
    // A question still up when another comes: the first one is answered Cancel.
    const pendingRef = useRef<((open: boolean) => void) | null>(null)

    const ask = useCallback((words: { title: string; message: string; confirmLabel: string }): Promise<boolean> => {
        pendingRef.current?.(false)
        return new Promise(resolve => {
            const answer = (open: boolean) => {
                if (pendingRef.current !== answer) return
                pendingRef.current = null
                setPrompt(null)
                resolve(open)
            }
            pendingRef.current = answer
            setPrompt({
                ...words,
                cancelLabel: "Cancel",
                destructive: true,
                onConfirm: () => answer(true),
                onCancel: () => answer(false),
            })
        })
    }, [])

    const tell = useCallback((words: { title: string; message: string }) => {
        const dismiss = () => setPrompt(p => (p && p.title === words.title && p.message === words.message ? null : p))
        setPrompt({ ...words, confirmLabel: "OK", cancelLabel: null, destructive: false, onConfirm: dismiss, onCancel: dismiss })
    }, [])

    const claimDocument = useCallback(async (path: string, intent: OwnerAsk): Promise<boolean> => {
        const claim = await claimNative(path, false)
        if (!claim) return true
        heldBeforeRef.current.set(path, claim.alreadyHeld)
        warnUnavailable(path, claim)
        if (claim.outcome === "held") {
            if (!(await ask(heldPromptWords(claim.holder, intent)))) return false
            warnUnavailable(path, await claimNative(path, true))
        }
        claimedRef.current.add(path)
        return true
    }, [ask])

    // Nobody is asked: held by another window, it stays unclaimed, and the
    // restore's own path change tells the person.
    const claimForRestore = useCallback(async (path: string): Promise<void> => {
        const claim = await claimNative(path, false)
        if (!claim || claim.outcome === "held") return
        heldBeforeRef.current.set(path, claim.alreadyHeld)
        warnUnavailable(path, claim)
        claimedRef.current.add(path)
    }, [])

    const abandonClaim = useCallback(async (path: string): Promise<void> => {
        const heldBefore = heldBeforeRef.current.get(path) ?? false
        heldBeforeRef.current.delete(path)
        claimedRef.current.delete(path)
        const api = typeof magerie !== "undefined" ? magerie.document : undefined
        if (heldBefore || path === filePathRef.current || !api?.releaseOwner) return
        // Release and claim run on workers: a claim of the same path sent
        // before the release is done can lose its new owner file to it.
        await new Promise<void>(resolve => api.releaseOwner(path, () => resolve()))
    }, [])

    // The app's path moved: the old one's owner file goes, the new one's is
    // claimed. Where a person adopted it, claimDocument asked first and
    // claimed it, so this leaves it be; where nobody was asked (a Restore, an
    // agent's save), this claims it, and someone else holding it is told. A document on a share keeps
    // its owner file until its working copy's last copy-back has landed, so
    // nobody opens the share file in between.
    const previousPathRef = useRef<string | null>(null)
    useEffect(() => {
        const previous = previousPathRef.current
        previousPathRef.current = filePath
        if (previous === filePath) return
        if (previous) {
            const settling = whenWorkingCopySettled(previous)
            if (!settling) {
                magerie.document?.releaseOwner?.(previous)
            } else {
                void settling.then(() => {
                    if (filePathRef.current !== previous) magerie.document?.releaseOwner?.(previous)
                })
            }
        }
        // Claimed by claimDocument just before the app adopted it: a second
        // claim would only rewrite this window's own owner file. Any other
        // entry is stale (an open that adopted another path).
        const preclaimed = filePath !== null && claimedRef.current.has(filePath)
        claimedRef.current.clear()
        if (!filePath || preclaimed) return
        void claimNative(filePath, false).then(claim => {
            warnUnavailable(filePath, claim)
            if (claim?.outcome === "held" && filePathRef.current === filePath) {
                const words = heldPromptWords(claim.holder, "open")
                tell({ title: words.title, message: words.message })
            }
        })
    }, [filePath, tell])

    useEffect(() => {
        const api = typeof magerie !== "undefined" ? magerie.document : undefined
        if (!api?.onOwnerLost) return
        api.onOwnerLost((path, holder) => {
            if (path === filePathRef.current) tell(lostPromptWords(holder))
        })
        return () => api.onOwnerLost(null)
    }, [tell])

    return { claimDocument, claimForRestore, abandonClaim, prompt }
}
