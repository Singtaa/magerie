// The starter folder `magerie extension new <id>` makes: a manifest, an
// extension.js with one working command, and a README saying where to go
// next. Plain text only; agent.ts writes it.

import { API_VERSION, MANIFEST_FILE, SOURCE_FILE } from "./names"

/** "sprite-sheet" -> "Sprite Sheet": the name the person sees, until they
 *  change it in extension.json. */
function nameOf(id: string): string {
    return id.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")
}

/** The starter's one command, `<id>.addNoise`. */
export const STARTER_COMMAND = "addNoise"

export function starterFiles(id: string): Array<{ file: string; text: string }> {
    const name = nameOf(id)
    return [
        { file: MANIFEST_FILE, text: JSON.stringify({ name, version: "0.1.0", api: API_VERSION }, null, 4) + "\n" },
        {
            file: SOURCE_FILE,
            text: `// ${name}: the person's own commands. Each run is one undo step, all or nothing.
// The guide: magerie read magerie://docs/extensions
// Run it: magerie extension run ${id}.${STARTER_COMMAND} scale=12
// Saved changes reload by themselves; magerie extension check ${id} says what is wrong.

export default function setup({ board, commands }) {
    commands.add({
        id: "${STARTER_COMMAND}",
        label: "Add noise",
        // A default key binds only when no other command holds it: key: "F5"
        args: { scale: { type: "number", default: 8, min: 1, max: 64 } },
        run({ args, selection }) {
            const noise = board.add("noise", { name: "Noise", scale: args.scale })
            return { added: noise.id, selected: selection.length }
        },
    })
}
`,
        },
        {
            file: "README.md",
            text: `# ${name}

An extension: commands of the person's own, run from a key, an Action Bar
slot, or \`magerie extension run\`.

- \`${MANIFEST_FILE}\`: the name the person sees, the version, the API (${API_VERSION}).
- \`${SOURCE_FILE}\`: \`setup\` adds the commands; each command's \`run\` does
  the work on the board, with the same names a build script has
  (\`magerie run --types\`).
- Files it saves (\`writeFile\`, \`exportImage\`, \`save\`) go only in a folder
  the person allowed: the first write elsewhere asks them.

\`magerie extension check ${id}\` checks it; \`magerie read magerie://docs/extensions\`
is the guide.
`,
        },
    ]
}
