// A node with nothing on an input it needs answers waitingFor (#1402,
// js/src/nodes/_waiting.ts): empty, naming the inputs it waits for, not an
// error.

import type { NodeOutput } from "../../src/pipeline"

/** The output is a waiting answer: empty, with the inputs it waits for. */
export function isWaiting(output: NodeOutput): boolean {
    return output.type === "empty" && (output.waitingFor?.length ?? 0) > 0
}
