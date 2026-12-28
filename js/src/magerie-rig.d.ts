// Rig controls and the kept pose (docs/design/3d-rig-controls.md;
// src/core/mesh/controls, src/core/mesh/anim/Pose.h): a template's control
// spec, a control as magerie.mesh.controls gives it, the controls' own
// values (magerie.mesh.controlPose) and a joint off rest (MeshInfo.pose).
// Types only: the functions are magerie.mesh's (magerie-mesh.d.ts).

/** One of a template's controls (assets/skeleton-templates/*.json
 *  "controls"): an FK one by the joint it drives, an IK limb by its chain
 *  (its pole made with it), a hand's curl by the hand and its fingers. A
 *  left one's twin is made too. */
export type MeshControlSpec = MeshFkControlSpec | MeshIkControlSpec | MeshCurlControlSpec

export interface MeshFkControlSpec {
  kind?: "fk"
  joint: string
  /** Shown in lists; the joint's name by default. */
  name?: string
  shape?: MeshControlShape
  /** "joint": drawn in the joint's frame (its orient); "world": level with the ground at rest. */
  frame?: "joint" | "world"
  /** Times the skeleton's size; 1 by default. */
  size?: number
  group?: MeshControlGroup
  /** Free to move as well as turn (the root and the body). */
  move?: boolean
}

/** A two-bone limb placed by IK: the square at its end, and its pole. */
export interface MeshIkControlSpec {
  kind: "ik"
  name: string
  /** Root, middle and end joints (arm, forearm, hand). */
  chain: [string, string, string]
  /** The pole control's name. */
  pole: string
  /** The pole's side of a straight rest limb, mesh axes; the rest bend's own side when it agrees. */
  poleDir?: [number, number, number]
  /** The limb's mode at rest; "fk" by default. */
  mode?: "ik" | "fk"
  /** A foot's toe joint: the control rolls, rocks and taps its toes. */
  toe?: string
  shape?: MeshControlShape
  size?: number
  poleSize?: number
  group?: MeshControlGroup
}

/** A hand's curl and spread: [x, y, z] degrees on each finger joint's channels at 1. */
export interface MeshCurlControlSpec {
  kind: "curl"
  name: string
  /** The hand: where the gear is drawn. */
  joint: string
  curl?: Record<string, [number, number, number]>
  spread?: Record<string, [number, number, number]>
  shape?: MeshControlShape
  size?: number
  group?: MeshControlGroup
}

/** A control's own values in the kept pose (ik, pole, curl): each an offset from rest. */
export interface MeshControlValue {
  control: string
  /** An ik control's end or a pole's point, moved from rest in the skeleton root's frame. */
  move: [number, number, number]
  /** An ik control's end turn from rest. */
  turn: [number, number, number, number]
  /** A foot's roll, rock and toe tap, degrees. */
  roll: number
  rock: number
  toeTap: number
  /** A hand's curl and spread, 0 to 1 of the template's. */
  curl: number
  spread: number
  /** The limb in IK; null for the control's own default. */
  ik: boolean | null
}

/** A pose op's entry for a control (MeshControlValue's fields, each optional). */
export interface MeshControlSet {
  control: string
  move?: [number, number, number]
  turn?: [number, number, number, number]
  roll?: number
  rock?: number
  toeTap?: number
  curl?: number
  spread?: number
  ik?: boolean
}

export type MeshControlShape = "circle" | "square" | "cube" | "sphere" | "pin" | "arrows4" | "arrow" | "diamond" | "gear"
/** extras: joints the template does not name (an imported rig's own, kept by a conform). */
export type MeshControlGroup = "body" | "arms" | "legs" | "hands" | "face" | "props" | "extras"
/** fk: a joint's own; ik: a limb's hand or foot square; pole: its elbow or knee; curl: a hand's fingers. */
export type MeshControlKind = "fk" | "ik" | "pole" | "curl"

