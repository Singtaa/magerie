// Creature body parts (docs/design/3d-body-parts.md; src/core/mesh/body):
// a Torso's, an Arm's, a Leg's, a Hand's, a Foot's and a Head's dials, the Torso's measured profile, and the
// sockets a part leaves for another to grow from. Types only: the op is
// magerie.mesh's bodyPart (magerie-mesh.d.ts).

/** A Torso's dials (docs/design/3d-body-parts.md section 4), each clamped;
 *  absent ones take the defaults. sides 0 Standard (16, more for wide arm holes), or 8 to 20 (even) on every ring, so the faces are quads; armSides and legSides
 *  6, 8, 10 or 12 (the sockets' vertex counts); spine 1 to 3 joints. */
export interface MeshTorsoSettings {
  sex?: number; weight?: number; muscle?: number; length?: number; hipHeight?: number
  shoulders?: number; chest?: number; waist?: number; hips?: number; depth?: number; belly?: number; bust?: number
  slope?: number; neck?: number; waistHeight?: number; roundness?: number
  sides?: number; loops?: number; armSides?: number; legSides?: number; spine?: number
  /** The base mesh: 0 by Sex (the grid below 0.5, the reference woman from 0.5), 1 the reference man, 2 the reference woman. */
  base?: number
  /** 0 young .. 0.5 the adult every other dial is for (the default) .. 1 old: the young body shorter and narrower, its waist higher, less bust; the old one's bust, belly and seat lower, its shoulders forward and sloping, its waist thicker. */
  age?: number
}

/** A torso cross-section at the profile's reference length: half-width, depth in front of the spine, depth behind it, metres. */
export type MeshTorsoSection = [number, number, number]

/** A station's male and female sections. Sex mixes them. */
export type MeshTorsoStation = { male?: MeshTorsoSection; female?: MeshTorsoSection }

/** A number with a male and a female value (a plain number sets both). Sex mixes them. */
export type MeshTorsoPair = number | { male?: number; female?: number }

/** A station's ring shape: its corners as [u, w] shares (section 4 of docs/design/3d-body-parts.md). */
export type MeshTorsoShape = Array<[number, number]>

/** The measured body a Torso's dials start from (src/core/mesh/body/
 *  Torso.h TorsoProfile), as data: give any part of it to the op and the
 *  rest keeps its default; the answer's body.profile is the whole profile.
 *  Heights are fractions of the torso's length from the crotch; lengths are
 *  metres at `reference` and scale with Length. */
export interface MeshTorsoProfile {
  reference?: number
  bottom?: MeshTorsoStation; hip?: MeshTorsoStation; belt?: MeshTorsoStation; waist?: MeshTorsoStation; chest?: MeshTorsoStation
  armpit?: MeshTorsoStation; shoulder?: MeshTorsoStation; neck?: MeshTorsoStation
  bottomAt?: MeshTorsoPair; hipAt?: MeshTorsoPair; beltAt?: MeshTorsoPair; waistAt?: MeshTorsoPair; chestAt?: MeshTorsoPair; armHole?: MeshTorsoPair; armFront?: number; armBack?: MeshTorsoPair; armPeak?: MeshTorsoPair; armTopIn?: MeshTorsoPair; armBottomIn?: MeshTorsoPair; neckline?: MeshTorsoPair; shoulderDrop?: MeshTorsoPair; trapezius?: number
  pelvisAt?: MeshTorsoPair; spineAt?: MeshTorsoPair; crotch?: MeshTorsoPair; neckTilt?: MeshTorsoPair
  bottomDip?: MeshTorsoPair; hipDip?: MeshTorsoPair; crotchDrop?: MeshTorsoPair; crotchDip?: MeshTorsoPair; hipMid?: MeshTorsoPair; hipSide?: MeshTorsoPair; bottomMid?: MeshTorsoPair; lumbar?: MeshTorsoPair; lowBelly?: MeshTorsoPair; heightShare?: MeshTorsoPair; lengthOf?: MeshTorsoPair; hipHeightOf?: MeshTorsoPair; collarIn?: number; collarDrop?: number; collarFront?: number; bust?: number; bustAt?: number
  /** Each station's ring shape: four corners [u, w] front to back, then [0, w] the back middle (Torso.h TorsoShape). */ shapes?: { [station: string]: { male?: MeshTorsoShape; female?: MeshTorsoShape } }
/** The UV island's box, u0 v0 u1 v1: the torso, neck to crotch, one island. */ uvRect?: [number, number, number, number]
}

