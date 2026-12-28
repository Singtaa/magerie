// Stop re-arms, Play resumes. The only places playback should drive
// `playEpoch`; here so the policy is unit-testable.

import { bumpJavaScriptPlayEpoch } from "./executor"

export interface ScriptTimeDependencyTarget {
    setScriptTimeDependentNodes(nodeIds: string[]): void
}

/** On Play, resume included. Seeds the time-dependent set with every JS node,
 *  so the first tick arms them; the loop then narrows it to onFrame nodes.
 *  No epoch bump, so a resume continues onFrame state instead of re-running
 *  setup. */
export function armJavaScriptNodesForPlay(
    jsNodeIds: string[],
    engine: ScriptTimeDependencyTarget,
): void {
    engine.setScriptTimeDependentNodes(jsNodeIds)
}

/** On Stop (clock back to 0): the next Play re-arms every JS node. */
export function resetJavaScriptArmingForStop(): void {
    bumpJavaScriptPlayEpoch()
}
