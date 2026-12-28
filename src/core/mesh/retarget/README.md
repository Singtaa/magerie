# mesh/retarget/

From a body's own skeleton to a template's: the path from "an imported body
with its old skeleton" to "the same body on the standard humanoid".
Skeletons and rigging conform to modern standards and fit the Magerie
workflow. The reference bodies are a starting base; the skeleton they end on
is ours.

- **In:** a mesh with its own rig (a .glb import keeps the file's skeleton
  and weights, MeshGltf.h), a skeleton template (assets/skeleton-templates)
  and a map (assets/skeleton-templates/maps, or a private file): for each
  template joint, the body joint it sits at.
- **Out:** the same mesh on the template's joints, placed, oriented and
  weighted, in one undo step, with a report; and a pose check that reads the
  weights' faults by number.

No code here reads a joint name. The template, the map and the stock poses are
data; a game's joint names live only in its map file.

| File | What |
|------|------|
| `Retarget.h/.cpp` | Plain data, no `MeshData`: `Fit`, `Orients`, `Transfer`, `CheckRest`, `CheckPose`, and the quaternion helpers. |
| `Conform.h/.cpp` | The mesh side: the `conformSkeleton` op (MeshOps dispatches it) and `TemplateFrames`, which the `skeletonTemplate` op (MeshJoints.cpp) calls so Add Skeleton gives the template's frames too. `Conform.h` also declares the pose check. |
| `Digits.h/.cpp` | Internal: the conform's finger fit, each digit's joints put on its own skin (below). |
| `MatchRest.h/.cpp` | Internal: the conform's `matchRest`, the template's rest pose put on the body (below). |
| `PoseCheck.cpp` | `PoseCheckJson` and `PosePreview` (the bindings `magerie.mesh.poseCheck` / `posePreview`): stock poses measured on shown parts by default, with a severity floor; given the body from before a conform and the report's `from` map, the pose goes onto the old skeleton too (each template joint's world turn to the body joint it came from), and each pose says which faults the conform added, by part. |
| `ProposeMap.cpp` | `ProposeMapJson` (`magerie.mesh.proposeMap`): a map proposed for a body with none, by names (a shared prefix dropped, the side rule, words to roles), chains (spine first and chest last, fingers by depth) and places (a joint within 8% of the height under its mapped ancestor; a sideless left joint's right twin by its mirrored place); read only, each entry says how it was found. The agent path over it: `js/src/mesh/conformAgent.ts`. |
| `RetargetText.h` | Internal: the JSON text pieces and the rest and weight reads both .cpp files share. |

## The fit

1. **Mapped joints** sit at their body joint, or `t` of the way between two
   (`{ between: [a, b], t }`, a collarbone the body never had, between its
   chest and its arm).
2. **The template's size on this body:** a least-squares scale and offset
   over the mapped joints (both face +Z, so no turn).
3. **Unmapped joints**, parents first: between a mapped ancestor and a
   mapped descendant, along the line between them as far as the template
   has it, the template's offset from that line scaled to the body's
   length; past the last mapped joint (fingers on a body with one finger
   joint, eyes, sockets), off the parent at the scale of the parent's own
   bone (clamped to half and twice the overall scale).
4. **Symmetric** (the default): the middle is x = 0 when the skin mirrors
   there (99% of vertices have a twin by the mesh tools' rule,
   `MeshSymmetry.h` `Twins`; `fit.plane` "mesh"), else the mean x of the
   mapped centre joints (else of every centre joint and pair midpoint;
   "joints"); each centre joint goes on it, each pair to the mean of the
   left and the right's mirror. On the mesh's plane the made skeleton is
   then snapped exact by the one pairing rule (`MeshSides.h` `PairJoints`:
   by name, else by mirrored place), kept chains included (`fit.snapped`,
   `fit.worstSnap`): an exporter's half millimetre off the skin's middle
   would otherwise put every pair a millimetre off its mirror. A
   centre joint is one with no side whose ancestors have none: a sideless
   joint under a side (`socket.shield` on `forearm.L`) stays where it fits. The
   report names the pair that moved most (`worstAsymmetry`, `worstPair`).
   A centre joint the map feeds from one bone of a body pair (lip.upper
   from `Head.18`, its twin `Head.23`) lands on the middle half the pair's
   width from that bone: `fit.centreFromPair` names it, its bone and the
   twin, and the card says to map it `{ between: [bone, twin] }`.

A map lists the left side; a right joint with no entry takes its left twin's,
each body name's side swapped by the one side rule, `MeshSides.h`
`MirrorName` (`hand.L` / `hand.R`, `_L` / `_R`, `LeftArm` / `RightArm`,
`EXP_L1_Brow` / `EXP_R1_Brow`, `ThighL` / `ThighR`). A centre name stays as
it is. A kept joint's side is its name's by the same rule.

## The frames

Each template joint's orient (the editing frame, MeshRig.h) is set by a rule:
the primary axis (default `+Y`) aims at the joint's `aim` (a joint, default
the first child, or a direction), the secondary (default `+Z`) leans toward
`up` (default `[0, 0, 1]`, forward), the third completes a right-handed
frame. `aim: null` and leaves take the parent's frame. A right joint applies
the same rule to its own places, its directions mirrored, as Blender's
X-mirror does. A joint may give its `orient` outright and its `rotateOrder`.
The humanoid's choices: down the bone +Y, forward +Z on the spine and limbs,
the back of the hand +Z on the hand and fingers (so a curl is a turn about
X), the foot and toe +Y forward with +Z up. Rest rotations stay none (plan
v2, call 3); the frame only changes how a turn is shown, keyed and mirrored.

