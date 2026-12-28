// What the Weapon's tests share (weapon.test.tsx, body-parts/body-weapon.test.tsx):
// a part built by the bodyPart op, each mesh freed by `releaseBuilt`.

import type { MeshOpOutcome, MeshWeaponSettings } from "../src/magerie"

export type V = [number, number, number]
type WeaponFacts = { part: "weapon"; settings: Required<MeshWeaponSettings>; kind: string; tris: number; box: { lo: V; hi: V }; picture: [number, number] }

const made: string[] = []

export function build(part: "weapon" | "hand" | "arm" | "torso", settings?: object): { id: string; outcome: MeshOpOutcome } {
    const id = magerie.mesh!.create()!
    made.push(id)
    const outcome = magerie.mesh!.apply(id, { op: "bodyPart", part, ...(settings ? { settings } : {}) } as Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1])
    if (outcome === null) throw new Error(magerie.mesh!.lastError())
    return { id, outcome }
}

export function weapon(settings?: MeshWeaponSettings) {
    const b = build("weapon", settings)
    return { id: b.id, facts: b.outcome.body as unknown as WeaponFacts }
}

export function releaseBuilt(): void {
    for (const id of made.splice(0)) magerie.mesh!.release(id)
}

export const info = (id: string) => magerie.mesh!.info(id)!
export const els = (id: string) => magerie.mesh!.elements(id)!
export const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