/** A control as magerie.mesh.controls gives it. */
export interface MeshControlInfo {
  /** Stable once stored; 0 for one shown from a template's defaults. */
  id: number
  name: string
  kind: MeshControlKind
  /** The joints it drives, by id: an ik or pole control its chain, a curl the hand then its fingers. */
  drives: number[]
  shape: MeshControlShape
  frame: "joint" | "world"
  size: number
  group: MeshControlGroup
  side: "left" | "right" | "centre"
  move: boolean
  /** ik: its pole control; pole: its ik control. */
  pole?: string
  /** ik: the limb's mode at rest. */
  ik?: boolean
  /** ik: a foot's toe joint id. */
  toe?: number
  poleDir?: [number, number, number]
  /** curl: degrees on each driven joint (the hand's first, zero). */
  curl?: Array<[number, number, number]>
  spread?: Array<[number, number, number]>
}

/** A joint off rest in the kept pose. */
export interface MeshJointPose {
  joint: number
  name: string
  turn: [number, number, number, number]
  move: [number, number, number]
}

/** A keyed clip's ease toward its next key (src/core/mesh/anim/Keys.h). */
export type MeshKeyEase = "linear" | "smooth" | "hold"

/** A keyed clip as magerie.mesh.keyedClips gives it: each channel's key
 *  frames and eases (0 linear, 1 smooth, 2 hold), by frame. */
export interface MeshKeyedClip {
  name: string
  fps: number
  /** Frames 0 to frames - 1. */
  frames: number
  loop: boolean
  joints: Array<{ joint: number; name: string; frames: number[]; eases: number[] }>
  controls: Array<{ control: string; frames: number[]; eases: number[] }>
}

// The skeleton family: templates, the map and conform from a body, stock poses
// and their check, a joint as the mesh gives it, and the bind op's report.
// Moved from magerie-mesh.d.ts (its 1500-line cap) as they were.

/** How a template's joints are oriented: the primary axis down the bone
 *  (to the joint's `aim`), the secondary leaning toward `up`. Defaults
 *  +Y, +Z and [0, 0, 1]. */
export interface MeshTemplateOrient {
  primary?: "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z"
  secondary?: "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z"
  up?: [number, number, number]
}

/** A body joint a template joint comes from: at one, between two (`t` of
 *  the way, default 0.5), its weights from the joint it is placed at (the
 *  nearer one of two) unless `weights` names another or null. `{ weights }`
 *  alone: placed by the template's proportions, weighted from that joint.
 *  `weights` as a list: every one of those body joints' weight goes to
 *  this joint (an eye and the lid bone that holds its skin), the first
 *  leading. */
export type MeshMapEntry = string | null | { at: string; weights?: string | string[] | null } | { between: [string, string]; t?: number; weights?: string | string[] | null } | { weights: string | string[] }

/** A skeleton map file's content (assets/skeleton-templates/maps): body
 *  names are `prefix` + the name given, or the name alone. */
/** proposeMap's answer: the map's `joints` and `keep`, and how each
 *  entry was found. `distance`: the body joint from the template's place,
 *  a share of the height. `unused`: body joints the map leaves out, with
 *  their nearest mapped ancestor (a weighted one's weight folds there unless
 *  kept). `alternatives`: other joints that named the same role. */
export interface MeshMapProposal {
  joints: Record<string, MeshMapEntry>
  keep?: MeshSkeletonMap["keep"]
  prefix: string
  left: "+x" | "-x"
  matched: Array<{ template: string; body: string; by: "name" | "chain" | "position" | "mirror"; distance: number; weighted: boolean }>
  unplaced: string[]
  unused: Array<{ joint: string; weighted: boolean; under: string | null }>
  alternatives: Array<{ template: string; chosen: string; others: string[] }>
}

export interface MeshSkeletonMap {
  prefix?: string
  joints: Record<string, MeshMapEntry>
  /** Body joints kept as extra joints, each with its unnamed descendants
   *  (a tail, a braid, a cloth flap, the face): a name or a pattern with *
   *  (the prefix tried first), or { under: body joint } for every joint
   *  below it. A kept joint keeps its place, frame, weights and motion and
   *  hangs from its nearest named ancestor's new joint; one with no weight
   *  or motion at or below it is dropped. */
  keep?: Array<string | { under: string }>
}

