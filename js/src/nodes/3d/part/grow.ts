// What every part node shares after its build (alone.ts): an undo or a dial
// put back shows an earlier build, and the node's mesh follows it. Parts
// once grew on the Body wired in here; every part is standalone now.

import type { PortOutput } from "../../../pipeline"
import { recallBuilt } from "../../../mesh"

/** An undo or a dial put back shows an earlier build: the node's mesh follows it. */
export function recallGrown(nodeId: string, outputs: readonly PortOutput[]): void {
    const shown = outputs.find(o => o.portId === "out-mesh")?.output
    if (shown?.type === "mesh") recallBuilt(nodeId, shown.handle)
}
