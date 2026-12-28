// Magerie React Renderer

import React from 'react'
import ReactReconciler from 'react-reconciler'
import { hostConfig, getCommitCount } from './hostConfig'
import type { Element } from '../magerie'
import type { CreateAppOptions } from './types'
import { startupMark, logStartupTiming } from '../startup-timing'

const reconciler = ReactReconciler(hostConfig)

// One React batch per native input dispatch (#784; the kinds and the rule are
// in src/core/input/InputDispatch.h). Native calls this around each dispatch
// step, so every setState made by the handlers one dispatch reaches (the
// target, its ancestors while bubbling, a global key handler) renders once, at
// the end of the dispatch, as ReactDOM batches one dispatched event. Returns
// the commits the dispatch made (its effects' renders included), for the
// per-kind MAGERIE_INPUT_STATS counts.
// MAGERIE_INPUT_BATCH=0 runs every dispatch unbatched, for A/B runs.
//
// A discrete dispatch (a key, text input, a pointer down or up, a click, a
// focus change) also runs the passive effects still pending when it starts
// (a timer's or a promise's commit) before its handlers, and its own batch's
// effects before it returns, as React 18 does for a discrete event. In a
// LegacyRoot pending effects otherwise wait for the next render, which is the
// NEXT event's batch, after its handlers have run: an effect that compares a
// prop with a ref the handlers advance (useTextEditModel's external-change
// check) saw key N's prop against key N+1's ref and put the caret at 0.
// The continuous kinds (hover, pointer move, capture loss, scroll, pinch)
// keep their effects for the next render, so a drag gains no render per
// move. Native says which kinds those are
// (InputDispatchDefersEffects, src/core/input/InputDispatch.h).
//
// `nested` is an injected event inside another dispatch: an agent's ui_*
// drag inside its request (#712), which is one batch. It takes the same
// path, then commits before returning, as a person's event does at its end;
// the batch around it would otherwise hold the render to the request's end.
let inputBatching = false
// InputDispatch::AgentRequest's value (src/core/input/InputDispatch.h).
const AGENT_REQUEST = 13
// The kind of the outermost dispatch running now, -1 outside any.
let outerKind = -1
// Whether that dispatch is an agent's event posted to the OS queue (native
// ElementBindings::PostedInputScope): it runs after the agent's request.
let outerPosted = false
function runInputDispatch(kind: number, run: () => void, defersEffects: boolean, nested: boolean, agent = false): number {
    const outer = outerKind
    const outerWasPosted = outerPosted
    if (outer < 0) { outerKind = kind; outerPosted = agent }
    try {
        const before = getCommitCount()
        if (!inputBatching) {
            run()
            return getCommitCount() - before
        }
        if (!defersEffects) reconciler.flushPassiveEffects()
        reconciler.batchedUpdates(run, undefined)
        if (nested) flushSync()
        if (!defersEffects) reconciler.flushPassiveEffects()
        return getCommitCount() - before
    } finally {
        outerKind = outer
        outerPosted = outerWasPosted
    }
}

/**
 * Whose input the code running now answers: "agent" inside an agent server
 * request (MCP, the magerie command), its injected ui_* events included, and
 * inside an event such a request posted to the OS queue (ui_pointer os,
 * ui_wheel os, ui_os_key), which runs after the request; "person" inside any
 * other input dispatch (a click, a key, a menu command,
 * a drop); null outside every dispatch (a timer, a promise continuation, an
 * effect run later). Who made a history step (mcp/agentSession.ts).
 */
export function inputDispatchOrigin(): "person" | "agent" | null {
    if (outerKind < 0) return null
    return outerKind === AGENT_REQUEST || outerPosted ? "agent" : "person"
}
if (typeof magerie !== 'undefined') {
    inputBatching = magerie.setInputDispatchRunner?.(runInputDispatch) === true
}

type Container = Element

const roots = new Map<Container, ReturnType<typeof reconciler.createContainer>>()

// As ReactDOM.render.
export function render(element: React.ReactNode, container: Container): void {
    let root = roots.get(container)

    if (!root) {
        root = reconciler.createContainer(
            container,
            0, // LegacyRoot
            null, // hydrationCallbacks
            false, // isStrictMode
            false, // concurrentUpdatesByDefaultOverride
            '', // identifierPrefix
            (error: Error) => console.error('Recoverable error:', error),
            null // transitionCallbacks
        )
        roots.set(container, root)
    }

    reconciler.updateContainer(element, root, null, () => { })
}

export function unmount(container: Container): void {
    const root = roots.get(container)
    if (root) {
        reconciler.updateContainer(null, root, null, () => { })
        roots.delete(container)
    }
}

export type { CreateAppOptions }

// Wrapper component that applies native titlebar padding
function NativeTitlebarWrapper({ children }: { children: React.ReactNode }) {
    const titlebarHeight = magerie.getTitlebarHeight()
    return React.createElement('magerie-box', {
        style: { flex: 1, paddingTop: titlebarHeight }
    }, children)
}

// Registers `bootstrap`, which native calls with the root element.
export function createApp(element: React.ReactNode, options?: CreateAppOptions): void {
    (globalThis as unknown as Record<string, unknown>).bootstrap = (root: Element) => {
        startupMark("bootstrap-called")

        // The bundle and the binary name the native sources each was built
        // from (scripts/source-stamp.mjs). A difference means one of them is
        // stale: say so, but run, since most JS works on an older binary.
        if (magerie.sourceStamp !== __SOURCE_STAMP__) {
            console.warn(
                `[Magerie] The binary was built from other native sources than this JS bundle ` +
                `(binary ${magerie.sourceStamp || "unstamped"}, bundle ${__SOURCE_STAMP__}). ` +
                `Rebuild with ./run.sh or .\\run.ps1.`
            )
        }

        if (options?.nativeTitlebar) {
            magerie.setNativeTitlebar(true)
            element = React.createElement(NativeTitlebarWrapper, null, element)
        }
        render(element, root)

        startupMark("first-render-complete")
        logStartupTiming()
    }
}

// Flush synchronous updates - ensures React processes all pending updates immediately
export function flushSync<R>(fn?: () => R): R | undefined {
    if (fn) return reconciler.flushSync(fn)
    reconciler.flushSync(() => {})
    return undefined
}

// Run `fn` as one React batch: its setStates render once, at the end (outside
// input dispatch a LegacyRoot renders each on its own). Nested: joins the outer.
export function batchedUpdates<R>(fn: () => R): R {
    return reconciler.batchedUpdates(fn, undefined)
}

// Flush passive effects - processes useEffect callbacks that may have queued state updates
export function flushPassiveEffects(): boolean {
    return reconciler.flushPassiveEffects()
}

/** Render `children` into another native element (a React portal, #750).
 *  The children keep their React parent (state, context, effects); only the
 *  native elements land under `container`. The host config's container ops
 *  are the plain element ops, so any native element can be the target. */
export function createPortal(children: React.ReactNode, container: Element, key?: string | null): React.ReactElement {
    return reconciler.createPortal(children, container, null, key ?? null) as unknown as React.ReactElement
}

export { reconciler }

// Expose fiber root for devtools inspector
export function getFiberRoot(): unknown | null {
    const first = roots.values().next()
    if (first.done) return null
    return (first.value as any)?.current ?? null
}
