// Scenes and scene views (docs/design/3d-scene-node.md, 4 and 7.2): the native
// SceneViewRegistry (src/core/scene/). A view holds mesh sources, each
// uploaded to the GPU once, and placements of them; a render draws one
// instanced draw a source over the cells the camera sees. No Scene node
// yet: tests and the bench drive it. A failed call returns null / false /
// -1 and leaves its reason for `lastError()`.

import type { OwnedId, OwnedTexture } from "./magerie-handles"
import type { MeshCamera } from "./magerie-mesh"
import type { EffectMotion } from "./magerie-effect"
import type { MeshControlInfo, MeshControlSpec } from "./magerie-rig"

/** A mesh object's rig (scene.rig): its joints with their sides, its
 *  controls as mesh.controls gives them, and its settings text (a template
 *  it carries, as mesh.info's settings). */
export interface SceneRig {
    joints: Array<{ id: number; name: string; side: "left" | "right" | "centre" }>
    controls: MeshControlInfo[]
    settings: string
}

/** What one render drew. cpuMs: the cull and the encode, not the GPU's work. */
export interface SceneViewStats {
  sources: number
  cells: number
  visibleCells: number
  instances: number
  visibleInstances: number
  draws: number
  triangles: number
  cpuMs: number
}

export interface SceneViewRenderOptions {
  width: number
  height: number
  /** 2 (default) or 1. */
  supersample?: number
  /** Unset fields frame the placed scene. */
  camera?: Partial<MeshCamera>
  /** False draws every cell. Default true. */
  cull?: boolean
}

/** An effect drawn into a scene render (magerie.effect, an effect id): its
 *  particles at `t` seconds (default its preview's time) along a test
 *  motion (default its preview's), moved to `at` (world metres). */
export interface SceneRenderEffect {
  id: string
  t?: number
  motion?: EffectMotion
  at?: [number, number, number]
}

/** A scene's render: a view's, and effects drawn as its glow sprites. */
export interface SceneRenderOptions extends SceneViewRenderOptions {
  effects?: SceneRenderEffect[]
}


/** What a glb's node tree is, and how the import rule opens it (6.1). */
export interface SceneGlbProbe {
  opensAsScene: boolean
  nodes: number
  roots: number
  meshes: number
  meshNodes: number
  instanced: number
  skinned: number
  lights: number
  cameras: number
}

/** What an import made. sourceTriangles counts each held mesh once;
 *  placedTriangles every placement's. */
/** importGlbAsync's end: the facts, or why not (cancelled by cancelImport). */
export type SceneImportResult = { facts: SceneImportFacts } | { error: string; cancelled: boolean }

/** A running import: reading the meshes, then building the view's surfaces
 *  and decoding its pictures; that phase's steps done of its total. */
export interface SceneImportProgress {
  phase: "reading" | "building"
  done: number
  total: number
}

export interface SceneImportFacts {
  objects: number
  folders: number
  meshObjects: number
  sets: number
  placements: number
  sources: number
  pictures: number
  sourceTriangles: number
  placedTriangles: number
}

export type SceneBox = { min: [number, number, number]; max: [number, number, number] }

export interface SceneInfo {
  /** Up on every change a save keeps (a wired object renamed for its node
   *  too, which redraws nothing). */
  revision: number
  contentRevision: number
  hash: string
  objects: number
  sources: number
  pictures: number
  placements: number
  sourceTriangles: number
  shownTriangles: number
  bounds: SceneBox | null
}

/** One object of the tree, parents first. placements: a set's count, 1 for
 *  a mesh object, 0 for a folder. shown: neither it nor a parent hidden. */
