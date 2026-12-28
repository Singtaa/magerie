// Meshes (docs/design/3d-mesh.md): the native MeshRegistry (src/core/mesh/).
// An editable mesh ("meshedit_<n>", one per Mesh node) changes only through
// op records (`apply`), so the editor, undo, Record Mode, agents and the
// geometry nodes share one vocabulary. A snapshot ("mesh_<n>") is an
// immutable, refcounted copy: the Mesh port's value. A failed call returns
// null / false and leaves its reason for `lastError()`.

import type { OwnedId, OwnedTexture } from "./magerie-handles"
import type { MeshControlSpec, MeshFkControlSpec, MeshIkControlSpec, MeshCurlControlSpec, MeshControlValue, MeshControlSet, MeshControlShape, MeshControlGroup, MeshControlKind, MeshControlInfo, MeshJointPose, MeshKeyEase, MeshKeyedClip, MeshBindReport, MeshTemplateOrient, MeshMapProposal, MeshSkeletonMap, MeshConformReport, MeshStockPose, MeshPoseOptions, MeshPoseCheck, MeshPosePreview, MeshTemplateJoint, MeshJointTwist, MeshJointInfo } from "./magerie-rig"
import type { MeshModifyOp, MeshModified, MeshMergePiece, MeshMerged, MeshBakeOptions, MeshBakeHigh } from "./magerie-modify"
import type { MeshTorsoSettings, MeshTorsoProfile, MeshArmSettings, MeshLegSettings, MeshHandSettings, MeshFootSettings, MeshHeadSettings, MeshWeaponSettings, MeshHandGrip, MeshHeadLoop, MeshBodySocket, MeshBodyFacts } from "./magerie-body"

/** The six primitives. */
export type MeshShape = "cube" | "sphere" | "cylinder" | "cone" | "torus" | "plane"

/** A primitive's settings: each shape reads its own (cube and plane: size,
 *  subdivisions; sphere: radius, segments, rings; cylinder and cone: radius,
 *  height, segments; torus: radius, tube, segments, rings). Metres. */
export interface MeshPrimitiveSettings {
  size?: number
  radius?: number
  height?: number
  tube?: number
  segments?: number
  rings?: number
  subdivisions?: number
}

/** One vertex's joints: [joint, weight] pairs, a joint the index of a
 *  skeleton's joint from 0 or, once the mesh has a skeleton, its name. */
export type MeshWeights = Array<[number | string, number]>

