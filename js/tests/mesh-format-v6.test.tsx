// Two builds wrote .mmesh version 6 differently (found at 33960211e): the
// rig's (2a8430ca9) put a twist pair on every joint and nothing more; the
// material slots' (87d2dd526 to 33960211e) added the armature, each part's
// slot and extras and the slots layer under the same number. The fix: the
// rig's v6 stays, the slots' fields move to v7, and the reader opens both old
// layouts, told apart by the skeleton's length (MeshFormat.cpp, IsRigV6).
// Both fixtures are real files from those writers
// (js/tests/fixtures/README.md).

import { describe, test, expect, afterEach, repoPath } from "./framework"
import type { MeshInfo } from "../src/magerie"

const made: string[] = []

function fixture(name: string): { bytes: ArrayBuffer; info: MeshInfo } {
    const bytes = magerie.fs.readFileBuffer(repoPath(`js/tests/fixtures/mmesh/${name}.mmesh`))
    const json = magerie.fs.readFile(repoPath(`js/tests/fixtures/mmesh/${name}.json`))
    if (!bytes.ok || !json.ok) throw new Error(`cannot read the ${name} fixture`)
    return { bytes: bytes.value, info: (JSON.parse(json.value) as { info: MeshInfo }).info }
}

function loaded(bytes: ArrayBuffer): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    if (!magerie.mesh!.load(id, bytes)) throw new Error(`does not load: ${magerie.mesh!.lastError()}`)
    return id
}

const version = (bytes: ArrayBuffer) => new DataView(bytes).getUint16(6, true)

/** The info with the revision counters dropped: they count edits, not content. */
function content(info: MeshInfo): Record<string, unknown> {
    const { revision: _r, contentRevision: _c, ...rest } = info as MeshInfo & { revision?: number; contentRevision?: number }
    return rest
}

/** What the fixture's info says, read from `got`: the fields the writing
 *  build's info had (a later info adds fields, and lists part 0), parts
 *  and slots matched by number (a later slot adds its swatch). */
function asFixture(got: MeshInfo, fixture: MeshInfo): Record<string, unknown> {
    const want = content(fixture)
    const have = content(got)
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(want)) out[key] = have[key]
    if (fixture.parts) {
        out.parts = fixture.parts.map(p => {
            const mine = (got.parts ?? []).find(q => q.part === p.part) as unknown as Record<string, unknown> | undefined
            const picked: Record<string, unknown> = {}
            for (const key of Object.keys(p)) picked[key] = mine?.[key]
            return picked
        })
    }
    if (fixture.slots) {
        out.slots = fixture.slots.map(s => {
            const mine = (got.slots ?? []).find(q => q.slot === s.slot) as unknown as Record<string, unknown> | undefined
            const picked: Record<string, unknown> = {}
            for (const key of Object.keys(s)) picked[key] = mine?.[key]
            return picked
        })
    }
    return out
}

function same(a: ArrayBuffer, b: ArrayBuffer): boolean {
    const x = new Uint8Array(a), y = new Uint8Array(b)
    return x.length === y.length && x.every((v, i) => v === y[i])
}

describe(".mmesh version 6, both layouts", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
    })

    test("the rig's v6 (2a8430ca9): opens whole, twist pairs, weights, the clip and the parts table", () => {
        const { bytes, info } = fixture("rig-v6")
        expect(version(bytes)).toBe(6)
        const id = loaded(bytes)
        const got = magerie.mesh!.info(id)!
        expect(got.hash).toBe("0b599a9dcabc8646")
        expect(asFixture(got, info)).toEqual(content(info))
        expect(got.skeleton!.filter(j => j.twist).map(j => `${j.name} ${j.twist!.from} ${j.twist!.share}`))
            .toEqual(["upper.twist upper -0.5", "lower.twist hand 0.5"])
        expect((got.parts ?? []).map(p => `${p.name} ${p.visible}`)).toContain("cuff false")
    })

    test("the rig's v6 saves as v6 again (a twist-only rig), byte for byte what it reads back", () => {
        const id = loaded(fixture("rig-v6").bytes)
        const out = magerie.mesh!.toBytes(id)!
        expect(version(out)).toBe(6)
        const again = loaded(out)
        expect(content(magerie.mesh!.info(again)!)).toEqual(content(magerie.mesh!.info(id)!))
        expect(same(magerie.mesh!.toBytes(again)!, out)).toBe(true)
    })

    test("the material slots' v6 (87d2dd526): opens whole, slots, each part's slot and extras, the armature", () => {
        const { bytes, info } = fixture("slots-v6")
        expect(version(bytes)).toBe(6)
        const id = loaded(bytes)
        const got = magerie.mesh!.info(id)!
        expect(asFixture(got, info)).toEqual(content(info))
        expect((got.slots ?? []).map(s => s.name)).toEqual(["skin", "hair", "cape", "eyes"])
        expect(got.armature!.name).toBe("Armature")
        expect((got.parts ?? []).some(p => p.slot === 1)).toBe(true)
    })

    test("the material slots' v6 saves as v7, and the v7 reads back the same", () => {
        const id = loaded(fixture("slots-v6").bytes)
        const out = magerie.mesh!.toBytes(id)!
        expect(version(out)).toBe(7)
        const again = loaded(out)
        expect(content(magerie.mesh!.info(again)!)).toEqual(content(magerie.mesh!.info(id)!))
        expect(same(magerie.mesh!.toBytes(again)!, out)).toBe(true)
    })
})