## The weights

Each body joint's weight goes to the template joints whose `weightsFrom`
names it (the joint an entry is placed at, the nearer of a `between`'s two,
or the entry's `weights`, `null` for none, `{ weights }` alone for a joint
placed by proportion that takes weight, four knuckles from one finger
joint). Across several (a split), a vertex's share goes by its nearness to
each one's bone, `(nearest / d)^4`, so the nearest takes it and one twice as
far takes 1/16. A body joint no entry names (a twist bone the map leaves
out, an end joint) hands its weight to its nearest ancestor that one does. Several body joints
feeding one new joint merge by sum. Rows keep the heaviest four, normalised,
the bind's rule. Reported: vertices under-weighted before, vertices that lost
weight to a body joint with no heir, vertices left unweighted, splits,
merges, the joints handed to an ancestor, orphans, and the template joints no
vertex took (the body never had them: rebind or paint them).

The body's clips come across by the world, a frame at a time (the body
posed whole with `PoseFrame`, twists applied). A new joint that maps one to
one (placed `at` one body joint, that body joint used by no other entry)
takes its source's world turn (the rests are unturned, so a world turn
carries as it is), any other its parent's. Every new joint standing on a
body joint (`at` it, or a `between`'s weights joint; kept joints on
themselves) goes where that joint carries it; where its parent's pose does
not put it there, it gets a translation track. So motion on body joints
with no heir is composed, not dropped: a root's walk reaches the pelvis, a
folded second spine's turn the chest, arms and head (`clips.composed`,
`composedFrom`). Motion that reaches no new joint (a helper, a folded leaf
whose skin went to its parent) is `clips.lost`, `lostFrom`, and
`lostTranslations` counts those that moved: the card's first line says so.
After the carry, `clips.drift` poses each clip, every frame, on both
skeletons and reports the farthest any new joint standing on a body joint
is from where it should be (the card calls past 0.1 mm a fault). Nothing is
retimed; markers, rate and loop stay. Rig controls are dropped with the
joints (counted).