/** One op record (src/core/mesh/MeshOps.h). Ids, never indices. */
export type MeshOp =
  /** Replaces the mesh with the shape. With add, the shape goes in with
   *  what is there (its own linked part, touching nothing): made holds its
   *  ids. With part "new" it is a submesh of its own, named for the shape
   *  ("Cube", "Cube 2"), and the whole selection. It stands where it was built unless beside: then
   *  past the mesh's +X side, a quarter of its own width away. */
  | { op: "primitive"; shape: MeshShape; settings?: MeshPrimitiveSettings; add?: boolean; beside?: boolean; part?: "new" }
  /** Replaces the mesh with a body part built from its dials (docs/design/
   *  3d-body-parts.md; an arm grows on the mesh at its shoulder sockets, a leg at its hips): quads, UVs, a skeleton, weights, and open sockets
   *  whose rims carry the named number socket.<name> (their place from 1).
   *  A settings key the part does not read is refused. Answers body. */
  | { op: "bodyPart"; part: "torso"; settings?: MeshTorsoSettings; profile?: MeshTorsoProfile } | { op: "bodyPart"; part: "arm"; settings?: MeshArmSettings } | { op: "bodyPart"; part: "leg"; settings?: MeshLegSettings } | { op: "bodyPart"; part: "hand"; settings?: MeshHandSettings } | { op: "bodyPart"; part: "foot"; settings?: MeshFootSettings } | { op: "bodyPart"; part: "head"; settings?: MeshHeadSettings } | { op: "bodyPart"; part: "weapon"; settings?: MeshWeaponSettings }
  /** With symmetry and verts, the twins of the named vertices follow mirrored (MeshSymmetry.h). */
  /** With soft and verts, the vertices within its radius move too, a share each by its falloff (MeshShaping.h). */
  | { op: "transform"; verts?: number[]; translate: [number, number, number]; pivot?: [number, number, number]; symmetry?: MeshSymmetryAxis; soft?: MeshSoftRecord }
  | { op: "transform"; verts?: number[]; matrix: number[]; pivot?: [number, number, number]; symmetry?: MeshSymmetryAxis; soft?: MeshSoftRecord }
  | { op: "clear" }
  /** Each kind takes ids or "all"; edges also take the loop or ring through an edge (or several); parts, those parts' faces. A hidden or locked part's elements are never selected. */
  | { op: "select"; verts?: number[] | "all"; edges?: number[] | "all" | { loop: number | number[] } | { ring: number | number[] }; faces?: number[] | "all"; parts?: number[]; mode?: "set" | "add" | "remove" }
  /** That kind's selection now, grown, shrunk, made its whole linked parts, or inverted: it becomes the selection. */
  | { op: "select"; grow: MeshSelectKind } | { op: "select"; shrink: MeshSelectKind } | { op: "select"; linked: MeshSelectKind } | { op: "select"; invert: MeshSelectKind }
  /** The vertices or faces with no mirror twin across the axis's plane
   *  (default x): where the two sides differ. Answers unpaired, the count. */
  | { op: "select"; unpaired: "verts" | "faces"; axis?: MeshSymmetryAxis; tolerance?: number }
  /** Lays out the faces' UVs (every face when none are named). box: each
   *  face takes the side of a box it faces, Y up on the walls. cylinder: the
   *  faces wrapped round axis (default "y") through the middle of their
   *  bounds, u the angle (one turn a picture's width), v along the axis.
   *  One picture every size metres (default 1), centred on the origin; or
   *  rect [u0, v0, u1, v1]: the named faces fitted together into that part
   *  of the picture, edge to edge (an atlas is an island a call). */
  | { op: "uv"; projection: "box"; faces?: number[]; size?: number; rect?: [number, number, number, number] }
  | { op: "uv"; projection: "cylinder"; axis?: "x" | "y" | "z"; faces?: number[]; size?: number; rect?: [number, number, number, number] }
  /** The UV islands (faces joined through edges with one UV on both sides)
   *  laid out again in `rect` (default the whole picture), every island at
   *  the same size a metre: the largest that fits, or `density` (the part of
   *  the picture's width one metre spans; refused when it does not fit).
   *  `scales` sizes islands apart from the rest: an island holding one of
   *  an entry's faces at that many times the common size (a face 1.5, a
   *  sole 0.5), the first entry for a face winning.
   *  `margin` (default 0.01 of the picture) is the gap between islands, half
   *  of it in from the rect's edge. `rotate` (default true) lets an island
   *  turn a quarter where that packs tighter; none is mirrored. `faces`
   *  absent means every face; faces left out keep their UVs. A mirrored
   *  pair stacked in the picture (twins across `symmetry`, default X, each
   *  corner at its twin's UV, as Mirror leaves them) is placed once and
   *  stays stacked; `stack: false` lays them apart, and `unstack` takes
   *  the islands of those faces out of their pairs (the UV Editor's
   *  Unstack). The answer's `packed` says what it did. */
  | { op: "pack"; faces?: number[]; rect?: [number, number, number, number]; margin?: number; rotate?: boolean; density?: number; scales?: MeshIslandScale[]; stack?: boolean; unstack?: number[]; symmetry?: MeshSymmetryAxis; hard?: boolean }
  /** Mark Seam (`mark`) and Clear Seam (`clear`) on edges, either or both. */
  | { op: "seam"; mark?: number[]; clear?: number[] }
  /** The faces (every face when absent) cut along seams and borders,
   *  each piece flattened by LSCM (a piece that is no disc split by the
   *  way its faces point first), each island turned so the mesh's `up`
   *  runs up the picture (+v; default "y", and then a piece lying across Y,
   *  a cap or a sole, stands with -Z up), then packed as `pack` does into
   *  `rect` at `density`, never turned unless `rotate` is true. One
   *  island's faces into a rect of its own stay in that box, upright,
   *  when a dial changes the mesh. A piece whose
   *  mirror across `symmetry` (default X) is another piece is flattened
   *  once: the + side's, its twin taking its UVs corner for corner, so the
   *  halves stay stacked (`stack: false` lays them apart). The answer's
   *  `unwrapped` and `packed` say what it did. */
  | { op: "unwrap"; faces?: number[]; margin?: number; rotate?: boolean; stack?: boolean; symmetry?: MeshSymmetryAxis; up?: "x" | "-x" | "y" | "-y" | "z" | "-z"; rect?: [number, number, number, number]; density?: number; scales?: MeshIslandScale[] }
  /** Every corner of the faces to u' = a u + c v + e, v' = b u + d v + f:
   *  `matrix` is [a, b, c, d, e, f]. */
  | { op: "uvTransform"; faces?: number[]; matrix: [number, number, number, number, number, number] }
  /** The UV Editor's Flip: each island the faces are in mirrored across its
   *  own middle, `axis` "u" (left for right, the default) or "v". */
  | { op: "uvFlip"; faces: number[]; axis?: "u" | "v" }
  /** Faces drawn smooth or flat (`smooth`), and hard edges inside smooth
   *  faces: `sharp` marks edges and `soft` unmarks them, or `angle`
   *  (degrees, 0 to 180) marks every edge of the faces whose two faces turn
   *  by more and unmarks the rest. A smooth corner takes the normals only of
   *  the faces it reaches without crossing a hard edge; the .glb carries
   *  them. At least one of smooth, sharp, soft, angle. */
  | { op: "shade"; smooth?: boolean; faces?: number[]; sharp?: number[]; soft?: number[]; angle?: number; symmetry?: MeshSymmetryAxis }
  /** Authored normals, a normal a corner (docs/design/3d-vertex-normals.md),
   *  each starting from the normal the corner draws with now. `radiate`:
   *  out from `from` (default the faces' middle), mixed in by `blend`
   *  (0 to 1, default 1), then tipped up by `lift`. `lean`: toward
   *  `direction` by `blend`. `angle`: each corner the mean of the faces at
   *  its vertex within `angle` degrees of its own (default 30). `clear`:
   *  back to the normals the faces and hard edges give. `faces` limits it
   *  (all, when left out); the .glb, the Bake and the view draw them. */
  | { op: "normals"; mode: "radiate" | "lean" | "angle" | "clear"; from?: [number, number, number]; offset?: [number, number, number]; direction?: [number, number, number]; blend?: number; lift?: number; angle?: number; faces?: number[] }
  /** The faces' part (every shown, unlocked face when none are named): a
   *  whole number, 0 to 65535, 0 until set, or "new" for the lowest unused
   *  number (named "Part n" unless named). A part is what a material goes
   *  on: Bake's Part map shows it, and elements() and arrays() read it back.
   *  A hidden or locked part's faces are refused. Answers part. */
  | { op: "part"; part: number | "new"; faces?: number[]; name?: string }
  /** Split at Selected Loops: the faces flood without crossing the edges
   *  (the selected ones when none are named) or a part's edge, and each
   *  piece of a part the loops cut apart becomes a submesh, "<name> 1",
   *  "<name> 2" (the part's own name unless named), the most faces first.
   *  The first keeps the part's number; the rest are new parts like it.
   *  An edge that closes no loop parts nothing; when nothing parts, it
   *  fails with the reason and changes nothing. Geometry unchanged; one
   *  undo step. Answers parts: the new part numbers. */
  | { op: "splitAtLoops"; edges?: number[]; name?: string }
  /** The parts table, one undo step. set: names parts, says which pieces
   *  swap (group, variant), hides, shows, locks or unlocks them. order: the
   *  parts in that order first (the Parts panel's, export's), the rest after.
   *  merge: the parts' faces into `into`, their entries gone. remove: the
   *  parts deleted with their faces. reset: each shown as its default (the
   *  file's on import, shown for a part made here). setDefault: what shows
   *  now becomes the default, which the .mmesh keeps and the .glb export
   *  writes as each part's visibility.
   *  The one rule: an edit changes only shown, unlocked parts. A hidden part
   *  is kept, saved and exported (marked hidden) but never drawn, picked or
   *  edited; a locked one is drawn but never picked or edited (and never
   *  merged or deleted). info().parts reads them back. */
  | { op: "parts"; set?: Array<{ part: number; name?: string; group?: string; variant?: string; visible?: boolean; locked?: boolean; slot?: number }>;
      order?: number[]; merge?: { into: number; parts: number[] }; remove?: number[]; reset?: true; setDefault?: true }
  /** The mesh's material slots (docs/design/3d-material-slots.md), 1 to 32,
   *  slot 0 always: a slot one past the last is added; removing one moves
   *  its parts to slot 0 and the slots after it down one. A part draws with
   *  its slot (the parts op's `slot`); a slot's picture is the Mesh node's
   *  Material input for it. info().slots reads them back. */
  | { op: "slots"; set?: Array<{ slot: number; glowSecondUVs?: boolean } & Partial<Omit<MeshSlotInfo, "slot" | "white" | "glowSecondUVs">>>; remove?: number[] }
  /** Replaces the mesh with a .glb file's, as triangles: every mesh of the
   *  file's scene where its node puts it, corners at one place made one
   *  vertex, its UVs kept. A file Magerie wrote comes back as it went out:
   *  its faces of four corners or more and its welds, from each
   *  primitive's extras.magerie.faces. A file of several mesh nodes comes in parts, one
   *  a node, named for it, with its extras group and variant; a node hidden
   *  by KHR_node_visibility (or a boolean extra visible_by_default,
   *  visible or hidden) arrives a hidden part. A node under a joint that is
   *  in no skin's list (a socket) comes in as a joint. The first skin a mesh of the scene wears comes
   *  too: its joints as the skeleton, the vertices' weights, and a clip an
   *  animation, sampled a frame (30 a second unless Magerie wrote the file).
   *  Materials, scale keys and morph targets are left behind.
   *  Through the mesh tool and a script: filePath; a script's is a file in
   *  its own folder or under it, an extension's in its own folder. (The engine itself takes
   *  data, the file's bytes in base64, which the tool fills in.) */
  | { op: "import"; filePath?: string; data?: string }
  /** New vertices and faces beside what is there. A face lists its corners
   *  in order (counter-clockwise seen from its front), each a number into
   *  verts from 0, then on into join, vertices the mesh has, by id: that is
   *  how a new face shares an edge with an old one. uvs: a [u, v] for each
   *  corner of each face. weights: a list for each of verts; attributes: a
   *  number for each of verts, a name. made holds the new ids, faces in the
   *  order given. */
  | { op: "build"; verts?: Array<[number, number, number]>; faces: number[][]; join?: number[]; uvs?: Array<Array<[number, number]>>; smooth?: boolean; weights?: MeshWeights[]; attributes?: Record<string, number[]> }
  /** A skin of quads through two or more rings, each as many points as the
   *  others: a ring is points [x, y, z] or the ids of vertices the mesh has
   *  (a limb grown from a hole's rim; two lofts meeting in one ring). Closed
   *  rings (the default) face outward whichever way they were listed; flip
   *  turns the skin inside out; closed: false makes a strip. caps closes the
   *  first ring, the last, or both with one face each; loop joins the last
   *  ring back to the first (a band closed on itself). skip leaves quads
   *  out, as holes, each [gap, column]: gap 0 lies between the first two
   *  rings, column 0 starts at a ring's first point. UVs come with it: u
   *  round the ring from its first point, v along the skin by length,
   *  fitted into rect [u0, v0, u1, v1] (default the whole picture); mirror
   *  runs u the other way, for the left limb of a pair that shares the
   *  right's island, and seam is the column u starts at (default 0). A cap's corners sit at rect's middle until uv lays it
   *  out. fan makes each cap triangles round a new point at its ring's
   *  middle, pushed out along the skin by that much (below 0, in; [start,
   *  end] for one each); the point takes the mean of its ring's weights and
   *  attributes. made.faces runs ring by ring, column by column, then the
   *  start cap, then the end cap; made.verts ring by ring, point by point,
   *  then a fan's middle points (start, then end). A ring given as ids adds
   *  no vertices, so made.verts leaves it out: a hole's rim is known
   *  without reading the mesh. weights and attributes
   *  have an entry a ring: one for the whole ring, one a point, or null to
   *  leave the ring as it is. */
  | { op: "loft"; rings: Array<Array<[number, number, number]> | number[]>; closed?: boolean; caps?: "none" | "start" | "end" | "both"; loop?: boolean; skip?: Array<[number, number]>; flip?: boolean; mirror?: boolean; seam?: number; fan?: number | [number, number]; rect?: [number, number, number, number]; smooth?: boolean; weights?: Array<MeshWeights | MeshWeights[] | null>; attributes?: Record<string, Array<number | number[] | null>> }
  /** The named vertices' joints, for a skin: one list for all of them, or a
   *  list each, in verts' order. The heaviest four are kept, scaled to sum 1.
   *  Every modeling op carries them: a new vertex takes its share from the
   *  ones it came from. */
  | { op: "weights"; verts: number[]; weights: MeshWeights | MeshWeights[] }
  /** One joint's share (0 to 1) of the named vertices, one for all or one
   *  each: the vertex's other joints scaled to fill the rest; with none, the
   *  rest goes to the joint's parent (docs/design/3d-weight-brush.md 2). The
   *  weight brush's stroke lands as this, one undo step, with weights in
   *  place of values (each vertex's whole list, [joint index, weight] pairs,
   *  as the stroke left it) and twin (the mirrored joint's id, under
   *  Symmetry); joint and twin name the step. joint: an id or a name. Hidden
   *  and locked submeshes' vertices are refused. */
  | { op: "paintWeights"; joint: number | string; twin?: number; verts: number[]; values?: number | number[]; weights?: Array<Array<[number, number]>> }
  /** A named number on the named vertices ("along the arm"): one for all, or
   *  one each, in verts' order; 0 where never set. Carried like weights. A
   *  name is 1 to 64 of A-Z a-z 0-9 _ - . */
  | { op: "attribute"; name: string; verts: number[]; values: number | number[] }
  /** The mesh's skeleton: joints in order, a parent named before its
   *  children, `at` a joint's rest place in the mesh's space (its rest
   *  rotation is none). Weights name joints by index in this list or by name.
   *  Replacing a skeleton that weights or clips use keeps its joints first
   *  and in order (places and parents may change, new joints go after);
   *  `joints: []` removes it and its clips. */
  | { op: "skeleton"; joints: Array<{ name: string; parent?: string | null; at: [number, number, number]; twist?: MeshJointTwist }> }
  /** A clip: a key a frame at `fps` (default 30) for any joints, every
   *  track the same length. A rotation is [x, y, z, w] relative to the
   *  joint's parent; a translation is the joint's place relative to its
   *  parent, in place of its rest offset. `markers` name times in seconds.
   *  A clip of the same name is replaced; `remove: true` drops it. */
  /** The joint edits (docs/design/3d-rigging-plan.md section 3), joints
   *  named by their stable ids (info's skeleton[].id). An edit that removes
   *  or reorders joints moves the weights and tracks with them; a removed
   *  joint's weight goes to its nearest ancestor still there. `mirror` works
   *  across X: a joint off the middle gets a twin named .L / .R. */
  | { op: "addJoint"; at: [number, number, number]; name?: string; parent?: number | null; mirror?: boolean }
  | { op: "moveJoints"; joints: number[]; by?: [number, number, number]; to?: [number, number, number]; children?: "follow" | "stay"; mirror?: boolean }
  /** A pair stays a pair: a joint with a twin, given a name with a side
   *  (.L, .R, _l, _r), renames its twin to the other side in the same op
   *  (thigh.L to thigh_l makes thigh.R thigh_r), so rename one of each pair.
   *  Weights, clips and controls follow the joint's id. */
  | { op: "renameJoint"; joint: number; name: string }
  | { op: "parentJoint"; joint: number; parent: number | null }
  | { op: "jointMotion"; joint: number; motion: "hinge"; axis?: "x" | "y" | "z"; min?: number; max?: number }
  | { op: "jointMotion"; joint: number; motion: "ball"; min?: [number, number, number]; max?: [number, number, number] }
  /** mirror: each one's twin by name (hand.L and hand.R) goes too. */
  | { op: "removeJoints"; joints: number[]; mirror?: boolean }
  /** A skeleton from a template's joints (assets/skeleton-templates/*.json,
   *  listSkeletonTemplates in js/src/mesh), places as fractions of the
   *  height, feet at 0, facing +Z; `height` metres tall (default 1.8) or
   *  fitted to `box` [x0, y0, z0, x1, y1, z1]. `mirror` (default true) adds
   *  each left joint's right twin. `name` is for the undo label. On a
   *  skeleton with joints it needs `replace: true`. `settings` replaces the
   *  rig's settings text (js/src/mesh puts a template file's copy there). */
  | { op: "skeletonTemplate"; joints: MeshTemplateJoint[]; name?: string; mirror?: boolean; height?: number; box?: [number, number, number, number, number, number]; replace?: boolean; orient?: MeshTemplateOrient; rotateOrder?: MeshJointInfo["rotateOrder"]; settings?: string; controls?: MeshControlSpec[] }
  /** The body's own skeleton swapped for a template's (mesh/retarget,
   *  js/src/mesh conformToTemplate): the template's joints placed on the
   *  body by `map` (template joint to body joint; a right joint with no
   *  entry takes its left twin's, sides swapped), left and right made
   *  mirror images when `symmetric` (default), oriented by the template,
   *  and the skin weights moved across the same map. One undo step; the
   *  body's own joints, clips and rig controls go; `settings` is the new
   *  rig's settings text. `template.poses` ride in with the template.
   *  `matchRest` bakes the skin into the template's rest pose; a body with
   *  clips is refused unless `dropClips` (no clip can follow a blended
   *  skin there exactly: docs/design/3d-rest-vs-bind.md). The fingers are
   *  fitted to their own skin unless `fitDigits` is false (report
   *  fit.digits). */
  | { op: "conformSkeleton"; template: { name?: string; joints: MeshTemplateJoint[]; orient?: MeshTemplateOrient; rotateOrder?: MeshJointInfo["rotateOrder"]; poses?: MeshStockPose[] }; map: MeshSkeletonMap; symmetric?: boolean; matchRest?: boolean; dropClips?: boolean; fitDigits?: boolean; settings?: string }
  /** Board op. The node's mesh is the target. */
  | { op: "retargetClip"; profile: MeshRetargetProfile & { sourceNode: string } }
  /** Clip edits (src/core/mesh/anim/ClipEdit.h), one undo step each, the clip's own keys untouched. retime: pins in seconds, `from` a moment of the source clip, `to` its time when played, the `to`s rising from above 0 and the `from`s never falling (two equal `from`s hold that pose); [] takes the retime away. */
  | { op: "retime"; clip: string; pins: Array<{ from: number; to: number }> }
  /** A pin at `add` seconds of the played clip on the moment playing there now: nothing moves until the pin does. */
  | { op: "retime"; clip: string; add: number }
  /** A layer of changes over the clip: add one on top, set its weight (0 to 1), mute, rename or remove it. A layer's name is 1 to 64 of A-Z a-z 0-9 space _ - ., no space at either end ("Layer 1"). */
  | { op: "clipLayer"; clip: string; layer: string; add?: boolean; remove?: boolean; weight?: number; muted?: boolean; rename?: string }
  /** Keys on a layer at frame `at` of the played clip. set: the change itself (turn after the clip's, move added). pose: the joint's wanted turn and place from its parent, the change worked out under the layer's weight. remove: joints' keys, at `at` or at their own `at`. addLayer with set or pose: a layer the clip has not is made on top first, in the same step. */
  | { op: "layerKey"; clip: string; layer: string; addLayer?: boolean; at?: number; ease?: "linear" | "smooth" | "hold"; set?: MeshLayerKeyEntry[]; pose?: MeshLayerKeyEntry[]; remove?: Array<string | number | { joint: string | number; at: number }>; move?: Array<{ joint: string | number; from: number; to: number }> }
  /** Rig controls and the skeleton's settings (docs/design/3d-rig-controls.md):
   *  the stored list as text (`controls`), or made here: `template`, a
   *  template's controls by joint name (left ones mirrored), or `fk: "all"`,
   *  an FK circle on every joint but a twist joint. `settings` is text kept
   *  with the rig, read by nothing here. */
  | { op: "controls"; controls?: string; settings?: string; template?: MeshControlSpec[]; fk?: "all" }
  /** The skeleton's kept pose: each joint's turn
   *  (x, y, z, w, from its parent, as a clip's key) and move (added to its
   *  rest offset) from rest, by joint id or name, and the ik, pole and curl
   *  controls' own values (MeshControlValue). `set` replaces what it names
   *  (a rest value drops the entry); `reset` puts the named joints and
   *  controls at rest, `true` all of them; `ikfk` switches a limb, the
   *  other side snapped to where the limb is so nothing moves. `controls`:
   *  the template's spec, stored with the rig when it has none. One undo
   *  step. Refused on a body that wears a Skeleton node: the pose is the
   *  Skeleton node's. */
  | { op: "pose"; set?: Array<{ joint: number | string; turn?: [number, number, number, number]; move?: [number, number, number] } | MeshControlSet>; reset?: true | Array<number | string>; ikfk?: { control: string; to: "ik" | "fk" }; controls?: MeshControlSpec[] }
  /** The hold pose: joints kept at their own turns (x, y, z, w, from the
   *  parent, as a clip's key) over every clip, blend and the kept pose, so a
   *  hand holding something stays closed on it while a clip opens it
   *  (src/core/mesh/MeshRig.h ApplyHold). `set` holds each joint at its
   *  turn, and at `place` from its parent when given (an imported rig's
   *  clips may key finger translations; each coordinate within 1e6),
   *  replacing what it held; `clear` lets go of the named joints, or all.
   *  A held joint wins over a hand's curl and spread and over IK, and
   *  shows with no clip playing. Saved with the skeleton, one undo step,
   *  left out of every export and a retarget's checks: a game holds at
   *  run time. Refused on a body that wears a Skeleton node. */
  | { op: "hold"; set: Array<{ joint: number | string; turn: [number, number, number, number]; place?: [number, number, number] }> }
  | { op: "hold"; clear: true | Array<number | string> }
  /** A keyed clip (src/core/mesh/anim/Keys.h) with the kept pose keyed at frame 0 on every joint and every control but the FK ones. Named clip1, clip2, .. by default; 61 frames at 30 a second. */
  | { op: "newClip"; name?: string; frames?: number; fps?: number; loop?: boolean; controls?: MeshControlSpec[] }
  /** Keys on a keyed clip: `set` keys each entry's joint or control at frame `at` (its value there with the entry's fields over it), `remove` deletes the keys there, `move` retimes keys, `keys` with `ease` gives each key at its own frame that ease (its value kept). One undo step. */
  | { op: "key"; clip: string; at?: number; ikfk?: { control: string; to: "ik" | "fk" }; set?: Array<{ joint: number | string; turn?: [number, number, number, number]; move?: [number, number, number] } | MeshControlSet>; remove?: Array<number | string | (({ joint: number | string } | { control: string }) & { at: number })>; reset?: true | Array<number | string>; move?: Array<({ joint: number | string } | { control: string }) & { from: number; to: number }>; keys?: Array<({ joint: number | string } | { control: string }) & { at: number }>; ease?: MeshKeyEase; controls?: MeshControlSpec[] }
  /** A keyed clip renamed, its length in frames (keys past the end go), its frame rate (the keys keep their time in seconds), its loop (src/core/mesh/anim/Keys.h). */
  | { op: "clipSettings"; clip: string; name?: string; frames?: number; fps?: number; loop?: boolean }
  | { op: "clip"; name: string; fps?: number; loop?: boolean; markers?: Record<string, number>; rotations?: Record<string, Array<[number, number, number, number]>>; translations?: Record<string, Array<[number, number, number]>>; remove?: boolean }
  /** Another Mesh node's mesh added beside this one as its own piece, under
   *  new ids, with its UVs, hard edges and named numbers: scaled, turned
   *  ([x, y, z, w]), then moved to `at`. With `joint` it is a thing carried:
   *  `at` is from that joint's rest place and every vertex of the piece rides
   *  that joint alone. Without, a piece with weights and a skeleton keeps
   *  them, its joints found by name in this skeleton. `from` is the node's
   *  id; the mesh tool turns it into `data` (the piece as a .mmesh in
   *  base64) so the op is whole in itself. */
  /** A second skin over part of the mesh, for hair, a beard, a brow: where
   *  the vertex attribute `by` is at or over `at` (default 0.5; `keep:
   *  "below"` takes the other side), cut along the line where it crosses,
   *  lifted `lift` metres along the vertex normals. `taper` over 0 grows
   *  the lift from nothing at the cut to whole where the attribute is that
   *  far past it, so the rim sits on the skin. The mesh under it stays. The
   *  new vertices carry the weights, attributes and UVs of where they came
   *  from; the new faces take `part`, or the part of the face under them.
   *  `faces` limits what it may cover. The new ids come back in made.
   *  `liftBy` names an attribute that scales the lift a vertex. `crossings`
   *  says where the cut crosses between two vertices, [a, b, t] with t from
   *  a (0) to b (1), in place of the straight read between them. */
  | { op: "shell"; by: string; lift: number; at?: number; keep?: "above" | "below"; taper?: number; liftBy?: string; crossings?: Array<[number, number, number]>; part?: number; faces?: number[] }
  /** Automatic weights (mesh/bind) against the mesh's rig: every vertex, or only `vertices` (ids) with the rest kept. One undo step; the outcome's `bind` is the report. */
  | { op: "bind"; method?: "geodesic" | "heat"; resolution?: number | "auto"; vertices?: number[] }
  /** Rigid: each submesh (part) follows one joint whole, weight 1 (src/core/mesh/MeshBindParts.h). With `parts`, those (a joint by id or name; null: no joint, the part stays still); without, every shown, unlocked part to the joint whose bone runs furthest inside it, and a part no bone enters and no joint sits in stays still. One undo step; the outcome's `bindParts` says which. */
  | { op: "bindParts"; parts?: Array<{ part: number; joint: number | string | null }> }
  /** A submesh's frame to these values (src/core/mesh/MeshPartFrame.h): its points go with it. A size of 0 is refused. One undo step ("Move Cube", "Rotate Cube", "Scale Cube", "Transform Cube"); the outcome's `partFrame` is the new frame. */
  | { op: "partFrame"; part: number; origin?: [number, number, number]; turn?: [number, number, number]; size?: [number, number, number] }
  /** A socket or plug (docs/design/3d-body-parts.md, DESIGN section 1): an
   *  open rim, its vertex ids in loop order (each to the next by an edge
   *  with one face), with the joint it hangs from. Marking a name again
   *  replaces it; remove drops it. info().sockets reads them back. */
  | { op: "markSocket"; name: string; verts: number[]; kind?: "socket" | "plug"; joint?: string; side?: "L" | "R" | ""; twin?: string; takes?: string; blend?: number }
  | { op: "markSocket"; name: string; remove: true }
  /** Attach a part at a socket (docs/design/3d-body-parts.md, DESIGN
   *  section 3): `from` is the part's mesh (an id or a snapshot handle, as
   *  join's), with a plug and a skeleton; `socket` names this mesh's socket.
   *  A right socket mirrors a left-built part. The parent never moves. */
  | { op: "attachPart"; from: string; socket: string; mirror?: boolean }
  /** Apply Transforms (Blender's Ctrl+A): the points stay; each named part's frame origin goes to 0, its turn to 0, its size to 1 (none named: all three). One undo step. */
  | { op: "applyFrame"; parts: number[]; location?: boolean; rotation?: boolean; scale?: boolean }
  /** With part "new" (the 3D editor's Paste) the piece comes in new
   *  submeshes, each named after its own (counted on where the mesh has the
   *  name: "Cube 2"), and is the whole selection. With slots true the
   *  piece's named submeshes come on their own slots (one alike shared, else
   *  added), as an attached part's do. With mounts, the piece's first plug
   *  named as a mount picks that mount's at and turn over the op's (a
   *  Hand's grip, strap and clasp). */
  | { op: "join"; from?: string; data?: string; joint?: string | number; at?: [number, number, number]; turn?: [number, number, number, number]; scale?: number; part?: "new"; slots?: boolean; mounts?: Record<string, { at?: [number, number, number]; turn?: [number, number, number, number] }> }
  // The modeling ops (section 12): each selects its result.
  /** The faces as one region, out along their mean normal by distance (m, default 0). */
  | { op: "extrude"; faces: number[]; distance?: number; symmetry?: MeshSymmetryAxis }
  /** The faces as one region, shrunk within their plane by thickness (m), then pushed by depth along the normal. */
  | { op: "inset"; faces: number[]; thickness?: number; depth?: number; symmetry?: MeshSymmetryAxis }
  /** Each edge cut back to a face width (m) across; one segment. Edges on an open border are refused. No edges and an angle: every edge whose faces bend more than angle degrees. vary (0 to 0.9) moves each corner's width by up to that part of it, fixed by seed. */
  | { op: "bevel"; edges?: number[]; angle?: number; width?: number; symmetry?: MeshSymmetryAxis; vary?: number; seed?: number }
  /** New edge loops across the ring of quads through the edge: cuts evenly spaced, or one at factor (0..1). */
  | { op: "loopCut"; edge: number; cuts?: number; factor?: number; symmetry?: MeshSymmetryAxis }
  /** At the centre: the vertices become one. By distance: those within distance (m, default 0.001) of each other. */
  | { op: "merge"; verts: number[]; at?: "centre" | "distance"; distance?: number; symmetry?: MeshSymmetryAxis }
  /** Two faces (removed) or the edges of two open loops, of the same length, joined by a ring of quads. */
  | { op: "bridge"; faces?: number[]; edges?: number[]; symmetry?: MeshSymmetryAxis }
  /** Removes them and merges the faces round them into one; edges and faces also take ends left on two edges. */
  | { op: "dissolve"; verts?: number[]; edges?: number[]; faces?: number[]; symmetry?: MeshSymmetryAxis }
  /** Removes the faces, or every face using the edges or vertices, and anything left unused. */
  | { op: "delete"; verts?: number[]; edges?: number[]; faces?: number[]; symmetry?: MeshSymmetryAxis }
  /** Tris to Quads: pairs of triangles joined into quads where the quad is
   *  flat and square enough (Blender's scoring, best first), so loops and
   *  rings run again on an imported model. faceAngle: the most two
   *  triangles may bend apart, shapeAngle: the most any corner may be off
   *  square, degrees, 40 each. keep: the borders never joined across, all
   *  true unless set false: uvs (a seam or a break in the picture), sharp
   *  (a hard edge, flat beside smooth), parts, weights (corners whose
   *  joints differ by more than half), colors (the painted colours change
   *  across the edge). No faces: every triangle. The
   *  triangles left are selected; quads says how many joined and stayed.
   *  A pair and its mirror across symmetry's plane (X when unsaid) join
   *  together or neither, so a symmetric mesh stays symmetric; with faces
   *  and symmetry the faces' mirrors join too. */
  | { op: "trisToQuads"; faces?: number[]; faceAngle?: number; shapeAngle?: number; symmetry?: MeshSymmetryAxis; tolerance?: number; keep?: { uvs?: boolean; sharp?: boolean; parts?: boolean; weights?: boolean; colors?: boolean } }
  /** The faces on `side` (default +) of the axis's plane kept, the rest
   *  dropped, and their mirror added, sharing the vertices within `weld`
   *  (default 0.0001 m) of the plane, which are put on it. The mirror takes
   *  the source's UVs, hard edges and seams, its joints swapped by name
   *  (LeftArm / RightArm, hand.L / hand.R) and its part by name (Glove_L /
   *  Glove_R). Refused while a face crosses the plane. One step. */
  | { op: "mirror"; axis?: MeshSymmetryAxis; side?: "+" | "-"; weld?: number }
  /** Symmetrize: mirror in one step on a mesh whose halves differ. Vertices
   *  within `snap` (default 0.001 m) of the plane are put on it, a face
   *  across it is cut along it, the far side dropped, the kept side
   *  mirrored and welded. With faces, only those are made whole (a
   *  shoulder): their border must run along vertices with twins, where the
   *  mirror meets the rest. Answers symmetrize. */
  | { op: "symmetrize"; axis?: MeshSymmetryAxis; side?: "+" | "-"; snap?: number; tolerance?: number; faces?: number[] }
  /** Snap to Symmetry: each place and its twin within `tolerance` (metres;
   *  default info().pairTolerance) put exactly on each other's mirror, both
   *  moved halfway, a place on the plane onto it. Places are matched one to
   *  one, a mirror-named part first, then the nearest; copies at one place
   *  are within 0.01 mm. The shown, unlocked parts only: a hidden or locked
   *  vertex never moves. Moves vertices only. Answers
   *  snapped (vertices moved over 1 micrometre) and largest (metres). */
  | { op: "snapSymmetry"; axis?: MeshSymmetryAxis; tolerance?: number }
  /** Each face of four corners or more (every one when none named) cut into
   *  triangles: a quad along its shorter diagonal, an n-gon by ear clipping. */
  | { op: "triangulate"; faces?: number[]; symmetry?: MeshSymmetryAxis }
  /** Fill Hole: each closed loop of open-border edges becomes a face; no edges fills every hole. */
  | { op: "fill"; edges?: number[]; symmetry?: MeshSymmetryAxis }
  /** Reverse: the faces wind the other way, so they face the other way. */
  | { op: "flip"; faces: number[]; symmetry?: MeshSymmetryAxis }
  /** Duplicate Face: a copy of the faces apart from the mesh, selected. */
  /** With part "new" (the 3D editor's Cmd+D) the copy of each submesh is a
   *  new submesh named after it ("Cube" gives "Cube 2"). */
  | { op: "duplicate"; faces: number[]; symmetry?: MeshSymmetryAxis; part?: "new" }
  /** Each face into quads round a new point at its middle; a neighbour takes the point on the side it shares. */
  | { op: "subdivide"; faces: number[]; symmetry?: MeshSymmetryAxis }
  /** In each face with two of the edges, a new edge between their middles; with two of the vertices, between them. */
  | { op: "connect"; edges?: number[]; verts?: number[]; symmetry?: MeshSymmetryAxis }
  /** Multi-Cut: a cut through each face two points in a row share (a point on an edge, factor from its first end, or a vertex). */
  | { op: "knife"; path: Array<{ edge: number; factor?: number } | { vert: number }>; symmetry?: MeshSymmetryAxis }
  /** Each vertex of the edges slides along its rail toward `face` (beside the edges), factor (0..0.98) of the rail. */
  | { op: "edgeSlide"; edges: number[]; face: number; factor: number; symmetry?: MeshSymmetryAxis }
  /** The shaping tools (src/core/mesh/MeshShaping.h); each moves vertices only, so UVs, parts, weights, hard edges and seams stay.
   *  Shrink/Fatten (Blender): each vertex along its own normal, metres (negative: in). */
  | { op: "shrinkFatten"; verts: number[]; distance: number; soft?: MeshSoftRecord; symmetry?: MeshSymmetryAxis }
  /** Smooth Vertices (Blender), Average Vertices (Maya): toward the neighbours' middle, shrink-free; borders and hard edges hold their line. factor 0..1 (0.5), repeat 1..100 (1). */
  | { op: "smooth"; verts: number[]; factor?: number; repeat?: number; symmetry?: MeshSymmetryAxis }
  /** Relax (Maya): the spacing evened within the surface, the shape kept. */
  | { op: "relax"; verts: number[]; factor?: number; repeat?: number; symmetry?: MeshSymmetryAxis }
  /** Slide Vertex (Blender): each vertex toward its `toward` neighbour (one each), factor 0..1 of the edge. */
  | { op: "vertexSlide"; verts: number[]; toward: number[]; factor: number; symmetry?: MeshSymmetryAxis }
  /** Check Body (src/core/mesh/checkbody/CheckBody.h): the mesh measured
   *  against a profile's rules, no undo step. `templates` holds the skeleton
   *  templates its rules name (the mesh tool fills them); with `select` the
   *  selection becomes that rule's offenders. Answers checkBody and selected. */
  | { op: "checkBody"; profile: MeshCheckBodyProfile; templates?: Record<string, unknown>; body?: string; select?: string }
  | MeshModifyOp

