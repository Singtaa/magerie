// A node that has nothing on an input it needs (#1402). It answers empty and
// says which inputs it waits for: a quiet note, not an error, so a node just
// placed does not go red, and an agent running a board headless can still
// read why a node gave nothing (the pipeline's `waiting`, by node id).
//
// Every definition answers a missing input through this one helper;
// scripts/check-missing-input.mjs fails a definition that hand-rolls the
// error instead. A wired input whose pixels would not read is not missing:
// that stays the node's error.

import type { PortOutput } from "../pipeline"

/** The answer of a node waiting for `inputs`: the input port ids it lacks,
 *  as `getInput` takes them (a node that runs on any one of several names
 *  them all; one that needs two names the ones still empty). Every port in
 *  `outputs` is empty, carrying the note. */
export function waitingFor(
    inputs: string | readonly string[],
    outputs: string | readonly string[] = "out-image",
): PortOutput[] {
    const waiting = typeof inputs === "string" ? [inputs] : [...inputs]
    const ports = typeof outputs === "string" ? [outputs] : outputs
    return ports.map(portId => ({ portId, output: { type: "empty", waitingFor: waiting } }))
}