export interface SceneObjectRow {
  id: number
  parent: number | null
  name: string
  kind: "folder" | "mesh" | "set" | "effect" | "light"
  hidden: boolean
  shown: boolean
  /** The parent mesh's joint it hangs from, or null (the parent itself). */
  joint: string | null
  /** A wired object's Scene node input ("in-object-1"), or null (held). */
  port: string | null
  /** Its own place under its parent (or joint): glTF's order. */
  position: [number, number, number]
  rotation: [number, number, number, number]
  scale: [number, number, number]
  /** Its world place now (under its parents and joint). */
  world: [number, number, number]
  /** An effect object's effect. */
  effect?: SceneEffect
  /** A light object's light. */
  light?: SceneLightObject
  /** An effect's fire time in seconds (the Fire block); absent: unfired,
   *  it plays from the scene's start. */
  fire?: number
  /** A wired effect's length in seconds (one loop): what a fire plays once. */
  plays?: number
  /** A mesh object's clips (its rig's, in the order they were made), each
   *  with its length; absent with none. What the `play` op takes. */
  clips?: Array<{ name: string; seconds: number }>
  /** A mesh object's joint names (its rig's, in order), what the `parent`
   *  op's joint takes; absent with no rig. */
  joints?: string[]
  placements: number
  sources: number[]
}

export interface SceneSourceRow {
  id: number
  name: string
  triangles: number
  loaded: boolean
  /** A Mesh node's mesh on an Objects input: never saved with the scene. */
  wired: boolean
  /** A picture index a material slot, -1 for none. */
  pictures: number[]
  /** How each slot draws; past the end (or none): opaque white, one-sided. */
  looks: SceneLook[]
}

/** A clip playing on a mesh object over the scene's time, in seconds. It
 *  fades in over blendIn from the block before it on the same object. */
export interface SceneClipBlock {
    id: number
    object: number
    clip: string
    start: number
    length: number
    speed: number
    blendIn: number
}

/** A keyed field of an object: position [x, y, z], size (uniform),
 *  shown, or turn (degrees x y z). Between keys it eases by the earlier key's ease; outside them
 *  it holds. */
export type SceneKey =
    | { object: number; field: "position"; time: number; value: [number, number, number]; ease?: SceneKeyEase }
    | { object: number; field: "size"; time: number; value: number; ease?: SceneKeyEase }
    | { object: number; field: "shown"; time: number; value: boolean; ease?: SceneKeyEase }
    /** Degrees x y z, applied as set's turn is: y (heading), then x, then z. */
    | { object: number; field: "turn"; time: number; value: [number, number, number]; ease?: SceneKeyEase }
export type SceneKeyEase = "linear" | "smooth" | "hold"

/** A scene op (src/core/scene/SceneOps.h; docs/design/3d-scene-model.md, 6).
 *  Times are frames at the scene's fps; `at` also takes an event's name.
 *  An object is its id or its name. */
export type SceneOp =
    | { op: "set"; object: number | string; field: "position"; value: [number, number, number] }
    | { op: "set"; object: number | string; field: "turn"; value: number | [number, number, number] }
    | { op: "set"; object: number | string; field: "size"; value: number }
    | { op: "set"; object: number | string; field: "shown"; value: boolean }
    | { op: "set"; object?: "Scene"; field: "preset"; value: SceneLightPreset }
    | { op: "set"; object?: "Scene"; field: "sun.heading" | "sun.elevation" | "sun.strength"; value: number }
    | { op: "set"; object?: "Scene"; field: "sun.colour" | "sky.zenith" | "sky.horizon" | "sky.below" | "ambient.sky" | "ambient.ground"; value: [number, number, number] }
    | { op: "add"; type: "Effect"; effect?: SceneEffectKind | Partial<SceneEffect>; name?: string; at?: [number, number, number] }
    | { op: "effect"; object: number | string; effect: Partial<SceneEffect> }
    | { op: "add"; type: "Light"; light?: SceneLightKind | Partial<SceneLightObject>; name?: string; at?: [number, number, number] }
    | { op: "light"; object: number | string; light: Partial<SceneLightObject> }
    /** `sit`: its place under the new parent becomes nothing (it sits at
     *  the joint, a fireball in the palm); its turn and size are kept. */
    | { op: "parent"; object: number | string; hangsFrom: string | number | null; joint?: string; sit?: boolean }
    | { op: "key"; object: number | string; field: "position" | "size" | "shown" | "turn"; at: number | string; value?: [number, number, number] | number | boolean; ease?: SceneKeyEase }
    | { op: "play"; object: number | string; clip: string; at: number | string; length?: number; speed?: number; blendIn?: number }
    /** The Fire block: an effect held until `at` (a frame or an event's
     *  name), played once from it, letting go of its parent there; null
     *  takes it away. */
    | { op: "fire"; object: number | string; at: number | string | null }
    | { op: "mark"; name: string; at: number | string }
    /** The object's blocks playing clip `from` play `to` (its rig's clip
     *  renamed); the result says how many ({ blocks }). */
    | { op: "renameClip"; object: number | string; from: string; to: string }
    | { op: "time"; at?: number | string; fps?: number }
    | { op: "dump"; object?: number | string }

