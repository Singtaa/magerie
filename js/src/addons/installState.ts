// Addons — install lifecycle state machine.
//
// A pure reducer shared by the manager (which drives it) and the UI (which
// renders it), mirroring the Updater's state-machine shape. Keeping it pure +
// testable means the download→verify→install flow has one source of truth that
// the future native streaming downloader feeds the same way the JS one does.
//
// Valid transitions:
//   idle ──queue──▶ queued ──start──▶ downloading ──verify──▶ verifying
//        ──install──▶ installing ──done──▶ installed
//   any non-terminal ──error──▶ error
//   any non-terminal ──cancel──▶ cancelled

import type { InstallEvent, InstallPhase, InstallProgress } from "./types"

const TERMINAL: ReadonlySet<InstallPhase> = new Set(["installed", "error", "cancelled"])

export function isTerminal(phase: InstallPhase): boolean {
    return TERMINAL.has(phase)
}

export function createInstallProgress(): InstallProgress {
    return { phase: "idle", progress: 0, bytesDone: 0, bytesTotal: 0, fileIndex: 0, fileCount: 0 }
}

/** Fraction of total install attributed to the download phase; the rest is
 *  split across verify+install so the bar always advances past 100%-download. */
const DOWNLOAD_WEIGHT = 0.9

function clamp01(x: number): number {
    return x < 0 ? 0 : x > 1 ? 1 : x
}

/** Pure transition. Unknown/illegal events return the state unchanged so a
 *  late progress event after cancel/error can't resurrect a terminal install. */
export function installReducer(state: InstallProgress, event: InstallEvent): InstallProgress {
    if (isTerminal(state.phase)) {
        // Once terminal, only nothing moves it (a fresh install makes a fresh state).
        return state
    }
    switch (event.type) {
        case "queue":
            return { ...createInstallProgress(), phase: "queued" }
        case "start":
            return {
                ...state,
                phase: "downloading",
                bytesTotal: event.bytesTotal,
                fileCount: event.fileCount,
                bytesDone: 0,
                fileIndex: 0,
                progress: 0,
            }
        case "progress": {
            if (state.phase !== "downloading") return state
            const frac = state.bytesTotal > 0 ? event.bytesDone / state.bytesTotal : 0
            return {
                ...state,
                bytesDone: event.bytesDone,
                fileIndex: event.fileIndex,
                progress: clamp01(frac) * DOWNLOAD_WEIGHT,
            }
        }
        case "verify":
            return { ...state, phase: "verifying", progress: DOWNLOAD_WEIGHT + 0.05 }
        case "install":
            return { ...state, phase: "installing", progress: DOWNLOAD_WEIGHT + 0.08 }
        case "done":
            return { ...state, phase: "installed", progress: 1, bytesDone: state.bytesTotal }
        case "error":
            return { ...state, phase: "error", error: event.error }
        case "cancel":
            return { ...state, phase: "cancelled" }
        default:
            return state
    }
}