**The fingers on their skin** (on unless `fitDigits: false`): so the skeleton
is right for the hands. A body's own rig can keep its finger joints off its
fingers (the R3 starter's sat 14 to 20 mm off at
the knuckles, its last joints 37 to 42 mm short of the tips), and a joint
placed by proportion knows nothing of the skin. After the weights move, each
digit (a chain of two or more template joints, one of three or more from one
joint, no twist, face or socket joint) is found by its own weight: the shown
vertices carrying half their weight or more on it. Its first joint goes to
the middle of the ring where its skin meets the hand's (the hand's vertices
on an edge with its own); each next one to the middle of the digit's cross
section where its weight blends with the one before; a last joint no vertex
weighs on, to the tip. A digit is left as it was when its first joint shares
its body bone's weight (a mitten's knuckles from one finger bone), it has
under three vertices of its own, it is at most twice as long as wide, or its
stations do not run toward the tip; so is a joint already within a quarter
of the digit's width of its place. The frames are made again on the new
places and the weights moved again: a joint fed one to one from a body
joint keeps exactly its weights, a split goes by the new nearness. The clips
follow (a fed joint that moved gets a translation track, as above).
Reported as `fit.digits`: digits found and fitted, last joints put at the
tip, joints moved, the farthest and which, and the digits left as they were.