export interface MeshRetargetChain {
  fk?: number
  reach?: number
  matchSource?: number
  orientation?: number
  /** Elbow or knee rotation around the limb's root-to-goal axis, in degrees from -180 to 180. */
  swivel?: number
  offset?: [number, number, number]
}

export interface MeshRetargetProfile {
  clip: string
  name?: string
  sourceNode?: string
  referenceNode?: string
  referenceClip?: string
  template?: Extract<MeshOp, { op: "conformSkeleton" }>["template"]
  sourceMap?: MeshSkeletonMap
  targetMap?: MeshSkeletonMap
  chains?: Record<string, MeshRetargetChain>
  retargetPose?: Record<string, [number, number, number]>
  grips?: Record<string, { joint: string; offset?: [number, number, number] }>
  /** Left wrist goal mounted to the target's right wrist. Metres and optional XYZW turn in the target's bind axes. */
  toolGrip?: { offset: [number, number, number]; rotation?: [number, number, number, number] }
  /** Copy a two-hand gesture around the torso. Use the solved right hand when its IK reach is zero. */
  handPose?: boolean
  hipsScale?: number
  /** Source-to-target world yaw in degrees. Omit to infer it from the rest hips. */
  groundYaw?: number
  holdGrip?: boolean
  alignRest?: boolean
  inPlace?: boolean
  loop?: boolean
}