/** An effect object (src/core/scene/Scene.h, Effect): glow sprites at the
 *  scene's time. A glow flickers; a fireball is a hot core in a halo with a
 *  flame along its keyed path over the last `trail` seconds, tapering,
 *  wobbling and rising; a burst, from when it last turned shown, blooms a
 *  white-hot core that drops fast, throws sparks, and leaves slow embers
 *  for up to 1.3 s. Colours straight RGBA; size in metres across. */
/** "wired": an Effect node's effect on one of the Scene node's Objects
 *  inputs (its emitters are the node's; it comes only by wire). */
export type SceneEffectKind = "glow" | "fireball" | "burst" | "wired"
export interface SceneEffect {
    kind: SceneEffectKind
    size: number
    core: [number, number, number, number] | [number, number, number]
    edge: [number, number, number, number] | [number, number, number]
    trail: number
    seed: number
    /** The light it gives off at its heart (its colour between core and
     *  edge, following its flicker and a burst's flash): strength, 0 none. */
    light: number
    /** Metres; the light falls off to nothing there. */
    lightReach: number
}

/** A light object (docs/design/3d-scene-model.md, 7.1, L2): a point light,
 *  or a spot shining down its own -z, full inside cone x (1 - softness)
 *  degrees off its axis and none past cone. Colour RGB 0..1; strength the
 *  light at a metre, falling off smoothly to nothing at reach metres;
 *  flicker (0..1) wavers it, as fire does. Lit in scene.render. */
export type SceneLightKind = "point" | "spot"
export interface SceneLightObject {
    kind: SceneLightKind
    colour: [number, number, number]
    strength: number
    reach: number
    cone: number
    softness: number
    flicker: number
    seed: number
}

/** The scene's light presets: studio is the editor's light with no sky. */
export type SceneLightPreset = "studio" | "day" | "dusk" | "night"

/** What an op made or read. */
export interface SceneOpResult {
    preset?: SceneLightPreset
    name?: string
    object?: number
    block?: number
    start?: number
    length?: number
    time?: number
    frame?: number
    fps?: number
    text?: string
}

export interface SceneWiredRow {
  port: string
  name: string
  /** A Mesh node's snapshot id (the mesh port's handle); a Character's Mesh 1. */
  mesh?: string
  /** An Effect node's effect id (the effect port's handle), instead of a
   *  mesh: the object plays that effect. */
  effect?: string
  /** A material slot's picture: a texture id, null for none. */
  albedos?: Array<string | null>
  /** The light a material slot gives off, its colour in the picture: a texture id, null for none. A mesh with no UVs takes only a 1x1 one. */
  glows?: Array<string | null>
  /** A Skeleton's Character: its other meshes, in input order. The row
   *  stands one object of all its meshes (a source each). */
  others?: Array<{ mesh: string; albedos: Array<string | null>; glows?: Array<string | null> }>
}

export interface SceneLook {
  mode: "opaque" | "alphaTest" | "alphaBlend" | "additive"
  cutoff: number
  twoSided: boolean
  unlit: boolean
  /** Straight RGBA 0..1, linear as the file gives it. */
  color: [number, number, number, number]
  /** The picture's wrap, u then v (kept; drawn repeating for now). */
  wrap: ["repeat" | "clamp" | "mirror", "repeat" | "clamp" | "mirror"]
  /** The light it gives off by itself, linear RGB (0 for none). */
  glow: [number, number, number]
  /** That light's picture (an index into the scene's pictures), or -1. */
  glowPicture: number
}

