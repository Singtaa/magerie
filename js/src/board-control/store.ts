// board-control store implementation (#618). One process-wide store;
// tests build private instances via createBoardControlStore.

import type { BoardControlState, BoardControlStore } from "./types"

export function createBoardControlStore(): BoardControlStore {
    let state: BoardControlState = { demand: 0, providerMounted: false, port: 0, resolved: true }
    const listeners = new Set<() => void>()
    const waiters: Array<() => void> = []

    function set(next: Partial<BoardControlState>): void {
        state = { ...state, ...next }
        for (const l of listeners) l()
        if (state.resolved || !state.providerMounted) {
            const w = waiters.splice(0)
            for (const r of w) r()
        }
    }

    return {
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
        acquire() {
            let released = false
            // The 0 -> 1 edge (re)opens a resolution window: the provider
            // must publish an endpoint for THIS demand before consumers spawn.
            // Not when the server is already up (port > 0): the provider's
            // effect keys on demand > 0 and would not re-run, so the window
            // would never close; the live endpoint is the answer already.
            const opening = state.demand === 0 && state.providerMounted && state.port === 0
            set({ demand: state.demand + 1, resolved: opening ? false : state.resolved })
            return () => {
                if (released) return
                released = true
                set({ demand: Math.max(0, state.demand - 1) })
            }
        },
        setProviderMounted(mounted) {
            // A provider that unmounts leaves nobody to resolve: unblock waiters.
            set({ providerMounted: mounted, resolved: mounted ? state.resolved : true })
        },
        publishEndpoint(port) {
            set({ port, resolved: true })
        },
        whenResolved() {
            if (state.resolved || !state.providerMounted) return Promise.resolve()
            return new Promise<void>((resolve) => { waiters.push(resolve) })
        },
    }
}

/** The process-wide store shared by the app provider and every consumer. */
export const boardControl: BoardControlStore = createBoardControlStore()
