// A drop's undo label and toast name what it imports: a video or a sound
// read as "Import image". The table names every kind;
// file-drop-names.test.tsx checks the label through real drops.

import { describe, test, expect } from "./framework"
import { importToastLabel, importUndoLabel } from "../src/node-graph/hooks"

describe("import labels", () => {
    test("every drop kind has its own noun, in the undo label and the toast", () => {
        const nouns = {
            mage: "document", svg: "vector", lottie: "animation", shader: "shader", table: "table",
            image: "image", video: "video", audio: "audio",
        } as const
        for (const [kind, noun] of Object.entries(nouns) as [keyof typeof nouns, string][]) {
            expect(importUndoLabel([kind])).toBe(`Import ${noun}`)
            expect(importToastLabel([kind])).toBe(`Importing ${noun}`)
        }
        expect(importUndoLabel(["video", "audio"])).toBe("Import 2 files")
    })
})
