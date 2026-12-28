# mesh/controls: rig controls

The shapes an animator grabs to pose a skeleton (docs/design/3d-rig-controls.md). Four kinds:

- fk: drives one joint; its value is that joint's kept pose (`mesh/anim/Pose.h`), so zero is rest.
- ik: a limb's hand or foot square over a chain of three joints (arm, forearm, hand; thigh, shin, foot), with its pole, its mode at rest (`ik`: legs start in IK, arms in FK), a foot's `toe` for the roll, and `poleDir`, the side a straight limb bends to.
- pole: the elbow's or knee's sphere, made with its ik control and naming it back.
- curl: a hand's gear over the hand and its fingers, with each finger's curl and spread in degrees (the right twin's mirrored).

The ik, pole and curl kinds keep their own values in `Rig::controlPose` (`mesh/MeshRig.h` `ControlValue`).

- `Control`: id (stable once stored), name, kind, the joints it drives by id, shape (circle, square, cube, sphere, pin, arrows4, arrow, diamond, gear; display only), frame (the joint's orient or level with the world), size (times the skeleton's size), group (body, arms, legs, hands, face, props, extras), whether it moves as well as turns, and the kind's own fields.
- `FromSpec(rig, spec)`: a template's controls (`assets/skeleton-templates/*.json` "controls": fk by `joint`, ik by `chain` and `pole`, curl by `joint` with `curl` and `spread`), a left control's right twin made with it, a joint no entry names given a small circle (a twist joint none). `ChainOf` checks an ik or pole control's three joints still hang one under the next.
- `AllFk(rig)`: a circle on every joint but a twist joint, for a skeleton with no template.
- `Stored(rig)` / `StoredText(list)`: the list kept in `Rig::controls` as `{ "controls": [..] }`, by joint id, saved and undone with the rig.
- `Resolve(rig, defaults)`: what is shown: stored, else the defaults, else `AllFk`. A stored list with only FK controls (one stored before the limb controls came) takes the defaults' ik, pole and curl controls after its own.
- `InfoJson`: the list as `magerie.mesh.controls` gives it, each with its side.
- `PlainName(name)`: a control's or joint's code name as a person reads it ("foot.L.ik" "Left Foot", "knee.R.pole" "Right Knee Pole"), for the pose and key undo labels and, through `magerie.mesh.plainControlName`, Animate's card and timeline.

Ops (`mesh/MeshJoints.cpp`): `controls { template }` and `controls { fk: "all" }` store a list; `skeletonTemplate { controls }` stores the template's in the same step. The `pose` op stores the template's controls with the first pose that needs them. The Skeleton editor's Animate view (`elements/MeshViewElementPose.cpp`) draws and picks them: a limb in IK shows its square and pole in place of its joints' circles.

Depends on: `mesh/MeshRig.h` (Rig, sides), `json/Json.h`. Tests: `js/tests/rig-pose.test.tsx`.