export interface MeshConformReport {
  /** plane: "mesh" when the skin mirrors across x = 0 (the middle is 0 and,
   *  symmetric, every joint pair and centre joint is made exact there, kept
   *  joints too: snapped how many, the farthest moved), else "joints" (the
   *  middle their mean, kept joints as the body had them). The skin
   *  mirrors when 99% of its shown vertices have a twin there: `mirrored`
   *  of `shown` (hidden parts do not count, as in the mesh tools). */
  fit: {
    mapped: number; proportional: number; extrapolated: number; pairs: number; middle: number; worstAsymmetry: number; worstPair: string | null; scale: number
    plane: "mesh" | "joints"; mirrored: number; shown: number; snapped: number; worstSnap: number
    /** The farthest a mapped joint ended up from the body joint it came
     *  from, at rest: symmetric puts a centre joint on the middle ("middle")
     *  and splits a pair's difference ("pair"). `moved`: mapped joints off
     *  by more than 1/10000 of the body's height. */
    restMove: { worst: number; joint: string | null; why: "middle" | "pair" | ""; moved: number }
    /** Symmetric: centre joints the map feeds from one bone of a body pair
     *  (the first 8, and how many): on the middle they sit half the pair's
     *  width from that bone; the map wants { between: [bone, twin] }. */
    centreFromPair: Array<{ joint: string; bone: string; twin: string }>
    centreFromPairs: number
    /** `matchRest`: the template's limb joints turned so each bone points
     *  the template's way at rest (how many, the most one turned in degrees
     *  and which), the skin baked there (the clips dropped: dropped.clips);
     *  `stayed`: vertices with no weight, left where they were. All 0 when
     *  not asked. */
    matchRest: { joints: number; worstTurn: number; joint: string | null; stayed: number }
    /** The fingers (and toes) fitted to their own skin, unless the op says
     *  fitDigits: false. A digit is a chain of two or more joints, one of
     *  three or more such chains from one joint (the hand). The first joint
     *  goes to the middle of the ring where the digit's skin meets the
     *  hand's; each next on the digit's middle where its weight blends with
     *  the one before, and a last joint with no weight of its own to the
     *  digit's tip. `chains` found,
     *  `fitted` (a chain with too few vertices of its own is left, named in
     *  `skipped`), `tips` last joints put at a tip, `moved` joints moved
     *  over 0.1 mm, the farthest (metres) and which. */
    digits: { chains: number; fitted: number; tips: number; moved: number; worst: number; joint: string | null; skipped: string[] }
  }
  /** Template joints the map gave no place: placed by the template's proportions. */
  unmapped: string[]
  /** Each template joint fed from a body joint, and that body joint: Pose
   *  Check's `before.map`. */
  from: Record<string, string>
  /** Body joints the map names that this body lacks (their template joints are placed by proportion). */
  missing: string[]
  /** Joints with no weight that rested past a quarter of the body's height
   *  from their parent (an attachment point a file keeps at its origin and
   *  only a clip carries to the hand), placed where the template puts them
   *  on this body, or at their parent when the template has no such joint. */
  placedOnBody: string[]
  /** Extra joints the map's keep held on to, counted by the template joint each chain hangs from. */
  /** `forMotion`: of those, bones the map does not name kept because they
   *  carry weight and move on their own in a clip (folded, the weight would
   *  sit on a joint their motion never reaches). */
  kept: { joints: number; forMotion: number; under: Record<string, number> }
  /** The template's twist and face joints: fed from a body joint the map
   *  names, or placed (a twist joint on its limb sharing its weight, a face
   *  joint by proportion with no weight). */
  twist: { joints: number; fed: number; placed: number }
  face: { joints: number; fed: number; placed: number }
  weights: {
    vertices: number
    underWeightedBefore: number
    /** Vertices that lost over 1% of their weight to a body joint with no heir. */
    lost: number
    unweighted: number
    split: number
    merged: number
    /** Weighted body joints with no heir (twist and helper bones) folded
     *  into the new joint of their nearest named ancestor, counted by it. */
    folded: number
    foldedInto: Record<string, number>
    /** Body joints with no heir, no weight and no motion: dropped. */
    helpers: number
    /** Body joints with no entry whose weight went to their nearest mapped ancestor's joints: the first 16, and how many. */
    viaAncestor: string[]
    viaAncestorCount: number
    /** The first 16. */
    orphaned: string[]
    /** Template joints no vertex took. */
    empty: string[]
    /** Of those, the ones the map sends a body joint's weight to (fed, not
     *  placed): the body's weight sat on another bone, so turning them moves
     *  nothing. A fault: name the other bone in the entry's weights list. */
    emptyFed: string[]
    lostVertices: number[]
  }
  /** The body's clips on the new joints, carried by the world: each new
   *  joint goes where its body joint takes it, so motion on body joints
   *  with no one-to-one heir (a root's walk, a second spine's turn) reaches
   *  the joints below them. */
  clips: {
    carried: number
    tracks: number
    /** Body joints with motion and no one-to-one heir whose motion reaches
     *  the new joints below them: how many, the first 16. */
    composed: number
    composedFrom: string[]
    /** Body joints with motion that reaches no new joint (none below them
     *  stands on the body): how many, the first 16, and how many of those
     *  moved, not only turned. */
    lost: number
    lostFrom: string[]
    lostTranslations: number
    /** Twist joints carried from the body's twist bones: their own track
     *  with the share the engine adds taken out, so they turn as carried. */
    twistTracks: number
    /** Each clip, every frame, on the body and on the new skeleton: the
     *  farthest any new joint is from where its body joint takes it, in
     *  the mesh's units, and where. Past 0.0001 is a fault. */
    drift: { worst: number; joint: string | null; clip: string | null; frame: number }
    /** The animation's survival by the skin: each clip, every frame, the
     *  shown vertices posed on the body before and after; the farthest one
     *  moved (mesh units), the body joint weighting it most, its part, and
     *  how many vertices and frames were measured. */
    skinDrift: { worst: number; vertex: number; joint: string | null; part: string | null; clip: string | null; frame: number; vertices: number; frames: number }
  }
  /** joints: the body joints that became no new joint (no entry placed at
   *  or weighted from them, not kept); clips: the body's clips dropped
   *  (only by matchRest with dropClips; otherwise every clip comes
   *  across); controls: the body's rig controls went. */
  dropped: { joints: number; clips: number; controls: boolean }
}