export interface MeshRetargetReport {
  clip: string
  frames: number
  fps: number
  hipsScale: number
  joints: Record<string, { source: string; target: string }>
  chains: Record<string, Required<Omit<MeshRetargetChain, "offset">> & {
    roles: string[]
    ik: boolean
    meanMm?: number
    maxMm?: number
    worstFrame?: number
    errorMm?: number[]
    /** Distance from the unmodified source contact in the registered ground frame. */
    sourceErrorMm?: number[]
    plantDriftMm?: Array<number | null>
  }>
  missing: string[]
  /** Absolute length error, using the palm-scaled source wrist spacing in Copy hand pose mode. */
  handSpanErrorMm: number[]
  /** Direction error of the wrist span in the holding hand's frame, for Copy hand pose. */
  handDirectionErrorDeg: Array<number | null>
  /** Error of the pair's midpoint in the target's pelvis-to-chest frame. */
  handMidpointErrorMm: number[]
  /** Signed clearance of the hand surfaces along their wrist axis, before rescaling. */
  sourceHandGapMm: Array<number | null>
  /** Signed clearance of the retargeted hand surfaces along their wrist axis. */
  targetHandGapMm: Array<number | null>
  /** Difference between the retargeted clearance and the source-scaled contact goal. */
  handContactErrorMm: Array<number | null>
  /** Left contact error in the right grip frame. Copy hand pose uses the palm-scaled wrist vector. */
  gripFrameErrorMm: number[]
}

export interface MeshOpOutcome {
  op: string
  /** The undo step's label in words ("Replace with Sphere"). */
  label: string
  made: { verts: number[]; edges: number[]; faces: number[] }
  edit: boolean
  retarget?: MeshRetargetReport
  /** A primitive's shape and its settings, clamped. */
  shape?: MeshShape
  settings?: MeshPrimitiveSettings
  /** bodyPart: the part, every setting as read, its sockets. */
  body?: { part: "torso"; settings: Required<MeshTorsoSettings>; profile: Required<MeshTorsoProfile>; size: { length: number; hipHeight: number; height: number }; sockets: MeshBodySocket[] } | { part: "arm"; settings: Required<MeshArmSettings>; joined: string[]; rim: number; first: number; height: number; rimShare: number; angle: number; bend: number; facts: MeshBodyFacts; sockets: MeshBodySocket[] } | { part: "leg"; settings: Required<MeshLegSettings>; joined: string[]; rim: number; first: number; height: number; rimShare: number; angle: number; bend: number; facts: MeshBodyFacts; sockets: MeshBodySocket[] } | { part: "hand"; settings: Required<MeshHandSettings>; joined: string[]; wrist: number; height: number; facts: MeshBodyFacts; grip: MeshHandGrip | null; strap: MeshHandGrip | null; clasp: MeshHandGrip | null; sockets: MeshBodySocket[] } | { part: "foot"; settings: Required<MeshFootSettings>; joined: string[]; ankle: number; height: number; facts: MeshBodyFacts; sockets: MeshBodySocket[] } | { part: "head"; settings: Required<MeshHeadSettings>; joined: string[]; neck: number; height: number; facts: MeshBodyFacts; loops: MeshHeadLoop[]; sockets: MeshBodySocket[] } | { part: "weapon"; settings: Required<MeshWeaponSettings>; kind: string; tris: number; box: { lo: [number, number, number]; hi: [number, number, number] }; picture: [number, number]; joined: string[]; sockets: MeshBodySocket[] }
  /** pack: how many islands, the part of the picture's width one metre
   *  spans (times the sheet's pixels: texels a metre), the part of the
   *  rect the islands' faces cover, and the faces left as they were for
   *  having no area in the picture (never laid out: a loft's caps). */
  packed?: { islands: number; density: number; fill: number; skipped: number; stacked: number }
  /** unwrap: the islands made, and how many pieces had no seams enough to
   *  lie flat and were split by the way their faces point. */
  unwrapped?: { islands: number; split: number; mirrored: number }
  /** uvFlip: the islands and faces flipped. */
  flipped?: { islands: number; faces: number }
  /** trisToQuads: the quads made and the triangles left. */
  quads?: { joined: number; left: number }
  /** symmetrize: faces kept, mirrored, cut along the plane, and vertices snapped onto it. */
  symmetrize?: { kept: number; mirrored: number; cut: number; snapped: number }
  /** slots: how many the mesh has now. */
  slots?: number
  /** bind: what it did. Joints by name; `unweightedVertices` are the first 100 ids. */
  bind?: MeshBindReport
  /** bindParts: each submesh bound, its joint by name (null: it stays still); guessed where the op chose it. */
  bindParts?: { parts: Array<{ part: number; name: string; joint: string | null; guessed: boolean }> }
  /** partFrame: the submesh's frame now. */
  partFrame?: MeshPartFrame
  /** wear and unwear: false when it was already so (no step). */
  changed?: boolean
  /** wear: matched by name (a first wear) or by joint id (the same skeleton again). */
  byName?: boolean
  /** wear: each joint gone from the skeleton that had weights, the vertices it had and the joint that took them ("" when none did). */
  lost?: Array<{ joint: string; vertices: number; to: string }>
  /** wear, a first one: the body's own clips the skeleton has none of the same name for (undo brings them back). */
  droppedClips?: string[]
  /** mirror and symmetrize on a rigged mesh: how the joints found their
   *  twins (by name: ThighL, hand.L, EXP_L1_Brow; else by mirrored rest
   *  place within tolerance metres: Head.01 and Head.02), the joints on the
   *  centre, and those with none, whose weights are copied as they are. */
  pairs?: { byName: number; byPosition: number; centre: number; unpaired: number; unpairedNames: string[]; tolerance: number }
  /** triangulate: the faces cut and the triangles made. */
  triangulated?: { faces: number; triangles: number }
  /** select unpaired: the places (vertices, copies at one place once) or
   *  faces with no twin, the places whose twin is off by a hair (within
   *  tolerance, not exact), and the tolerance in metres. */
  unpaired?: number
  near?: number
  tolerance?: number
  /** snapSymmetry: the vertices moved over 1 micrometre, and the largest move in metres. */
  snapped?: number
  largest?: number
  /** addJoint, skeletonTemplate and conformSkeleton: the new joints' ids, in order. */
  joints?: number[]
  /** conformSkeleton: how the fit and the weights went. */
  conform?: MeshConformReport
  /** checkBody: the report, and with select what it selected. */
  checkBody?: MeshCheckBodyReport
  selected?: { rule: string; kind: "verts" | "edges" | "faces" | "none"; count: number }
}

