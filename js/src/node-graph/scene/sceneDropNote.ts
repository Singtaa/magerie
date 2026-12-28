// The drop's note on a Scene node (docs/design/3d-scene-node.md 6.1): "Opened
// as a Scene. Open as one Mesh", until it is taken or the scene changes. The
// drop that made the node leaves the way back (it knows the file and the
// document); the title pill shows it.

const notes = new Map<string, () => void>()
const listeners = new Set<() => void>()

function changed(): void {
    for (const fn of listeners) fn()
}

/** The node was opened as a Scene; `openAsMesh` swaps it for a Mesh node of the same file. */
export function noteOpenedAsScene(nodeId: string, openAsMesh: () => void): void {
    notes.set(nodeId, openAsMesh)
    changed()
}

export function sceneDropNote(nodeId: string): (() => void) | undefined {
    return notes.get(nodeId)
}

export function clearSceneDropNote(nodeId: string): void {
    if (notes.delete(nodeId)) changed()
}

export function onSceneDropNote(fn: () => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}