/** A stock pose: each joint's turn in degrees about its orient's axes; a
 *  left joint's turn mirrors to its right twin unless `mirror` is false. */
export interface MeshStockPose {
  name: string
  turns: Record<string, [number, number, number]>
  mirror?: boolean
}

/** Pose Check's choices. `hidden`: count hidden parts too (default: shown
 *  parts only). `floor`: how far past its line a fault must be to count, 0
 *  at the line (a stretch past 1.6 times, a crush under 0.4, a spike past
 *  its reach, a triangle turned over), 0.25 a quarter past. `before`: the
 *  body as it was before a conform (a mesh id: a copy kept from then) and
 *  the conform's report `from`; each pose is put on that old skeleton too
 *  (each template joint's turn given to the body joint it came from) so the
 *  answer says which faults the conform added. */
export interface MeshPoseOptions {
  hidden?: boolean
  floor?: number
  before?: { mesh: string; map: Record<string, string> }
}

/** One pose's faults. Compared (options.before): `added`, the vertices at
 *  fault now that were not before, by kind (a vertex in each kind it is),
 *  and `before`, the old body's own count. `parts`: each part's vertices at
 *  fault (and, compared, how many the conform added). */
export interface MeshPoseFaults {
  name: string; flipped: number; stretched: number; crushed: number; spikes: number; worstStretch: number; worstCrush: number; sample: number[]
  added?: { vertices: number; flipped: number; stretched: number; crushed: number; spikes: number }
  before?: { faults: number; vertices: number }
  parts: Array<{ name: string; vertices: number; added?: number }>
}