/** A Check Body profile (docs/design/check-body.md): a standard as data.
 *  Each rule is { id, check: <a kind>, ...its numbers }; Magerie knows the
 *  kinds, the profile owns the ids, names and numbers. */
export interface MeshCheckBodyProfile {
  profile: string
  version?: number
  about?: string
  /** The side suffixes a joint name with no side expands to (".L", ".R"). */
  sides?: { left: string; right: string }
  /** The skeleton template the rules name by default, and its file beside the profile. */
  template?: string
  templateFile?: string
  regions?: Record<string, string[]>
  groups?: Array<{ name: string; rules: MeshCheckBodyRule[] }>
  rules?: MeshCheckBodyRule[]
  [key: string]: unknown
}

export interface MeshCheckBodyRule {
  id: string
  check: string
  /** Shown under the row. */
  note?: string
  [key: string]: unknown
}

/** One rule's line in a report: offenders are element ids for verts,
 *  edges and faces (the first 64), names for parts and joints. */
export interface MeshCheckBodyRow {
  id: string
  check: string
  status: "pass" | "fail" | "notChecked"
  measured?: number
  unit?: string
  line: string
  count: number
  kind: "none" | "verts" | "edges" | "faces" | "parts" | "joints"
  offenders: Array<number | string>
  /** Magerie's word on the measure, or why it was not checked. */
  note?: string
  /** The profile's note on the rule. */
  about?: string
}

export interface MeshCheckBodyReport {
  profile: string
  version: number
  passed: number
  failed: number
  notChecked: number
  groups: Array<{ name: string; rows: MeshCheckBodyRow[] }>
  /** The report as text, one line a row (Copy Report). */
  text: string
}

/** Where the mesh came from (docs/design/3d-mesh.md 8.3): the replace
 *  rule reads it. A primitive stays one through a whole-object move; any
 *  other geometry edit makes it edited. Saved and undone with the mesh. */
export type MeshOrigin =
  | { kind: "empty" }
  | { kind: "primitive"; shape: MeshShape; settings: MeshPrimitiveSettings }
  | { kind: "edited" }

export interface MeshInfo {
  vertices: number
  edges: number
  faces: number
  /** Every face's, hidden parts' included (what a .glb out holds). */
  triangles: number
  /** The shown faces' only (hidden parts left out). */
  shownTriangles: number
  /** The symmetry readers' pairing tolerance, metres: 0.0008 a metre of the
   *  shown mesh's size (about 1 mm on a 1.3 m body), at least 0.0001. */
  pairTolerance: number
  /** Bumps on every change, selection included. */
  revision: number
  /** Bumps on edits only. */
  contentRevision: number
  /** 16 hex digits over the content (positions to 1e-5 m); not selection. */
  hash: string
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  selected: { verts: number[]; edges: number[]; faces: number[] }
  origin: MeshOrigin
  /** A wired Mesh node's fed record (#1449, docs/design/3d-mesh.md 8.4):
   *  the content hash of the mesh it last took from its input, and whether
   *  it was edited since (an edit step not undone, or the file said so; a
   *  wear is not an edit). Saved with the mesh. Absent when never fed. */
  fed?: { hash: string; edited: boolean }
  /** The skeleton, when the mesh has one: a joint's index is its place here. */
  skeleton?: MeshJointInfo[]
  /** The rig controls and settings text, when set. */
  controls?: string
  settings?: string
  /** The kept pose (the pose op): the joints off rest, by id. */
  pose?: MeshJointPose[]
  /** The hold pose (the hold op): the joints held over every clip, by id. */
  hold?: Array<{ joint: number; name: string; turn: [number, number, number, number]; place?: [number, number, number] }>
  /** The skin's root node a glb import found over the root joints (Blender's
   *  "Armature"), its world transform; the export writes it back over them. */
  armature?: { name: string; translation: [number, number, number]; rotation: [number, number, number, number]; scale: [number, number, number] }
  /** Its clips: `length` in seconds, `rotations` and `translations` the joints each moves. */
  clips?: Array<{ name: string; frames: number; fps: number; length: number; loop: boolean; markers: Record<string, number>; rotations: string[]; translations: string[]; edit?: MeshClipEditInfo }>
  /** The parts, when the mesh has more than one or any is named or hidden:
   *  every part with faces or a name, `faces` its count. */
  parts?: MeshPartInfo[]
  /** The material slots, 1 to 32. */
  slots: MeshSlotInfo[]
  /** The sockets and plugs, when there are any, by name. */
  sockets?: MeshSocketInfo[]
  /** Every cycle consistent. */
  valid: boolean
}

/** A socket or plug as info() lists it (the markSocket op). */
export interface MeshSocketInfo {
  name: string
  kind: "socket" | "plug"
  /** The joint at the rim, "" for none. */
  joint: string
  side: "L" | "R" | ""
  twin: string
  takes: string
  /** The attach's blend length (m), 0 for its default. */
  blend: number
  /** Its rim's vertex ids, in loop order; empty when an edit broke it. */
  rim: number[]
}

/** A part as info() lists it, in the table's order (the Parts panel's). */
export interface MeshPartInfo {
  part: number
  name: string
  /** Its folder path, "Gear/Hands": the file's group extra, else the
   *  grouping nodes above it; "" for none. A set group is tidied the same
   *  way (names trimmed, empty ones dropped). */
  group: string
  variant: string
  visible: boolean
  /** Drawn, but never picked or edited. */
  locked: boolean
  /** Whether the file showed it (the panel's Reset). */
  shownByDefault: boolean
  faces: number
  triangles: number
  /** Its faces now selected. */
  selected: number
  /** The material slot it draws with (info().slots). */
  slot: number
  /** Its own frame (src/core/mesh/MeshPartFrame.h): the origin, the turn in
   *  degrees about X, Y, Z (X first) and the size. Never placed, it is the
   *  faces' bounds centre, no turn, size 1; absent for a part with no faces. */
  frame?: MeshPartFrame
}

export interface MeshPartFrame {
  origin: [number, number, number]
  turn: [number, number, number]
  size: [number, number, number]
  /** Kept since a frame op, a gizmo turn or size of the part whole, or Apply. */
  placed: boolean
}

/** A material slot: a named material parts draw with. */
export interface MeshSlotInfo {
  slot: number
  name: string
  /** alphaTest cuts at `cutoff`; alphaBlend and additive draw after the rest, writing no depth. */
  mode: "opaque" | "alphaTest" | "alphaBlend" | "additive"
  cutoff: number
  twoSided: boolean
  /** Its colour as it is, no shading. */
  unlit: boolean
  /** Its glow (the Material's Emissive) lies by the mesh's second set of
   *  UVs, which a .glb brought in for it. Absent: by the first. The slots op
   *  sets it false for another picture made for the first set. */
  glowSecondUVs?: true
  /** Straight RGBA 0..1, multiplied into its picture (the colour alone with none). */
  color: [number, number, number, number]
  /** Given white, by a .glb or a `color` in the slots op: drawn white. Absent
   *  on a white slot, nobody coloured it: drawn in the editor's grey. */
  white?: true
  /** Its mark ("#rrggbb"): the colour the Slots view draws it in, stable per slot number. */
  swatch: string
}

/** A mesh's vertices as flat arrays, a row a vertex, in one order. */
export interface MeshArrays {
  ids: Uint32Array
  /** 3 a vertex. */
  positions: Float32Array
  /** 4 a vertex, heaviest first, when the mesh has weights: a joint's index in the skeleton, 0 beside a weight of 0. */
  joints?: Uint16Array
  weights?: Float32Array
  /** A number a vertex for each named attribute. */
  attributes: Record<string, Float32Array>
  /** The surface as triangles: 3 rows (not ids) a triangle, counter-clockwise from outside. */
  triangles: Uint32Array
  /** The id of the face each triangle is part of. */
  triangleFaces: Uint32Array
  /** Its face's part, a triangle (0 where none is set). */
  triangleParts: Uint16Array
}

/** One joint's entry in a layerKey op: an id or a name, a turn x y z w and a move in metres. */
export interface MeshLayerKeyEntry {
  joint: string | number
  turn?: [number, number, number, number]
  move?: [number, number, number]
}

/** A clip's edit as `info` lists it: the source's length and frames, the retime pins (seconds), and each layer with its keyed joints at frames of the played clip. */
export interface MeshClipEditInfo {
  sourceLength: number
  sourceFrames: number
  pins: Array<{ from: number; to: number }>
  layers: Array<{ name: string; weight: number; muted: boolean; joints: Array<{ joint: number; name: string; frames: number[]; eases: string[] }> }>
}

/** Changes to a clip's edit for one pose, never stored: its layers' weight or mute by name, or other retime pins ([] plays it unretimed). */
export interface MeshClipEditOverrides {
  layers?: Record<string, { weight?: number; muted?: boolean }>
  pins?: Array<{ from: number; to: number }>
}

/** A skinned mesh at one moment. */
export interface MeshPose {
  /** 3 a vertex, in MeshArrays' order. A vertex with no weights is where it rests. */
  positions: Float32Array
  /** A world matrix a joint, 16 numbers column-major, in the skeleton's order: a joint's place is numbers 12 to 14. */
  joints: Float32Array
}

export interface MeshElements {
  /** `weights`: the vertex's joints, [joint, weight] heaviest first, up to
   *  four, summing to 1, when the mesh has weights (empty for a vertex given
   *  none). `attributes`: its named numbers, when the mesh has any. */
  verts: Array<{ id: number; co: [number, number, number]; weights?: Array<[number, number]>; attributes?: Record<string, number> }>
  /** `sharp`: true on a hard edge (shade's sharp or angle), else absent.
   *  `seam`: true on a UV seam (the seam op), else absent. */
  edges: Array<{ id: number; verts: [number, number]; sharp?: boolean; seam?: boolean }>
  /** `uvs`: a [u, v] for each corner, in `verts` order, when the mesh has
   *  UVs. u runs right and v up; (0, 0) is the picture's bottom left. */
  /** `glowUVs`: the same of the second set, for a glow by it, when the mesh has one. */
  /** `part` is there when it is not 0. */
  faces: Array<{ id: number; verts: number[]; smooth: boolean; part?: number; uvs?: Array<[number, number]>; glowUVs?: Array<[number, number]>; colors?: Array<[number, number, number, number]> }>
}

/** The orbit camera, Maya's and Unity's: yaw about +Y and pitch up from the
 *  ground, in degrees; distance in metres. */
export interface MeshCamera {
  yaw: number
  pitch: number
  distance: number
  fovY: number
  /** Orthographic (the view cube's snapped views and its centre). */
  ortho?: boolean
  target: [number, number, number]
}

/** A component kind, as the select op names it. */
export type MeshSelectKind = "verts" | "edges" | "faces"

/** The Select menu's rows (MeshViewElement.selectBy). */
/** The view cube's parts: an axis disc each side, and the cube. */
export type MeshViewCubePart = "x" | "-x" | "y" | "-y" | "z" | "-z" | "cube"

/** Soft selection's falloff curves (Blender's Proportional Editing). */
export type MeshSoftFalloff = "smooth" | "sphere" | "root" | "inverseSquare" | "sharp" | "linear" | "constant"
/** An op's "soft": the radius in metres, the curve, and Connected Only (along the edges). */
export interface MeshSoftRecord { radius: number; falloff?: MeshSoftFalloff; connected?: boolean }
/** The viewport's soft selection (MeshViewElement.setSoftSelect). */
export interface MeshSoftSelect { on: boolean; radius: number; falloff: MeshSoftFalloff; connected: boolean }
/** The viewport's weight brush (MeshViewElement.setWeightBrush; docs/design/3d-weight-brush.md). */
export interface MeshWeightBrush { on: boolean; mode: "add" | "subtract" | "replace" | "smooth"; radius: number; strength: number; value: number }
/** The gizmo's axes (Blender's Transform Orientation, Maya's Axis Orientation). */
export type MeshOrientation = "global" | "normal" | "custom"

