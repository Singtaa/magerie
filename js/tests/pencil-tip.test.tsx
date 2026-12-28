// The Pencil's tip turns with the stroke, and its Point taper starts at its
// length against the line from before the line drew at 20% of the tool
// (#962; picked from blind trials against Procreate's 6B). Both in
// the Simple-mode recipe at its macro defaults and in the shipped MAL Pencil.

import { describe, test, expect } from "./framework"
import { BRUSH_CATEGORIES, categoryParams } from "../src/brush-simple"
import { getMalSingleton } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"

/** At the Point macro's default, 0.07 of the tool scaled to the 20% band. */
const START = 0.014

const pencilRecipe = () => categoryParams(BRUSH_CATEGORIES.find(c => c.id === "pencil")!)

describe("Pencil tip (#962)", () => {
    test("the recipe turns the tip with the stroke, with no random turn", () => {
        const p = pencilRecipe()
        expect(p.rotationMode).toBe("fixed")
        expect(p.rotationFollowStroke).toBe(true)
        expect(p.rotationScatter).toBe(0)
    })

    test("the recipe's start taper is a fifth of its tool-relative length", () => {
        const p = pencilRecipe()
        expect(p.taperStartLength as number).toBeWithin(START, 1e-9)
        // Still a taper, and the end is as it was.
        expect(p.taperSize as number).toBeGreaterThan(0)
        expect(p.taperEndLength as number).toBeWithin(0.088, 1e-9)
    })

    test("the shipped MAL Pencil matches the recipe on all four", () => {
        const mal = getMalSingleton()
        expect(mal ? "the bundled library" : "no library").toBe("the bundled library")
        const pencil = getMalBrushPresets(mal!).find(p => p.id === "mal:mal-pencil-brush")
        expect(pencil ? "Pencil" : "no Pencil").toBe("Pencil")
        const d = pencil!.definition as unknown as Record<string, unknown>
        const p = pencilRecipe()
        for (const key of ["rotationMode", "rotationFollowStroke", "rotationScatter", "taperStartLength"]) {
            expect(`${key}: ${JSON.stringify(d[key])}`).toBe(`${key}: ${JSON.stringify(p[key])}`)
        }
    })

    test("the library ships Pencil alone, no trial copies", () => {
        const names = getMalBrushPresets(getMalSingleton()!).map(p => p.name).filter(n => n.startsWith("Pencil"))
        expect(names).toEqual(["Pencil"])
    })
})