/** The body's facts a part read off the mesh it grew on (src/core/mesh/body/BodyKit.h): the Torso's Sex, Weight and Muscle and the body's height in metres, and base, the base mesh the Torso stands on (0 the grid, 1 the reference man, 2 the reference woman). carried false: the mesh had none (not a Torso's), read as the classic man. */
export interface MeshBodyFacts { carried: boolean; sex: number; weight: number; muscle: number; height: number; base: number }

/** A standalone Arm's dials (src/core/mesh/body/Arm.h), each clamped: its Body section (base 1 the reference man, 2 the reference woman; weight, muscle, age 0 to 1), length, elbow, thickness, bulge, wrist; angle and bend in degrees on top of its base's rest pose. */
export interface MeshArmSettings { base?: number; weight?: number; muscle?: number; age?: number; length?: number; elbow?: number; thickness?: number; bulge?: number; wrist?: number; angle?: number; bend?: number }

/** A Leg's dials (src/core/mesh/body/Leg.h), each clamped: its Body section (base 1 man / 2 woman; weight, muscle, age 0 to 1); length, knee, thickness, bulge, ankle; angle and bend in degrees on top of the body's rest pose; sides 4 / 6 / 8, first 0 (the socket's less one) or a count, ankleSides 4 / 6 (the procedural host's only: the base tables fix the counts). Builds the left leg alone. */
export interface MeshLegSettings { base?: number; weight?: number; muscle?: number; age?: number; length?: number; knee?: number; thickness?: number; bulge?: number; ankle?: number; angle?: number; bend?: number; sides?: number; first?: number; ankleSides?: number }

/** A standalone Hand's dials (src/core/mesh/body/Hand.h), each clamped: its Body section (as the Arm's), wrist, length, width, thickness (0.5 to 1.5), palm (the knuckle line, 0.35 to 0.65 of the length); curl (built to 40), spread and thumb in degrees. */
export interface MeshHandSettings { base?: number; weight?: number; muscle?: number; age?: number; wrist?: number; length?: number; width?: number; thickness?: number; palm?: number; curl?: number; spread?: number; thumb?: number }

/** A Foot's dials (src/core/mesh/body/Foot.h), each clamped: its Body section (base 1 man / 2 woman; weight, muscle, age 0 to 1); ankle (the rim's size, 0.5 to 1.5), length, width, height (0.5 to 1.5 of the body's own), ball (the toe joint, 0.5 to 0.8 of the length from the heel), toeOut in degrees (-15 to 15). Builds the left foot alone. */
export interface MeshFootSettings { base?: number; weight?: number; muscle?: number; age?: number; ankle?: number; length?: number; width?: number; height?: number; ball?: number; toeOut?: number }

/** A Head's dials (src/core/mesh/body/Head.h), each clamped: its Body section (base 1 the reference man or 2 the reference woman; weight, muscle and age 0 to 1), size and width (0.8 to 1.25 of the body's own), jaw (0.5 to 1.5), brow (0 to 2), neck (0.5 to 1.5 of its length). */
export interface MeshHeadSettings { base?: number; weight?: number; muscle?: number; age?: number; size?: number; width?: number; jaw?: number; brow?: number; neck?: number }

/** A Weapon's dials (src/core/mesh/parts/Weapon.h), each clamped: kind (0 greatsword, 1 ladle, 2 wand, 3 spellbook, 4 shield, 5 sword, 6 dagger, 7 staff, 8 bow), length and width of its working part (0.5 to 1.5). */
export interface MeshWeaponSettings { kind?: number; length?: number; width?: number; grip?: number }

/** Where a Hand's fist holds a handle: `at` from hand.L's rest place (m), `turn` the held frame (x y z w: +Y across the knuckles to the index, +Z the way the knuckles punch, +X the back of the hand). A Weapon joins there on hand.L. The Hand's `strap` is the same place turned for a thing strapped on the forearm (a shield): its +Z out of the back of the hand, +Y up the forearm. Its `clasp` is the same place turned for a closed book held by its spine: the spine through the fist (its +Y toward the pinky), the pages out past the knuckles (+X the way they punch), the front cover out of the back of the hand (+Z). */
export interface MeshHandGrip { at: [number, number, number]; turn: [number, number, number, number] }

/** A loop of a Head's vertices a later part grows into (eye.L, eye.R, mouth), in order round it; its vertices carry the named number loop.<name>, their place from 1. */
export interface MeshHeadLoop { name: string; verts: number[] }

/** A hole a body part leaves for another to grow from: its rim's vertex ids
 *  in loop order (a left socket counter-clockwise seen from outside, its
 *  right twin entry for entry its mirror), the joint a part grown there
 *  hangs from, the rim's middle and the way out of it. */
export interface MeshBodySocket {
  name: string; joint: string; twin: string | null; count: number
  verts: number[]; centre: [number, number, number]; normal: [number, number, number]
}