/** The magnet's snap (3d-mesh.md 14): what a drag snaps to with no key held. */
export type MeshSnap = "none" | "grid" | "vertex" | "edge"

/** magerie.mesh.check's answer. It reads the shown parts unless asked for
 *  the hidden ones too; `hiddenFaces` says how many it left out. */
export interface MeshCheck {
  verts: number
  faces: number
  triangles: number
  hiddenFaces: number
  open: number
  openIds: number[]
  nonManifold: number
  nonManifoldIds: number[]
  flipped: number
  flippedIds: number[]
  zeroArea: number
  zeroAreaIds: number[]
  /** The same faces with the points at one place joined across parts, as a
   *  renderer sees one surface: a seam fault between two parts shows here
   *  (each part's own border, open above, is closed here when it meets another). */
  welded: { open: number; openIds: number[]; nonManifold: number; nonManifoldIds: number[]; flipped: number; flippedIds: number[] }
  /** Seam gaps: places where two parts' vertices meet (a seam's twins) with
   *  different weights, so posed the seam opens; every such vertex, and their ids. */
  seamGaps: number
  seamGapVerts: number
  seamGapsIds: number[]
  symmetry?: "x" | "y" | "z"
  /** The pairing tolerance in metres (info().pairTolerance), the places
   *  with no twin (copies at one place once), every such vertex, and their ids. */
  tolerance?: number
  unpaired?: number
  unpairedVerts?: number
  unpairedIds?: number[]
  /** Faces with no mirror twin: a corner unpaired, or the other side cut differently. */
  unpairedFaces?: number
  unpairedFacesIds?: number[]
  /** Centre points (each its own twin) off the plane by more than float
   *  noise, their ids, and the largest distance in metres: Snap to Symmetry puts them on it. */
  offPlane?: number
  offPlaneIds?: number[]
  offPlaneLargest?: number
  /** No non-manifold edge, flipped neighbour or empty face (held or welded),
   *  and with a symmetry no unpaired vertex or face and no centre point off the plane. */
  ok: boolean
}

/** An image plane's axis (3d-character-workflow.md, Set A 1): Front stands
 *  in X and Y facing +Z, Side in Z and Y seen from +X, Top in X and Z seen
 *  from above. */
export type MeshPlaneView = "front" | "side" | "top"

/** An image plane as the viewport draws it: the picture by its texture id. */
export interface MeshViewPlane {
  texture: string
  view: MeshPlaneView
  /** Metres tall, at the picture's own aspect. */
  height: number
  /** Metres along the picture's own right from the middle. */
  across?: number
  /** Metres from the ground to the picture's bottom edge (Top: its centre). */
  up?: number
  /** 0 to 1; default 0.5. */
  opacity?: number
  /** Flipped left to right. */
  flip?: boolean
}

/** Symmetry (MeshViewElement.setSymmetry; an op's "symmetry"): moves and
 *  ops mirrored across the plane of that axis through the origin. */
export type MeshSymmetry = "none" | MeshSymmetryAxis
export type MeshSymmetryAxis = "x" | "y" | "z"

/** One entry of pack's and unwrap's `scales`: the islands holding `faces`
 *  at `scale` times the common size (texels a metre), above 0. */
export interface MeshIslandScale {
    faces: number[]
    scale: number
}

export type MeshSelectBy = "all" | "none" | "invert" | "grow" | "shrink" | "linked" | "loop" | "ring"

/** The modeling ops the viewport runs on its selection (MeshViewElement.runOp). */
export type MeshModelingOpName = "extrude" | "inset" | "bevel" | "loopCut" | "merge" | "bridge" | "dissolve" | "delete" | "mirror"
  | "fill" | "flip" | "duplicate" | "subdivide" | "connect" | "knife" | "edgeSlide"
  /** The shade op on the selection (Face Mode, or the whole mesh in Object Mode); Mark Hard and Soft in Edge Mode. */
  | "shadeSmooth" | "shadeFlat" | "markHard" | "markSoft"
  /** Mark Seam and Clear Seam in Edge Mode; Unwrap (the selected faces in
   *  Face Mode, else the whole mesh) and Pack (the whole mesh's islands) in any. */
  | "markSeam" | "clearSeam" | "unwrap" | "pack"
  /** The UV Editor's Flip (the selected faces' islands mirrored left for
   *  right) and Unstack (they leave their mirrored pair, packed apart), in
   *  Face Mode. */
  | "uvFlip" | "unstack"
  /** Tris to Quads and Triangulate: the whole mesh in Object Mode, the selected faces in Face Mode. */
  | "trisToQuads" | "triangulate"
  /** Symmetrize (runOp's second argument the side kept, "+" or "-"): the
   *  whole mesh, or the selected faces in Face Mode, across the symmetry's
   *  plane (X when off). selectUnpaired: the vertices (faces in Face Mode)
   *  with no twin across it. snapSymmetry: near twins put exact. All three
   *  take runOp's params { tolerance } (metres). */
  | "symmetrize" | "selectUnpaired" | "snapSymmetry"
  /** A Check Body row's offenders selected: params are the checkBody op's (profile, templates, body?, select: the rule id). Not in Object Mode. */
  | "checkBody"
  /** The shaping tools: Shrink/Fatten and Slide Vertex start live; Smooth and Relax apply at once (params: factor, repeat). */
  | "shrinkFatten" | "smooth" | "relax" | "vertexSlide"
  /** Split at Selected Loops (the splitAtLoops op) on the selected edges, in Edge Mode. */
  | "splitAtLoops"

/** What the 3D viewport tells JS, in words (src/core/elements/MeshViewElement.h). */
/** An op as the Action Bar replays it (mesh::CommandRecord): the name, `at`
 *  and params it ran with, no ids. An amount op's params are { amount }. */
export interface MeshCommandRecord {
  name: MeshModelingOpName
  at: string
  params: Record<string, unknown>
}

export type MeshViewAction =
  /** `command`: present when an op made the edit (not a drag or an undo),
   *  absent for one the pointer placed (knife, edge and vertex slide). */
  | { type: "edit"; label: string; command?: MeshCommandRecord }
  /** A still Alt-click on the textured model: the albedo's colour under it,
   *  straight "#rrggbb", and the picture place read (u right, v up). */
  | { type: "pickColor"; color: string; u: number; v: number }
  /** Words for the editor's notice: why an op the menu ran was refused, or
   *  how many Select Unpaired found. */
  | { type: "notice"; text: string }
  /** The selection changed: how many of the mode's kind, and under symmetry
   *  how many more its mirror reaches (drawn lit, in the hover inks). */
  | { type: "selection"; mode: "object" | "vertex" | "edge" | "face"; count: number; mirrored: number }
  | { type: "contextMenu"; x: number; y: number }
  /** V tapped while a gizmo is up (held through a drag it snaps to vertices
   *  instead): the editor goes back to Select. */
  | { type: "pointerTool" }
  | { type: "camera" }
  /** The UV Editor picked islands: the faces now selected. */
  | { type: "uvSelect"; count: number }
  /** The readout: a typed number driving the drag or the live op ("Move X
   *  2.5 m"), or Extrude, Inset or Bevel's amount while the pointer drives it
   *  ("Inset  0.12 m", hint "Type a number"); null when it is done. Sent when
   *  the words change. */
  | { type: "typed"; text: string | null; hint?: string }
  /** The reach resized in the viewport (metres): the wheel during a drag or
   *  over the circle, or a drag on the circle. */
  | { type: "softRadius"; radius: number }
  /** The view cube turned the camera to a side ("Front") or switched its
   *  projection ("Orthographic", "Perspective"); x and y are the cube's
   *  bottom centre in the viewport's pixels, where the name shows. */
  | { type: "view"; name: string; x: number; y: number }
  /** The Skeleton editor's joint selection changed: the ids selected. */
  | { type: "joints"; ids: number[] }
  /** Animate: the picked IK square, pole or hand gear changed ("" none). */
  | { type: "control"; name: string }
  /** Scene mode: a click picked (Shift toggles, Cmd removes, Cmd + Shift
   *  adds; a miss clears): the selected objects, and the clicked set
   *  placement's index (-1 none). */
  | { type: "sceneSelection"; objects: number[]; placement: number }
  /** Scene mode, Move (W): each moved object's place under its parent (or
   *  joint) as the gizmo drags ("live"), then on the release ("commit") or
   *  Escape ("cancel", no moves). */
  | { type: "sceneMove"; phase: "live" | "commit" | "cancel"; moves: Array<{ object: number; position: [number, number, number] }> }
  /** Show Joints: the joint under the pointer changed (id 0: none), its
   *  name and where it is in the viewport's pixels. */
  | { type: "jointHover"; id: number; name?: string; x?: number; y?: number }
  /** Clip playback (setPlayback): the clip (null: stopped, at rest), the
   *  time in seconds, the frame, the clip's frames and length. */
  | { type: "playback"; clip: string | null; time: number; frame: number; frames: number; length: number; playing: boolean }

/** The viewport's state, for tests and the agent. */
export interface MeshViewState {
  mode: "object" | "vertex" | "edge" | "face"
  tool: "select" | "move" | "rotate" | "scale"
  drag: "none" | "press" | "box" | "gizmo" | "orbit" | "pan" | "dolly" | "rightPress" | "fly" | "cube" | "softRing" | "weightStroke" | "altPress"
  /** The hovered element's id (Component Mode), 0 for none. */
  hover: number
  objectHover: boolean
  /** The gizmo handle under the pointer or dragged. */
  handle: "none" | "x" | "y" | "z" | "xy" | "yz" | "zx" | "view"
  objectSelected: boolean
  /** Selected ids of the mode's kind, ascending. */
  selected: number[]
  xray: boolean
  /** Drawn as a node preview draws it, while the editor moves in or out. */
  bare: boolean
  /** The magnet's snap; a held X, V or C wins while it is down. */
  snap: MeshSnap
  symmetry: MeshSymmetry
  /** Soft selection, and how many vertices past the selection it reaches now. */
  /** ring: soft selection's circle in the viewport's points (null: none
   *  drawn); ringHot: the pointer is on it, so a press or the wheel sizes it. */
  soft: MeshSoftSelect & { reached: number; ring: { x: number; y: number; r: number } | null; ringHot: boolean }
  orientation: MeshOrientation
  camera: MeshCamera
  gridStep: number
  rendered: boolean
  /** Image planes drawn now (facing the camera, their picture found). */
  planes: number
  /** The last draw put the material's picture on the surface. */
  textured: boolean
  /** The gizmo's pivot on screen, in the viewport's own pixels, when there is one. */
  pivot?: { x: number; y: number }
  /** The view cube: its centre, the part under the pointer, a snap running,
   *  and where each part is, in the viewport's own pixels. */
  cube: {
    x: number
    y: number
    hover: MeshViewCubePart | "none" | "ring"
    parts: Record<MeshViewCubePart, { x: number; y: number }>
  }
  /** The number typed so far, null when none. */
  typed: string | null
  /** The Skeleton editor (setSkeleton): the joints selected and hovered (0
   *  none), the tool, a drag running, the ball's radius in px, and each
   *  joint's place on screen by id, in the viewport's own pixels. Also
   *  under Show Joints (setShowJoints): `own` then, and `bent`, how many
   *  joints the bend turns (0 at rest). */
  joints?: {
    selected: number[]
    hover: number
    tool: "select" | "joint"
    dragging: boolean
    /** A joint dot's radius and its grab radius, px. */
    radius: number
    reach: number
    /** setOverlaySize, an unpicked control's line width and its grab
     *  distance from the line, px. */
    overlay: "world" | "screen"
    lineWidth: number
    controlReach: number
    /** The user's Overlay Scale (setOverlayScale), 1 as designed. */
    overlayScale: number
    own: boolean
    bent: number
    at: Record<string, { x: number; y: number; r: number }>
    /** The Skeleton editor's view (setPosing): Build draws the joints at
     *  rest, Animate the controls on the pose. */
    view: "build" | "animate"
    /** Animate: the controls drawn, each with a point on its curve in the
     *  viewport's own pixels (joint: the one it sits on, a square's hand or
     *  foot, a pole's elbow or knee). */
    controls?: Array<{ id: number; name: string; kind: MeshControlKind; joint: number; x: number; y: number; cx: number; cy: number }>
    /** Animate: the picked IK, pole or curl control, "" for none. */
    control?: string
  }
  /** Scene mode: the selection, and what the last frame drew (cpuMs: its
   *  cull, gather and encode on the CPU). */
  scene?: {
    id: string
    selected: number[]
    placement: number
    frames: number
    draws: number
    cells: number
    visibleCells: number
    instances: number
    visibleInstances: number
    triangles: number
    cpuMs: number
  }
  /** The UV Editor's view (setUVView): its centre and half its shorter side in UV,
   *  the drag, whether the checker stands in for a picture, and the selection's
   *  box in UV with its corners in the view's own pixels (u0v0, u1v0, u1v1, u0v1). */
  uv?: {
    centre: [number, number]
    reach: number
    drag: "none" | "press" | "move" | "scale" | "turn" | "pan"
    checker: boolean
    box?: { uv: [number, number, number, number]; corners: Array<{ x: number; y: number }> }
  }
  /** The live modeling op and the record it would apply (null before the pointer sizes it). */
  live: {
    name: MeshModelingOpName
    op: MeshOp | null
    /** The knife: the points clicked, and the one under the pointer. */
    points?: Array<{ edge: number; factor: number } | { vert: number }>
    hover?: { edge: number; factor: number } | { vert: number } | null
  } | null
}