export interface ScenePick {
  object: number
  /** The set's placement index, -1 for a single object. */
  placement: number
  distance: number
}

declare module "./magerie" {
  interface MagerieGlobal {
    sceneView?: {
      /** A new, empty view.
       *  @owns magerie.sceneView.release */
      create(): OwnedId | null
      /** Frees a view and its kept surfaces. False for an unknown id. */
      release(id: string): boolean
      /** How many views are live. */
      count(): number
      /** An editable mesh or a snapshot, read now, becomes a source; its
       *  index, or -1. albedo: a texture id drawn by the mesh's UVs. */
      addSource(id: string, meshId: string, albedo?: string): number
      /** 11 floats a placement: source, tx ty tz, qx qy qz qw, sx sy sz
       *  (glTF order: scale, rotate, move). False places nothing. */
      place(id: string, rows: Float32Array): boolean
      /** Every placement gone; the sources stay. */
      clear(id: string): boolean
      /** The culling cells' side in metres, X and Z (default 32). */
      setCellSize(id: string, metres: number): boolean
      info(id: string): { sources: number; placements: number; bounds: { min: [number, number, number]; max: [number, number, number] } | null } | null
      /** @owns magerie.gpu.releaseTexture */
      render(id: string, options: SceneViewRenderOptions): { textureId: OwnedTexture; width: number; height: number; camera: MeshCamera; stats: SceneViewStats } | null
      /** Why the last failed call failed. */
      lastError(): string
    }
    /** Scenes (src/core/scene/Scene.h): one per Scene node, objects in a
     *  tree over held meshes. Phase 1 is look-only: an import or a load
     *  makes one, an eye changes it. */
    scene?: {
      /** @owns magerie.scene.release */
      create(): OwnedId | null
      release(id: string): boolean
      count(): number
      bindNode(id: string, nodeId: string): boolean
      /** The import rule read from a glb's node tree; no mesh decoded. */
      probeGlb(bytes: ArrayBuffer | Uint8Array): SceneGlbProbe | null
      /** Replaces the scene with the file's. Null leaves it as it was. */
      importGlb(id: string, bytes: ArrayBuffer | Uint8Array): SceneImportFacts | null
      /** importGlb on a worker, the scene's GPU view prepared there too: the
       *  board never waits. The scene takes the result on the main thread,
       *  then `done`. Returns the import's number (0: not started, lastError). */
      importGlbAsync(id: string, bytes: ArrayBuffer | Uint8Array, done: (result: SceneImportResult) => void): number
      /** The scene's GPU view made on a worker (a reopened document's scene):
       *  its viewports draw nothing until it lands, then `done`. The job's
       *  number for importProgress / cancelImport, 0 when nothing to make. */
      prepareAsync(id: string, done?: (result: { ok: boolean; cancelled: boolean }) => void): number
      /** Lets go of the scene's GPU view and all else that can be made again;
       *  its content stays. A render or prepareAsync makes it again. */
      dropView(id: string): boolean
      /** A running import's phase and steps; null once it is done. */
      importProgress(importNumber: number): SceneImportProgress | null
      /** Stops a running import: its done says cancelled, the scene as it was. */
      cancelImport(importNumber: number): boolean
      /** The other scene's content, its held meshes shared. */
      copyFrom(id: string, fromId: string): boolean
      /** The .mscene: objects and tables, no meshes or pictures. */
      toBytes(id: string): ArrayBuffer | null
      /** The edit state now (objects, clip blocks, keys, events, fps, light),
       *  for undo; not the meshes, pictures or time. Release it when done. */
      capture(id: string): number | null
      /** The captured state put back, at the scene's time; false (lastError)
       *  for another scene's capture or when the meshes changed since. */
      restore(id: string, capture: number): boolean
      releaseCapture(capture: number): boolean
      load(id: string, bytes: ArrayBuffer | Uint8Array): boolean
      /** A held mesh as .mmesh. */
      sourceBytes(id: string, sourceId: number): ArrayBuffer | null
      loadSource(id: string, sourceId: number, bytes: ArrayBuffer | Uint8Array): boolean
      pictureBytes(id: string, index: number): { extension: "png" | "jpg"; bytes: ArrayBuffer } | null
      loadPicture(id: string, index: number, bytes: ArrayBuffer | Uint8Array): boolean
      info(id: string): SceneInfo | null
      objects(id: string): SceneObjectRow[] | null
      /** A mesh object's rig, its first rigged part's: controls stored,
       *  else `defaults` (a template's, by joint name), else an FK circle a
       *  joint. Null for no such mesh object or no rig. */
      rig(id: string, object: number, defaults?: MeshControlSpec[]): SceneRig | null
      sources(id: string): SceneSourceRow[] | null
      /** The Scene node's wired Mesh inputs, one row a port. A new port
       *  stands a new object beside the rest; a known one takes the new
       *  mesh (new pictures only swap textures); a port left out goes.
       *  True when the stage changed. */
      setWired(id: string, rows: SceneWiredRow[]): boolean
      /** A clip block on a mesh object: its id, or 0 (no mesh object by
       *  that id, or a length not above 0). */
      addClipBlock(id: string, block: { object: number; clip: string; start: number; length: number; speed?: number; blendIn?: number }): number
      removeClipBlock(id: string, blockId: number): boolean
      /** Hangs the object from the parent (null: the scene) or from one of
       *  the parent mesh's joints, keeping its own place, now under it.
       *  False for a parent under the object or a joint the rig lacks. */
      setParent(id: string, objectId: number, parentId: number | null, joint?: string): boolean
      /** One op; null with lastError when it fails (and changes nothing). */
      apply(id: string, op: SceneOp): SceneOpResult | null
      /** The scene as text, or one object's subtree. */
      dump(id: string, objectId?: number): string | null
      /** A key (one a field a time; the same time replaces). The field takes
       *  its keyed value at once. Not saved yet. */
      setKey(id: string, key: SceneKey): boolean
      removeKey(id: string, objectId: number, field: "position" | "size" | "shown" | "turn", time: number): boolean
      keys(id: string): SceneKey[] | null
      /** A named moment ("release", "hit"); a name again moves it. Not saved yet. */
      setEvent(id: string, name: string, time: number): boolean
      removeEvent(id: string, name: string): boolean
      events(id: string): Array<{ name: string; time: number }> | null
      /** Its own place under its parent (or joint); a field left out stays. */
      setPlace(id: string, objectId: number, place: { position?: [number, number, number]; rotation?: [number, number, number, number]; scale?: [number, number, number] }): boolean
      clipBlocks(id: string): SceneClipBlock[] | null
      /** The shown effects' glow sprites at the scene's time, in draw order:
       *  where each is and how big. */
      sprites(id: string): Array<{ at: [number, number, number]; size: number }> | null
      /** The scene's time in seconds: each mesh object with blocks takes
       *  its pose there. True when a body took a new pose. */
      setTime(id: string, seconds: number): boolean
      /** The eye. False for an unknown object or no change. */
      show(id: string, objectId: number, shown: boolean): boolean
      /** An object's box (a folder's subtree), or the shown scene's. */
      bounds(id: string, objectId?: number): SceneBox | null
      /** What pixel (x, y) of a render with these options shows. */
      pick(id: string, options: { width: number; height: number; x: number; y: number; camera?: Partial<MeshCamera> }): ScenePick | null
      /** With no camera, frames the scene's bounds (an effect too).
       *  @owns magerie.gpu.releaseTexture */
      render(id: string, options: SceneRenderOptions): { textureId: OwnedTexture; width: number; height: number; camera: MeshCamera; stats: SceneViewStats } | null
      lastError(): string
    }
  }
}