/** magerie.mesh.poseCheck's answer: weight faults by number, the first 16
 *  vertex indices of each kind beside them. `hidden` and `floor` as asked. */
export interface MeshPoseCheck {
  rest: { unweighted: number; underWeighted: number; crossSide: number; far: number; sample: number[] }
  poses: MeshPoseFaults[]
  /** Poses not posed: they turn joints this skeleton does not have (the
   *  first 16 named, and how many). The rest check and the other poses
   *  still answer, so a template's poses on a body's own skeleton give its
   *  rest figures before a conform. */
  skipped: Array<{ name: string; missing: string[]; missingCount: number }>
  faults: number
  hidden: boolean
  floor: number
}

/** magerie.mesh.posePreview's answer: the body in one stock pose as a new
 *  mesh (the caller releases it), the pose's faults, and each vertex at
 *  fault's posed place to mark (x, y, z each). */
export interface MeshPosePreview extends MeshPoseFaults {
  mesh: string
  faults: number
  vertices: number
  hidden: boolean
  floor: number
  /** The vertices at fault, posed (x, y, z each); compared, only the ones
   *  the conform added. */
  marks: number[]
  /** Compared: the vertices at fault the body had already, posed. */
  kept: number[]
}

export interface MeshTemplateJoint {
  name: string
  parent?: string
  at: [number, number, number]
  /** The joint its bone aims at (default its first child), a direction, or null for its parent's frame. */
  aim?: string | [number, number, number] | null
  /** Where its secondary axis leans; default the template's. */
  up?: [number, number, number]
  /** Its frame given outright, [x, y, z, w], over the rules. */
  orient?: [number, number, number, number]
  rotateOrder?: "XYZ" | "YZX" | "ZXY" | "XZY" | "YXZ" | "ZYX"
  /** A twist joint: it turns `share` of `from`'s turn about its own bone. */
  twist?: MeshJointTwist
  /** "face" for the face set (the report counts it). */
  group?: string
}

/** A twist joint's rule: `share` (-4..4) of joint `from`'s turn about the
 *  twist joint's bone (its parent's place to its own) is added to its turn,
 *  so a clip keyed on the limb turns it; an export bakes it into keys.
 *  `bend`: the share is of `from`'s whole turn (an elbow's or knee's
 *  helper under `from`'s parent, holding the crease at half the bend). */
export interface MeshJointTwist {
  from: string
  share: number
  bend?: boolean
}

/** A joint as info reports it. `id` is stable across edits; `side` comes
 *  from the name, never stored. */
export interface MeshJointInfo {
  id: number
  name: string
  parent: string | null
  parentId: number | null
  at: [number, number, number]
  /** The editing frame, [x, y, z, w]. */
  orient: [number, number, number, number]
  rotateOrder: "XYZ" | "YZX" | "ZXY" | "XZY" | "YXZ" | "ZYX"
  side: "centre" | "left" | "right"
  twist?: MeshJointTwist
  /** How it may turn (the jointMotion op); absent: freely. */
  motion?: MeshJointMotion
}

/** A joint's motion, degrees on the channels of its turn in its orient
 *  frame: a hinge turns about one axis within min to max, a ball about any,
 *  each channel within its min to max. */
export type MeshJointMotion =
  | { kind: "hinge"; axis: "x" | "y" | "z"; min: number; max: number }
  | { kind: "ball"; min: [number, number, number]; max: [number, number, number] }

/** What an op did. `edit` is false for a selection: no undo step. */
/** The bind op's report (MeshOpOutcome.bind). */
export interface MeshBindReport {
  method: "geodesic" | "heat"
  vertices: number
  joints: number
  /** Vertices left with no joint. */
  unweighted: number
  unweightedVertices: number[]
  /** Joints no vertex took. */
  noSkin: string[]
  /** Joints whose bone no part of the solid touches (geodesic). */
  outside: string[]
  /** Pieces bound by a fallback. */
  fellBack: number
  resolution: number
  milliseconds: number
  notices: string[]
}