/** How a view lights the surface: "lit" the editor's light, "unlit" the
 *  colour as stored (a picture as a game draws it unlit), "value" its luma
 *  (Rec. 709) in grey, "slots" each material slot a flat colour, its
 *  swatch, in the editor's light. */
/** MeshViewElement.surfaceAt. */
export interface MeshSurfaceHit {
    face: number
    part: number
    u: number
    v: number
    pixelsPerUV: number
    /** False on a mesh with no UVs: the face is hit, but no picture place lies under it. */
    mapped: boolean
}

/** MeshViewElement.strokeFaces: each face's id, its part, and how many cells of
 *  the stroke it shows in (its share of it). */
export interface MeshStrokeFaces {
    faces: number[]
    parts: number[]
    cells: number[]
    /** In the UV Editor, the stroke's own box in the layout: u0, v0, u1, v1. */
    uv: [number, number, number, number] | null
}

/** MeshViewElement.paintCamera. */
export interface MeshPaintCamera {
    eye: [number, number, number]
    forward: [number, number, number]
    right: [number, number, number]
    up: [number, number, number]
    tanHalfY: number
    distance: number
    ortho: boolean
    width: number
    height: number
}

export type MeshShading = "lit" | "unlit" | "value" | "slots" | "weights"

/** A chosen light in place of the editor's, under Lit only
 *  (docs/design/mesh-light.md): a sun, an ambient from every side, and how
 *  the two combine. Colours as stored (encoded, as the albedo is); the sun's
 *  may pass 1. The app's named lights are js/src/mesh's MESH_LIGHTS. */
export interface MeshLight {
  /** Towards the sun, world space (+y up, +z the front); any length but 0. */
  sunDirection: [number, number, number]
  sunColor: [number, number, number]
  ambient: [number, number, number]
  /** The light clamped per channel before the albedo takes it,
   *  albedo x saturate(ambient + sun x N.L), as a fixed-function game light
   *  does; else the colour is clamped after. Default false. */
  lightFirst?: boolean
}

export interface MeshRenderOptions {
  width: number
  height: number
  /** 2 (default) box-filters a 2x render: a 1x display, the board preview. */
  supersample?: 1 | 2
  /** Absent members take the framed default (yaw 45, pitch 30, the mesh whole). */
  camera?: Partial<MeshCamera>
  /** A texture drawn on the surface by the mesh's UVs, in place of
   *  surfaceColor wherever it is opaque (the material's albedo). Ignored
   *  for a mesh with no UVs. Mac only so far: Windows draws the plain
   *  surface. */
  albedo?: string
  /** Each further material slot's picture by slot (index 0 is `albedo`'s;
   *  null for none). The mesh's slots (info().slots) set each one's colour,
   *  mode, sides and shading. */
  slots?: Array<string | null>
  /** The light each material slot gives off (its material's Emissive), its
   *  colour in the picture, by slot, slot 0's first (null for none). It is
   *  added under Lit only; a mesh with no UVs takes only a 1x1 one. */
  glows?: Array<string | null>
  /** Default "lit". */
  shading?: MeshShading
  /** A chosen light in place of the editor's, under Lit only. Null with
   *  lastError for one that is not a MeshLight. */
  light?: MeshLight
  /** The albedo sampled nearest, not bilinear: a texel a square. */
  pixels?: boolean
  /** The UV checker on the surface in the albedo's place: 8 by 8 cells, a
   *  hue a column, brighter up the picture, a dark notch in each cell's
   *  corner nearest (0, 0). Null with lastError for a mesh with no UVs. */
  checker?: boolean
  /** The mesh drawn posed: at `time` seconds (default 0) of this clip of
   *  its rig. The camera frames the pose. */
  clip?: string
  time?: number
  /** The UV layout in place of the mesh: the picture's square (the albedo
   *  or the checker, dimmed where no face uses it), every face flat at its
   *  UVs, outlines always, a mirrored face in selectedColor's tint. The
   *  camera is ignored; the one answered looks at the layout's centre. */
  uv?: boolean
  /** false: nothing marked selected, on the surface or in the lines.
   *  Default true (the preview shows the selection). */
  selection?: boolean
  /** Overlay edges, selected ones in selectedColor, with round joins. */
  lines?: boolean
  lineWidth?: number
  /** Straight-alpha RGBA 0..1. The background defaults to transparent. */
  background?: number[]
  /** The surface no material colours: a slot given a colour draws that. */
  surfaceColor?: number[]
  selectedColor?: number[]
  lineColor?: number[]
}