**Match the template's rest pose** (`matchRest: true`, opt-in; gap
5: one A-pose for every body). After the carry, each template joint with a
side and an aim joint (not a twist or a face joint) is turned, parents
first, the shortest swing that points its bone the template's way; kept
joints and everything below follow. The skin moves by its new weights as
that rest change skins it (hidden parts too; a vertex with no weight stays,
`stayed`). The rests are unturned, so the new places are the new bind; the
template's frames are made again on them (a thumb's curl axis is the
template's). The skin is baked, so no clip keyed on the old rest can
follow it exactly where weights blend (measured 9.6 and 23.6 mm on
real bodies): a body with clips is refused unless `dropClips: true`, which
drops them (`dropped.clips`). The bake keeps linear blending's own
narrowing where two bones turned unlike share a vertex, about cos(t / 2)
across the bend (0.93 of a ring's area at a 44 degree thumb, 0.99 at the
made body's shoulder and elbow). Reported as `fit.matchRest`: joints
turned, the most one turned and which. The model that keeps clips, a rest
kept apart from the bind: docs/design/3d-rest-vs-bind.md.

## Modern skeletons: kept chains, twist and face joints, helpers

The base bodies carry 200 to 290 bones: real fingers, twist
and helper bones, dozens of face bones. The conform treats each kind so that
nothing goes stiff and the report stays a few lines:

- **Kept chains** (the map's `keep`): a body joint's name, a pattern with
  `*` (the map's prefix tried first), or `{ under: body joint }` for every
  joint below it (below a joint the map names too). Each match the map does
  not name, with its unnamed descendants, is kept as an extra joint after
  the template's: its own
  place, frame, turn order, weights and motion (its clips carry, one to one
  with itself), hanging from its nearest named ancestor's new joint. A face
  is `{ under: "head" }`; a tail, braids and cloth flaps are their names or
  patterns. A kept joint with no weight or motion at or below it (an end
  joint) is dropped. A kept name loses the map's prefix and is made a valid
  joint name, numbered when the template has it already.
- **Twist joints** (the template's `twist`, assets/skeleton-templates/README.md):
  fed when the map names a body twist bone for one (its place, its weight);
  otherwise placed on the limb where the template has it, sharing the limb's
  weight, the half of the limb's bone nearer it its own (`TemplateJoint::twist`,
  used by Transfer and the rest check alike). Each new twist joint carries its
  driver and share, so the pose function turns it (MeshRig.h `ApplyTwists`).
  Motion carried from a body's twist bone onto a twist joint would turn it
  twice, so its key is the carried turn with the driver's share taken back
  out, frame by frame (`UnshareTwists`, counted in `clips.twistTracks`). A
  fed twist joint whose bone has no turn in a clip (a translation track
  only) gets a rest track there, the share taken out of it too, so it holds
  still as its bone did rather than take a share of the limb's twist. A
  body twist bone the map leaves out folds into its limb's joint.
- **The face set:** a face joint named in the map is fed from that bone; a
  face bone not named stays a kept chain under `{ under: "head" }`, hanging
  from the fed joint above it when there is one. No weight is discarded.
- **Helpers** (IK targets, roots of attachments: no weight, no motion, no
  entry) are dropped and counted.
- **The report groups:** `twist` and `face` as joints fed and placed,
  `kept` by the template joint each chain hangs from, `weights.foldedInto`
  by the joint the folded weight went to, `weights.helpers` a count; the name lists (`viaAncestor`, `orphaned`,
  `clips.composedFrom`, `clips.lostFrom`) stop at 16, with the counts beside them.

Cost: on a made body of 250 bones and 6,700 vertices the op takes about 2 ms
and the eight Pose Check previews about 20 ms together
(`js/tests/conform-modern.test.tsx`, which also measures the spread: a 90
degree wrist turn turns the forearm's skin from 0 at the elbow to about 45 at
the wrist, a 60 degree arm roll the upper arm's from 30 to 60, the skin's
radius kept to 0.92 or better).
The weights pass is linear in vertices; the name look-ups (each map entry
and keep pattern against the body's joints, each kept name against those
made) are a few hundred by a few hundred at most.

## The pose check

`magerie.mesh.poseCheck(id, poses)`: the template's stock poses (its
`poses`, each joint's turn in degrees about its own frame's axes, a left
joint's mirrored to its twin), posed with the engine's own skinning
(`PosedPositions`), measured against the rest:

- **Rest:** unweighted, under 0.99, over 5% on a joint of the other side
  (off the middle by 1% of the height), over 5% on a joint whose bone is
  past three times the vertex's nearest weighted bone and 8% of the height,
  and more than two steps from that bone's joint in the tree (a twist joint
  stands for its limb; a parent, grandparent, child or sibling blends as a
  shoulder or a hip does).
  A joint with no child and no twist share (a helper on a limb, a body bone
  kept because it moves) is a point; its parent's bone counts as its own.
- **Each pose:** triangles turned over against the turn of their heaviest
  joint as posed (a twist or bend joint with its share of its driver's turn), edges stretched past 1.6 times or crushed under 0.4 (an edge under 0.25%
  of the height at rest, a sliver at a seam, is not measured), vertices pulled
  out of their neighbourhood (off their neighbours' mean by three times their
  rest offset plus 1% of the height).

Both read shown parts only unless the caller passes `hidden: true`.

A pose that turns a joint this skeleton lacks is not posed: it is listed in
`skipped` with the names it missed, and the rest check and the other poses
still answer. So the template's poses on a body's own skeleton, before a
conform, give its rest figures to compare against after. A turn that is not
`[x, y, z]` degrees still refuses the read. Through MCP, `?poses&template=`
takes a shipped id or the template a skeleton carries, by its file's name
or its own name as a slug (a raw op's "Village humanoid" is
`village-humanoid`).

Each count has the first 16 vertex indices beside it. Numbers only: a check
of a private body says nothing a picture would.

`magerie.mesh.posePreview(id, pose)` (`PosePreview`): one pose to show, the
3D editor's Pose Check. A new mesh, the body's copy with each vertex where
the pose puts it, and the pose's counts with every vertex at fault and its
posed place (`marks`, for the viewport's `setMarks`). The copy is the
caller's to release; the body is untouched.

Why it exists: to put the imported reference bodies on the standard skeleton.
Rigging plan: docs/design/3d-rigging-plan.md.

Dependencies: `mesh/MeshRig.h` (the rig, `SideOf`, `TwinName`,
`PosedPositions`), `mesh/MeshData.h`, `mesh/MeshOps.h`, `json/Json.h`,
`mesh/MeshPrimitives.h` (`DetSinCos`), `mesh/MeshSides.h` (the side and
pairing rule), `mesh/MeshSymmetry.h` (`Twins`, the skin's plane). Pinned by
`js/tests/skeleton-conform.test.tsx`, `js/tests/rig-tools.test.tsx`, `js/tests/conform-modern.test.tsx` and `js/tests/rig-twist.test.tsx`.
## Clip retargeting

`ClipRetarget.h` transfers a complete clip between rigs. It uses conform's
role maps, lines up the rest directions, scales pelvis travel by the leg
ratio, then uses `anim/Solve.h` to aim arms and legs. Hand goals preserve
the source wrist. Foot goals use the source toe joint when mapped. Each
chain reports mean and maximum goal error over the clip in millimetres.
The report also includes the per-frame goal distances, drift during
detected source plants, and the left grip's offset error in the right
hand's frame. Supply `grips` to measure named source grip markers.
Supply `toolGrip` to aim the target's left wrist at an attachment on its
right wrist. Its XYZ offset is in metres in target bind axes. Its optional
XYZW quaternion is the left deformation turn relative to the right wrist's
deformation turn. The arm's goal error then measures the distance to that
attachment. The support elbow's bend follows both authored arm directions.
Source error still measures distance to the authored contact.
Supply `handPose` for a clasp or gesture authored in the source itself.
With both arm reaches enabled, the wrist pair follows the source midpoint
relative to its pelvis and chest. The wrist vector scales by the mapped
palm lengths, or arm lengths when no palms map. When both meshes include
skin on the hands, the solver adjusts both wrists along that vector to
bring the posed surfaces together at an authored clasp. It includes the
skin blended around the wrists and uses the source's upper and lower arm
directions to guide both elbows. Outside a clasp it preserves the scaled
clearance. It keeps the body-relative midpoint as close as both arms can
reach. A right reach of zero holds the right hand in its FK pose and
solves just the support wrist.

The live chart shows clearance error when both meshes have hand geometry,
or wrist spacing error otherwise. The report includes both measures and
the midpoint, span length and span direction errors. Clearance is measured
along the wrist axis where the hand surfaces share a projection. A negative
value is the distance needed to separate the surfaces along that axis.

`retarget_clip` (also `magerie call retarget_clip`) takes `nodeId` for the
target, `sourceNode` and `clip`. It inspects the mapping with no edit, or
bakes a regular target clip with `apply: true`. An optional `referenceNode`
and `referenceClip` appear beside the target in its Mesh editor. The
Retarget panel adjusts FK blend, IK reach, fidelity to the source goal,
effector orientation and elbow or knee swivel during playback. A limb's
`swivel` turns its bend around the root-to-goal axis, in degrees, without
moving that goal. Applying adds one undo step and saves
the profile with the rig. The source can also be named by its mesh handle
through the native binding `magerie.mesh.retargetClip`.

See Animation retargeting for
the method and references.

### Reference measurements

Run `node scripts/sample-retarget-clip.mjs INSTANCE NODE CLIP PRIVATE_OUT`
against a named Magerie instance. It writes a manifest, bind vertices and one
file per sample. Add `--clock REFERENCE_MANIFEST` to sample at another take's
times. The mesh resource accepts `?posed&clip=NAME&frame=INDEX` for an exact
authored sample, including the final sample of a loop.

Prepare the external take in the same format. Its JSON manifest carries
`label`, `jointNames` in matrix order, the `rest` file name, and a `frames`
list of `{ time, file }` records with times in seconds and paths relative
to the manifest. The rest file supplies flat XYZ `positions` and optional
per-vertex `influences` as alphabetically sorted pairs of joint name and
weight, rounded to four decimals. Each frame file supplies flat XYZ
`positions` and column-major four-by-four `joints` matrices. An optional
row-major `toComparison` matrix registers the input's coordinates to the
common world frame in metres. Set it from bind geometry and import settings.

Run `python3 scripts/compare-retarget.py ACTUAL REFERENCE PRIVATE_REPORT`
with NumPy, SciPy and Matplotlib available. It writes per-frame mean and
maximum errors, outliers, correspondence coverage and a chart. It returns
status 2 when a joint or vertex lacks an established match. A JSON object
passed to `--joint-map` maps reference names to candidate names when import
changes names. Store licensed meshes, animation and project boards on the
owners' machines. Share rendered review media and numerical reports.
