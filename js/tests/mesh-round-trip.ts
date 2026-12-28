// Every op a test applies must leave a mesh its own .mmesh reads back whole
// (a saved body once reloaded empty): with this installed, each
// successful magerie.mesh.apply is followed by a save, a load into a scratch
// mesh and a save again, and the two saves must be the same bytes. A failure
// throws, naming the op.

/** Installs the check; returns the function that takes it out again. */
export function checkEveryOpRoundTrips(): () => void {
    const engine = magerie.mesh!
    const apply = engine.apply
    engine.apply = (id, op) => {
        const outcome = apply.call(engine, id, op)
        if (outcome) {
            const bytes = engine.toBytes(id)
            const scratch = engine.create()
            if (bytes && scratch) {
                try {
                    if (!engine.load(scratch, bytes)) throw new Error(`op ${op.op}: its mesh does not reload (${engine.lastError()})`)
                    const again = new Uint8Array(engine.toBytes(scratch)!)
                    const first = new Uint8Array(bytes)
                    if (again.length !== first.length || again.some((b, i) => b !== first[i])) throw new Error(`op ${op.op}: its mesh reloads changed`)
                } finally {
                    engine.release(scratch)
                }
            }
        }
        return outcome
    }
    return () => { engine.apply = apply }
}