declare module "./magerie" {
  interface MagerieGlobal {
    mesh?: {
      /** A new, empty editable mesh.
       *  @owns magerie.mesh.release */
      create(): OwnedId | null
      /** Frees an editable mesh. False for an unknown id. */
      release(id: string): boolean
      /** The mesh is that Mesh node's, for native readers that know only the
       *  node (Record Mode's board hash). Release unbinds it. */
      bindNode(id: string, nodeId: string): boolean
      /** How many editable meshes are live. */
      count(): number
      /** Runs one op. An edit is one undo step in the mesh's own history;
       *  only the mesh-edit ActionLog action calls undo / redo. A changed
       *  selection is one selection step. */
      apply(id: string, op: MeshOp): MeshOpOutcome | null
      /** Native retarget. Preview is ephemeral, apply adds one undo step. Null source clears a preview. */
      retargetClip(id: string, source: string | null, options?: MeshRetargetProfile & { mode?: "inspect" | "preview" | "apply" }): MeshRetargetReport | null
      retargetProfiles(id: string): Record<string, MeshRetargetProfile> | null
      undo(id: string): boolean
      redo(id: string): boolean
      /** The selection step on top of the history undone or redone (the 3D
       *  editor's Cmd+Z); false when an edit is on top. A selection step
       *  (a changed selection or component mode) is the engine's alone: no
       *  ActionLog action, so it never marks the board changed. */
      undoSelection(id: string): boolean
      redoSelection(id: string): boolean
      /** The component mode the editor works in; the next selection step
       *  records the switch. `opening` takes it with no step. */
      setMode(id: string, mode: string, opening?: boolean): boolean
      /** Edit steps (undo, redo), the mode the history is at, and selection
       *  steps (selectionUndo, selectionRedo). */
      history(id: string): { undo: number; redo: number; undoLabel: string; mode: string; selectionUndo: number; selectionRedo: number } | null
      setHistoryCap(id: string, steps: number): boolean
      /** Forgets every undo and redo step: a mesh seeded where its node starts. */
      clearHistory(id: string): boolean
      /** Replaces the mesh from .mmesh bytes; its history starts empty. */
      load(id: string, bytes: ArrayBuffer | Uint8Array): boolean
      /** The mesh as .mmesh bytes (the asset a board saves). */
      toBytes(id: string): ArrayBuffer | null
      /** The selected faces (shown ones) as a mesh of their own, .mmesh
       *  bytes: their UVs, submeshes and marks, no skeleton or weights. The
       *  3D editor's Copy; join with part "new" pastes it. Null with no
       *  face selected. */
      pieceBytes(id: string): ArrayBuffer | null
      /** The mesh as a binary glTF 2.0 file (.glb): triangulated (glTF
       *  holds triangles only; each primitive's extras.magerie.faces lists
       *  the faces, a corner's written vertex and mesh vertex each, for our
       *  own import to restore them), hidden
       *  faces included, POSITION and NORMAL, TEXCOORD_0 when the mesh has
       *  UVs, one material; metres, +Y up. `name` names the node in the
       *  file. `albedoPng` (a PNG file's bytes) becomes the material's base
       *  colour texture when the mesh has UVs. A mesh with a skeleton and
       *  weights is written skinned, a clip an animation; `thin` above 0
       *  drops a clip's keys their neighbours give back to within it.
       *  `attributes` names the mesh's named numbers to write a vertex, each
       *  as the custom attribute _NAME (a float); a name the mesh lacks fails.
       *  A mesh with material slots (info().slots) writes a material a slot,
       *  each primitive on its part's; `slotPictures[i]` is slot i's PNG
       *  (slot 0's is `albedoPng`; index 0 is ignored).
       *  Null for a mesh with no faces. */
      toGlb(id: string, name?: string, albedoPng?: ArrayBuffer | Uint8Array, thin?: number, attributes?: string[], slotPictures?: Array<ArrayBuffer | Uint8Array | null>): { bytes: ArrayBuffer; vertices: number; triangles: number; textured: boolean; joints: number; clips: number; keys: number; unweighted: number } | null
      /** The base colour picture a .glb file carries inside it (the first
       *  part's material that has one), as the PNG or JPEG file stored
       *  there. Null when the file has none. */
      glbPicture(bytes: ArrayBuffer | Uint8Array): { extension: "png" | "jpg"; bytes: ArrayBuffer } | null
      /** Each material slot's picture, in the slots the import op makes
       *  (null for a slot with none). Slots whose picture is the same bytes
       *  hold the same object. Null when the file has no picture. */
      glbPictures(bytes: ArrayBuffer | Uint8Array): Array<{ extension: "png" | "jpg"; bytes: ArrayBuffer } | null> | null
      /** The light each material slot gives off, in the slots the import op
       *  makes (null for a slot with none): `color`, 0..1 as a hex colour
       *  holds it (a file's brighter glow is held at 1), over `picture`
       *  (null: the colour alone). `baseOf`: the picture is glbPictures'
       *  for that slot. `secondUVs`: the picture lies by other
       *  UVs than the file's first set, and the import gives the mesh those
       *  too; `noRoom`: it does not (a draw has 32 slots, and each such glow
       *  takes one more). Null when nothing in the file glows. */
      glbGlows(bytes: ArrayBuffer | Uint8Array): Array<{ color: [number, number, number]; picture: { extension: "png" | "jpg"; bytes: ArrayBuffer } | null; baseOf?: number; secondUVs?: true; noRoom?: true } | null> | null
      /** The materials the file's primitives use that get no slot of their
       *  own (a mesh has 32 at most): they draw with the first slot, its
       *  picture and colour. Their names, in the file's order; [] for none. */
      glbFoldedMaterials(bytes: ArrayBuffer | Uint8Array): string[]
      /** The source's mesh (an engine id, or a snapshot: a Mesh port's value), shared until either side's next edit; no history. From an engine, its fed record too (a duplicate holds what the source does); from a snapshot, none. */
      copyFrom(id: string, sourceId: string): boolean
      /** A wired Mesh node's input (#1449): the mesh becomes the snapshot's, shared, remembered as what it was fed, unedited (info().fed). With `step`, one undo step ("Take Input": undo brings back the mesh, its edits and its fed record); without, no history. False when either is missing. */
      feed(id: string, snapshotId: string, step?: boolean): boolean
      /** A snapshot's content hash (the same 16 hex digits as info().hash), null when there is none. */
      snapshotHash(snapshotId: string): string | null
      /** Wears the skeleton engine's rig as Skeleton node `skeletonNodeId`'s (joints and clips shared, weights moved by id on a second wear, by name on a first), or cuts the wire with null: the mesh keeps its joints and weights, the clips stay with the skeleton. An undo step unless nothing changed, or `settle` and the mesh has no history (a wear on load). */
      wear(id: string, skeletonMeshId: string | null, skeletonNodeId?: string, settle?: boolean): MeshOpOutcome | null
      /** The Skeleton node's live pose (src/core/mesh/anim/LivePose.h): every view of a body wearing it (the 3D editor, the board preview, the Scene) skins with it from the next frame. `world` is each joint's world matrix, 16 numbers a joint (column-major, poseLayers' `joints` shape) of the skeleton engine `id`'s rig; null back to rest (no engine needed). Not saved, not undone. False when it does not fit the rig. */
      setLivePose(id: string, skeletonNodeId: string, world: ArrayLike<number> | null): boolean
      /** The live pose set for a Skeleton node, null when none. */
      livePose(skeletonNodeId: string): Float64Array | null
      /** The rig's kept pose (the pose op) as world matrices, 16 a joint
       *  (poseLayers' `joints` shape), its controls solved and its hold over it;
       *  null with no rig, or at rest with nothing held. */
      keptPose(id: string): Float64Array | null
      /** The kept pose's control values (ik, pole, curl); [] at rest; null with no rig. */
      controlPose(id: string): MeshControlValue[] | null
      /** A control's or joint's code name as a person reads it: "foot.L.ik"
       *  "Left Foot", "knee.R.pole" "Right Knee Pole" (the undo labels' words). */
      plainControlName(name: string): string
      /** The rig's keyed clips (src/core/mesh/anim/Keys.h): each channel's key frames and eases (0 linear, 1 smooth, 2 hold). Each one's bake is the clip of its name in info().clips. Null with no rig. */
      keyedClips(id: string): MeshKeyedClip[] | null
      /** A keyed clip's pose at `frame` (fractions between frames), its controls solved: world matrices, 16 a joint (poseLayers' `joints` shape). Null with no keyed clip of that name. */
      keyedPose(id: string, clip: string, frame: number): Float64Array | null
      /** A keyed clip's control values at `frame` (controlPose's shape). Null with no keyed clip of that name. */
      keyedValues(id: string, clip: string, frame: number): MeshControlValue[] | null
      /** The rig's controls (docs/design/3d-rig-controls.md): its stored
       *  list, else `defaults` (a template's controls by joint name), else an
       *  FK circle on every joint but a twist joint. Null with no rig. */
      controls(id: string, defaults?: MeshControlSpec[]): MeshControlInfo[] | null
      /** The Skeleton node id the mesh wears ("" for none); null for no such engine. */
      wornFrom(id: string): string | null
      /** A Skeleton node's engine takes the source's rig (joints, clips, controls) as its own, one undo step (none with `settle` on a mesh with no history); refused when it has joints already. */
      adoptRig(id: string, sourceId: string, settle?: boolean): MeshOpOutcome | null
      /** A Skeleton node's engine fitted to the body `sourceId` built from dials (a Creature part): a joint the body names takes its rest place and frame, any other moves with its parent; ids, the kept pose, clips and controls stay. Never an undo step (the dials are the undo). The joints moved, 0 for none; null when either has no joints. */
      fitRig(id: string, sourceId: string): number | null
      info(id: string): MeshInfo | null
      /** The mesh's health: triangles, edges on an open border, edges of
       *  three faces or more, neighbours wound against each other, faces of
       *  no area, and with a symmetry the vertices with no twin across it.
       *  Each count has the first 20 ids beside it (`openIds`). */
      /** The shown parts' health unless `hidden`; welded across parts too. */
      check(id: string, symmetry?: "x" | "y" | "z", hidden?: boolean): MeshCheck | null
      /** The rigged body posed in each pose and measured: unweighted and
       *  under-weighted vertices, weight across sides or far from its bone,
       *  and per pose triangles turned over, edges stretched or crushed and
       *  vertices pulled out (null: no rig or weights, or a bad pose; the
       *  reason in lastError()). */
      poseCheck(id: string, poses: MeshStockPose[], options?: MeshPoseOptions): MeshPoseCheck | null
      /** A map for the body's own skeleton onto a skeleton template (its
       *  file's JSON), proposed from the joint names, chains and places
       *  (src/core/mesh/retarget/ProposeMap.h); reads only. Null: no skeleton. */
      proposeMap(id: string, template: { joints: MeshTemplateJoint[] }): MeshMapProposal | null
      /** The body in one stock pose, to show (the 3D editor's Pose Check):
       *  a new mesh posed, the faults and their places. Null as poseCheck. */
      posePreview(id: string, pose: MeshStockPose, options?: MeshPoseOptions): MeshPosePreview | null
      /** Check Body: the mesh measured against a profile (null: not a
       *  profile; the reason in lastError()). The selection is left alone. */
      checkBody(id: string, profile: MeshCheckBodyProfile, options?: { templates?: Record<string, unknown>; body?: string }): MeshCheckBodyReport | null
      /** Every element by id (agents, tests). */
      elements(id: string): MeshElements | null
      /** The mesh in bulk, a row a vertex in the vertices' order. */
      arrays(id: string): MeshArrays | null
      /** The skin at `time` seconds of the named clip, or at rest with no
       *  clip. Null (see lastError) for a clip the mesh does not have. */
      posed(id: string, clip?: string | null, time?: number, frame?: number): MeshPose | null
      /** posed's answer with several clips blended (src/core/mesh/anim): each
       *  joint's place a weighted line and its turn slerped, the weights over
       *  their sum; a cross-fade is two layers. clip null or "" is the rest. */
      /** `edits` changes the clip's edit (Retime, Layers) for this pose only: its layers' weight or mute by name, other retime pins ([] plays it unretimed). Null with lastError for a layer the clip has not or pins the retime op would refuse. */
      poseLayers(id: string, layers: Array<{ clip: string | null; time: number; weight?: number; edits?: MeshClipEditOverrides }>): MeshPose | null
      /** The clip's marks (its markers, the clip's named events) at times in
       *  [t0, t1) of a play, in time order; a looping clip's repeat each lap. */
      clipMarks(id: string, clip: string, t0: number, t1: number): Array<{ name: string; time: number }> | null
      /** Two-bone IK on world places (src/core/mesh/anim/Solve.h): root `a`,
       *  middle `b`, end `c` aimed at `target`, the bend plane through `pole`,
       *  bone lengths kept. `rootTurn` turns the chain about `a`, then
       *  `midTurn` the lower bone about the new middle (world turns, x y z w).
       *  Out of reach the straight chain points at the target. Pure. */
      solveTwoBone(chain: { a: number[]; b: number[]; c: number[]; target: number[]; pole: number[] }): { mid: number[]; end: number[]; rootTurn: number[]; midTurn: number[]; reached: boolean } | null
      /** The clip's pose (null: rest) with IK limbs solved as EvaluatePose
       *  solves them (SolveLimbs, then twists): world matrices in
       *  poseLayers' shape, as doubles. Joints by name; `endTurn` (a world
       *  turn) orients the end; limits are degrees on the joint's X Y Z
       *  channels in its orient frame and rotate order. For tests. */
      solveLimbs(id: string, clip: string | null, time: number, limbs: Array<{ root: string; mid: string; end: string; target: number[]; pole: number[]; endTurn?: number[]; rootLimits?: { min?: number[]; max?: number[] }; midLimits?: { min?: number[]; max?: number[] } }>): { joints: Float64Array; solved: number } | null
      /** A foot control's roll (Solve.h FootRoll): pivots in the control's
       *  frame (`control` a column-major world matrix, identity by default),
       *  roll / rock / toeTap in degrees. `ankle`: the ankle's world target
       *  matrix; `ballTurn`: the ball joint's local turn. */
      footRoll(id: string, foot: { ankle: string; ball: string; control?: number[]; heel: number[]; ballPivot: number[]; tip: number[]; ankleAt?: number[]; roll?: number; rock?: number; toeTap?: number; ballAngle?: number }): { ankle: number[]; ballTurn: number[] } | null
      /** The mesh (an editable one, or a snapshot drawn at rest) drawn into a new texture; `camera` is the one used.
       *  @owns magerie.gpu.releaseTexture */
      render(id: string, options: MeshRenderOptions): { textureId: OwnedTexture; width: number; height: number; camera: MeshCamera } | null
      /** Add Layout to Picture: the UV outlines alone on a clear picture of
       *  that size, the square 0..1 filling it (v = 1 the top row); black,
       *  one pixel at 1024 unless told. `slots`: only the faces of those
       *  material slots (the ones that draw with that picture). Null (see lastError) with no UVs.
       *  @owns magerie.gpu.releaseTexture */
      uvLayout(id: string, options: { width: number; height: number; slots?: number[]; lineColor?: [number, number, number, number]; lineWidth?: number }): { textureId: OwnedTexture; width: number; height: number } | null
      /** What a GPU bake reads of a snapshot (src/core/mesh/MeshBake.h): its
       *  triangles and two trees as one RGBA32F picture, with where each
       *  part starts (texel numbers: the UV tree, the ray tree, the ray
       *  triangles) and the mesh's box. `mapped` of the `triangles` have
       *  area in the UVs. Null (see lastError) for a mesh with no faces or
       *  no UVs. `uvParts` keeps the UV tree to those parts' faces (one
       *  material slot's picture: other slots' UVs overlap it freely); the
       *  ray tree keeps every face. `{ slot }` keeps it to every part drawn
       *  with that material slot (0-based); null for a slot with no faces.
       *  `{ high }` adds a High mesh's sections (MeshBakeHigh).
       *  @owns magerie.gpu.releaseTexture */
      bakeData(snapshotId: string, uvParts?: readonly number[] | MeshBakeOptions): ({ textureId: OwnedTexture; width: number; height: number; triangles: number; mapped: number; islands: number; uvNodes: number; rayNodes: number; rayTriangles: number; lo: [number, number, number]; hi: [number, number, number] } & Partial<MeshBakeHigh>) | null
      /** An immutable snapshot of the mesh now, one reference held.
       *  @owns magerie.mesh.releaseSnapshot */
      snapshot(id: string): OwnedId | null
      retainSnapshot(snapshotId: string): boolean
      releaseSnapshot(snapshotId: string): boolean
      snapshotCount(): number
      /** A copy of a snapshot's mesh through the ops in order, as a new snapshot (magerie-modify.d.ts); null with lastError(). */
      modify(snapshotId: string, ops: MeshOp[]): MeshModified | null
      /** The Terrain node's mesh (src/core/mesh/MeshTerrain.h): a grid of
       *  `samples` x `samples` vertices, `size` metres across, each raised
       *  by its packed height (R the high byte, G the low: 0 to 1) times
       *  `height` metres. `textureId` is samples x samples RGBA8. Built in
       *  place, a read that waits on the GPU: for a pass answering a read
       *  that leaves the board (ExecutionContext.blockingAssetLoads). A new
       *  snapshot (refcount 1, the caller's) or null with lastError(). */
      terrain(textureId: string, settings: { samples: number; size: number; height: number }): MeshModified | null
      /** terrain without a wait, for the board's own passes: read back
       *  without a GPU wait and built on a worker; `callback` gets what
       *  terrain answers, once, on a later frame. The texture is held until
       *  its copy lands, so the caller may release it at once. */
      terrainAsync(textureId: string, settings: { samples: number; size: number; height: number }, callback: (made: MeshModified | null) => void): void
      /** Several meshes as one new snapshot (src/core/mesh/MeshJoin.h MergeMeshes):
       *  the first copied, the rest joined by joint name, each one's submeshes
       *  under a folder of its name, slots shared when equal with the same
       *  picture; null with lastError() past 32 slots or a joint not found. */
      merge(pieces: MeshMergePiece[]): MeshMerged | null
      /** Why the last failed call failed. */
      lastError(): string
      /** What the last load that succeeded set aside (a clip it could not
       *  read, which the rest of the mesh opens without), or "". */
      lastNotice(): string
    }
  }
}
