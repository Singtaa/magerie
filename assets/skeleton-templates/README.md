# assets/skeleton-templates/

Skeleton templates for the Skeleton node (docs/design/3d-rigging-plan.md
section 8), and in `maps/` the maps that put a body rigged elsewhere onto
one (src/core/mesh/retarget). One JSON file a template; the file name is its
id. A new body plan (a quadruped, a bird, a game's own humanoid) is a new
file here: no code knows any of them. CMake copies the folder into the app's
Resources, and `listSkeletonTemplates()` / `listSkeletonMaps()` (js/src/mesh)
list it at runtime.

```json
{
    "name": "Humanoid",
    "description": "One line for the menu's tooltip.",
    "rest": "A-pose",
    "orient": { "primary": "+Y", "secondary": "+Z", "up": [0, 0, 1] },
    "rotateOrder": "XYZ",
    "joints": [
        { "name": "root", "at": [0, 0, 0], "aim": [0, 0, 1], "up": [0, 1, 0] },
        { "name": "arm.L", "parent": "shoulder.L", "at": [0.128, 0.83, -0.004] },
        { "name": "socket.hand.L", "parent": "hand.L", "at": [0.186, 0.443, 0.016], "aim": null }
    ],
    "poses": [
        { "name": "Arms up", "turns": { "arm.L": [0, 0, 70] } }
    ]
}
```

- `at` is a fraction of the skeleton's height: feet at y 0, facing +Z, the
  character's left at +X. The op scales it to a height or fits it to a box.
- A parent is listed before its children.
- List the centre and the left side only: each `.L` joint gets its `.R` twin
  across X (the op's `mirror`, on by default).
- Joints named `socket.*` are places to carry things, never weighted.
- **Frames** (each joint's orient, the frame the editor turns, keys and
  mirrors in): the `primary` axis aims down the bone at `aim` (a joint, by
  default the first child listed, or a direction; `null` takes the parent's
  frame), the `secondary` leans toward `up`. A joint may set its own `up`,
  `orient` ([x, y, z, w], over the rules) and `rotateOrder`. A template with
  none of these keeps every frame the identity.
- **Twist joints:** `"twist": { "from": joint, "share": number }` on a leaf
  joint placed on its parent's bone. In every pose it adds `share` of the
  `from` joint's turn about its own bone (from its parent's place to its
  own), so a clip keyed on the limb turns it; an export bakes it into keys.
  In a conform it takes the half of its limb's bone nearer it, and a map
  either feeds it from a body's twist bone or leaves it on the limb sharing
  the limb's weight. `from` is mirrored with the joint.
- **A joint with no side under a side** (`socket.shield` on `forearm.L`)
  is one-sided: no twin, and a conform leaves it off the middle.
- **Groups:** `"group": "face"` marks the face set; the conform report
  counts the face and twist joints fed from the body and placed.
- **Poses** are the stock poses the weight check runs: each joint's turn in
  degrees about its own frame's X, Y and Z; a left joint's turn is mirrored to
  its twin.

`humanoid.json` is the standard humanoid: a person in an A-pose, 78 joints.
The spine (pelvis, spine, chest, neck, head); the face set, 14 joints (`jaw`,
`nose`, `lip.upper`, `lip.lower` under the jaw, and per side `eye`, `lid`,
`brow`, `lipCorner`, `cheek`); per side a collarbone (`shoulder`), arm,
forearm, hand, five fingers of three joints (`thumb1` to `pinky3`), thigh,
shin, foot, toe; per side three twist joints: `arm.twist` a quarter down the
upper arm taking back half the arm's own roll (share -0.5), `forearm.twist`
three quarters down the forearm taking half the hand's turn (0.5),
`thigh.twist` a quarter down the thigh taking back half its roll (-0.5); and
sockets. The shin has none: the knee is a hinge and the ankle turns little
about the shin, so the wrap a twist joint mends hardly shows there (a body's
calf twist bone folds into the shin, or a map keeps it). Poses: Arms up,
Reach forward, Squat, Blink, Open jaw, Twist arms and legs, Twist and look,
Fists (the thumb's base swings in as well as bending, so the thumb lies
across the index and middle fingers, 12 mm from its place on a 1.8 m body).
Its proportions are an average adult's. Down each bone +Y; forward +Z on the
spine and limbs, the back of the hand +Z on the hand and fingers (a curl is a
turn about X); the foot and toe aim forward with +Z up. Under the 75 joints
the readout warns at.

## maps/

A map names, for each template joint, the body joint it sits at, so a body
rigged elsewhere (a .glb from another app or a game) conforms to the
template: placed, oriented, its weights moved across (`conformToTemplate`).

```json
{
    "name": "A game's rig",
    "template": "humanoid",
    "prefix": "Bip_",
    "joints": {
        "pelvis": "Pelvis",
        "chest": { "between": ["Spine1", "Spine2"], "t": 0.5, "weights": "Spine2" },
        "shoulder.L": { "between": ["Spine2", "L_UpperArm"], "t": 0.3, "weights": "L_UpperArm" },
        "middle1.L": "L_Fingers",
        "index1.L": { "weights": "L_Fingers" },
        "eye.L": { "at": "L_Eye", "weights": null }
    }
}
```

- A body name is `prefix` + the name, or the name alone.
- An entry is a body joint's name; `{ at, weights? }`; `{ between: [a, b],
  t?, weights? }` (`t` of the way from a to b, a joint the body never had);
  `{ weights }` alone (placed by the template's proportions, weighted from
  that joint); or `null`. Weights come from the joint it is placed at (the
  nearer of two) unless `weights` says another, or `null` for none.
  `weights` may be a list: every one of those body joints' weight goes to
  this joint, the first leading (`"eye.L": { "at": "EXP_L1_Eye", "weights":
  ["EXP_L1_Eye", "EXP_L1_EyeSkin"] }` when the skin around the eye is
  weighted to a second bone). The conform card calls out a joint the map
  feeds that took no weight (`weights.emptyFed`).
- List the left side: a right joint with no entry takes its left twin's,
  every body name's side swapped by the one side rule
  (`src/core/mesh/MeshSides.h`: `_L` / `_R`, `.L` / `.R`, `Left` / `Right`
  run into the name, `EXP_L1_` / `EXP_R1_`, `ThighL` / `ThighR`). A template joint with no entry is placed by the
  template's proportions between its mapped neighbours.
- A name the body lacks is reported, not refused, so one map serves bodies
  with and without, say, eye joints.
- **Twist and face joints:** name a body's twist bone for `arm.twist.L`,
  `forearm.twist.L`, `thigh.twist.L` to feed it; leave one out and it sits on
  its limb sharing the limb's weight. A face joint named is fed from that
  face bone; one left out is placed with no weight.
- **`keep`** holds body joints the template has no place for as extra joints
  with their weights and motion: a name, a pattern with `*`, or
  `{ "under": joint }` for every joint below it, below a fed face bone too
  (a chain under a fed jaw bone hangs from `jaw`). Per face bone the map
  chooses: name it for a face joint (fed) or leave it to `keep` (a chain).
  Nothing is discarded: a bone neither fed nor kept folds its weight into
  its nearest named ancestor's joint. A kept joint with no weight and no track of its
  own below it is dropped, unless `keep` names it outright (no `*`): a
  socket a parent's clip moves stays, with its chain up to that parent
  (`"keep": ["CastHandL", "socket_cast"]`).

A template of a person's own (a game's body standard) is not shipped here:
this folder goes to everyone, so it holds the neutral templates only. Such a
file lives anywhere (beside a board, beside the game's art); the editors'
Choose Template File... reads it, and a skeleton made from it carries a copy
in its rig settings, so the board keeps working where the file is not.

`maps/mixamo.json` is the map for Mixamo's joint names. A game's own map can
stay a private file beside its art: a script reads it and passes its
`joints` to the `conformSkeleton` op. Nothing here needs it.

## Conform, by an agent

Conforming a body is agent work: the map is made and corrected as data, and the person gets the finished body. The MCP tool `conform_skeleton` (`js/src/mcp/conformTool.ts`, over `js/src/mesh/conformAgent.ts`) does it in one call each step:

1. **Body in.** `mesh` with `{op:"import", filePath:"/abs/body.glb"}` on a Mesh node.
2. **Map made.** `conform_skeleton {nodeId, dryRun:true, writeMap:"/abs/body-map.json"}`. With no map, one is proposed from the joint names, chains and places (`src/core/mesh/retarget/ProposeMap.h`) and written as a map file. The answer's `proposal.matched` says how each entry was found (`name`, `chain`, `position`, `mirror`) and how far its joint is from the template's place (a share of the height); `unplaced` lists template joints left to proportion; `unused` lists body joints the map leaves out, with whether they carry weight and where it would fold; `alternatives` lists other joints that named the same role.
3. **Map fixed.** Edit the file: a wrong or far entry, a `between` for a centre joint fed from one of a pair, a `keep` for a chain worth keeping (tail, cloth, face).
4. **Checked.** `conform_skeleton {nodeId, dryRun:true, mapFile:"/abs/body-map.json"}`. Read `faults` (each a `kind` and its `joints`) and `checks`: `clipDrift` and `skinDrift` in mm with `ok` (the clips survive), `mirror`, `emptyFed`, and `poseCheck` with each stock pose's faults before and after and the vertices the conform added. Repeat 3 and 4 until `faults` is empty or each one is understood.
5. **Conform.** The same call without `dryRun`: one undo step.
6. **Hand over.** Tell the person what was kept and folded, and any fault left. They keep the hands-on tools: Show Joints, bending or moving a joint, weight touch-up, Skin Bind.

A real run, the made Mixamo body in `js/tests/conform-agent.test.tsx`: the proposal maps the same joints as `maps/mixamo.json`, and the dry run answers 23 joints mapped, 55 placed by proportion, 560 vertices' weights moved, clip and skin drift 0 mm, mirrored 560 of 560, and no faults.
