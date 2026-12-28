// The scene module's public types.

/** A saved scene's readers (app/scenePersistence.ts): its .mscene, each
 *  held mesh by source id, each picture by index; null when missing. */
export interface ParkedScene {
    scene: () => ArrayBuffer | null
    source: (sourceId: number) => ArrayBuffer | null
    picture: (index: number) => ArrayBuffer | null
}

/** A node's import on a worker (startSceneImport): running, by the native
 *  import's number (magerie.scene.importProgress), or how it ended when the
 *  file did not open. A reopened scene's view is made on a worker too, as a
 *  running state with no Cancel (`cancelable` false). */
export type SceneImportState =
    | { kind: "running"; number: number; cancelable: boolean }
    | { kind: "failed" | "cancelled"; error: string }

/** A Mesh node's mesh, a Skeleton's Character or an Effect node's effect
 *  on one of the Scene node's Objects inputs: one object each. */
export type SceneWiredInput = {
    /** The Scene node's input (in-object-n). */
    port: string
    name: string
} & ({
    /** The mesh port's snapshot id; a Character's Mesh 1. */
    mesh: string
    /** A material slot's picture, a texture id (null none), by slot. */
    albedos: Array<string | null>
    /** The light a slot gives off, a texture id (null none), by slot. */
    glows?: Array<string | null>
    /** A Character's other meshes, in input order, in the same object. */
    others?: Array<{ mesh: string; albedos: Array<string | null>; glows?: Array<string | null> }>
} | {
    /** An Effect node's effect id: the object plays it. */
    effect: string
})
