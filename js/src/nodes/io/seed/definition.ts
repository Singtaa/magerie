// Seed: a word in, a seed number out. Wired to every Seed input, one word
// picks the whole graph's randomness: change a letter, a new picture.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SeedNodeParams } from "../../../node-types"

/** Seeds run 0 to 99,999: whole numbers every seeded node reads exactly. */
export const SEED_RANGE = 100000

/** A word's seed: FNV-1a over its UTF-16 units, the spaces around it
 *  dropped. The same word gives the same seed on every machine; "" is 0. */
export function seedFromText(text: string): number {
    const word = text.trim()
    if (word === "") return 0
    let h = 0x811C9DC5
    for (let i = 0; i < word.length; i++) {
        h ^= word.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0) % SEED_RANGE
}

export const seedNode: NodeDefinition<"seed"> = {
    type: "seed",
    displayName: "Seed",
    searchAliases: ["random", "word", "hash"],
    description: "A word turned into a seed: wire it to Seed inputs, one word picks every pattern",
    category: "INPUT",

    ports: {
        inputs: [{ id: "in-text", name: "Word", type: "text", alignWithParams: ["text"] }],
        outputs: [{ id: "out-value", name: "Seed", type: "number" }],
    },

    parameters: {
        text: {
            type: "text",
            label: "Word",
            description: "Any word or phrase. The same word always gives the same seed; change one letter for a new one. Spaces around it don't count.",
            default: "magerie",
            placeholder: "Type a word",
        },
    },

    getDefaultParams(): SeedNodeParams {
        return { text: "magerie" }
    },

    async execute(params: SeedNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-text")
        const text = input?.type === "text" ? input.value : (params.text ?? "")
        return [{ portId: "out-value", output: { type: "number", value: seedFromText(text) } }]
    },
}
