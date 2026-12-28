// modifierBoundary.ts: the modifier keys one test leaves held (#1253).
//
// App::OnModifierChanged drops a state equal to the last one it saw
// (_lastObservedModifiers), so a test that injects Cmd and never lets it go
// leaves the app believing Cmd is down: the next test's
// injectModifierState(Cmd) is then no change, its modifier observers never
// hear it, and a hold (the laser's Cmd hold) never starts. Which test runs
// first depends on the shard plan, so it failed in full runs only.
//
// A key event sets the same state from its own flags (App::OnKeyEvent ->
// OnModifierChanged(event.modifiers)), so an injected Cmd+S leaves Cmd "held"
// as surely as injectModifierState(Cmd) does, and that is not tracked here
// (14 Nov: the laser's hold failed in every full run of the SSH branch after
// the boundary below only watched injectModifierState).
//
// The runner calls modifiersAtTestEnd after each test: the keys are let go
// every time, whatever held them, so the next test starts with none held; a
// test that left one injected through injectModifierState is named in the log.

let lastInjected = 0
let wrapped = false
let release: ((modifiers: number) => unknown) | null = null

/** Wraps magerie.injectModifierState once, to know what is held. */
export function watchInjectedModifiers(): void {
    if (wrapped || typeof magerie === "undefined" || typeof magerie.injectModifierState !== "function") return
    wrapped = true
    const real = magerie.injectModifierState.bind(magerie)
    release = real
    magerie.injectModifierState = (modifiers: number) => {
        lastInjected = modifiers
        return real(modifiers)
    }
}

/** Lets go of every modifier (a no-op when the app already saw none); the
 *  line naming `test` when it left some injected, else null. */
export function modifiersAtTestEnd(test: string): string | null {
    const left = lastInjected
    lastInjected = 0
    release?.(0)
    if (left === 0) return null
    return `[MODIFIERS-LEFT] ${test} left modifiers ${left} injected; let go for the next test`
}
