// Process-wide state a test can change and a later suite must not inherit
// (#922 M14). The module that owns the state registers it at module scope,
// beside the state, so a filtered test bundle still restores whatever
// production code touched. The test runner captures every global once before
// any suite runs, restores each one before every suite, and fails a suite
// after which a restore does not bring a global back
// (js/tests/framework/suite-globals.ts). Production never reads the list.

import type { SuiteGlobal } from "./types"

const globals = new Map<string, SuiteGlobal>()

export function registerSuiteGlobal<T>(name: string, global: SuiteGlobal<T>): void {
    if (globals.has(name)) throw new Error(`suite global "${name}" is registered twice`)
    globals.set(name, global as SuiteGlobal)
}

/** Test runner only: every registered global, in registration order. */
export function _suiteGlobalsForTests(): Map<string, SuiteGlobal> {
    return globals
}
