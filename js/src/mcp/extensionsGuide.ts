// magerie://docs/extensions: the guide an AI reads before writing an
// extension (docs/develop-your-own-tool.md Part 8). Its worked examples are
// Stories A and B, and E's key and slot; js/tests/extension-guide.test.tsx
// loads and runs every example in it, so the guide cannot drift from what
// runs. Plain text, read once.

import type { ResourceContent, ResourceHandler } from "./types"

const URI = "magerie://docs/extensions"

/** The folder the examples write in; the person's own replaces it. */
const EXAMPLE_FOLDER = "/Users/me/Game/Art"

const STORY_A = `// Story A: the Rock tile made seamless, four colour versions, exported as
// rock_01.png to rock_04.png. Run it again after a repaint: it finds the
// nodes it made last time by name and exports the same set. More HUES make
// more versions; fewer leave the extra ones on the board.
const ART = "${EXAMPLE_FOLDER}"
const HUES = [0, 30, 160, -90]

export default function setup({ board, exportImage, commands }) {
    commands.add({
        id: "rockSet",
        label: "Export rock set",
        key: "F6",
        run() {
            const find = (name) => board.nodes({ name })[0]
            const rock = board.node("Rock")
            let seamless = find("Rock seamless")
            if (!seamless) {
                // Mirrored tiles meet edge to edge, so the set tiles without a seam.
                seamless = board.add("tile", { name: "Rock seamless", repeatX: 2, repeatY: 2, mirror: true })
                board.connect(rock, seamless)
            }
            const files = []
            HUES.forEach((hue, i) => {
                const name = "rock_0" + (i + 1)
                let version = find(name)
                if (!version) {
                    version = board.add("hslAdjust", { name })
                    board.connect(seamless, version)
                }
                version.set({ hue })
                files.push(exportImage(version, ART + "/" + name + ".png").filePath)
            })
            return { files }
        },
    })
}
`

const STORY_B = `// Story B: the selected Flipbook's frames packed 4 across into
// hero_run.png, with hero_run.json holding each frame's rect.
const OUT = "${EXAMPLE_FOLDER}"

export default function setup({ board, exportImage, writeFile, commands }) {
    commands.add({
        id: "packSheet",
        label: "Pack sprite sheet",
        key: "F5",
        args: {
            columns: { type: "number", default: 4, min: 1, max: 16 },
            cell: { type: "number", default: 192, min: 32, max: 512 },
            name: { type: "text", default: "hero_run" },
        },
        run({ args, selection }) {
            const book = selection.find(n => n.type === "flipbook") ?? board.nodes({ type: "flipbook" })[0]
            if (!book) throw new Error("Select a Flipbook first.")
            const count = (book.get().frames ?? []).length
            // Named apart from the files, so a find by name meets only this sheet.
            const sheetName = args.name + " sheet"
            let sheet = board.nodes({ name: sheetName })[0]
            if (!sheet) {
                sheet = board.add("frameGrid", { name: sheetName })
                board.connect([book, "out-frames"], sheet)
            }
            sheet.set({ columns: args.columns, cellSize: args.cell })
            // A cell is \`cell\` wide; its height follows the frames' aspect,
            // so each rect comes from the size the export wrote.
            const { width, height } = exportImage(sheet, OUT + "/" + args.name + ".png")
            const rows = Math.ceil(count / args.columns)
            const w = width / args.columns, h = height / rows
            const frames = []
            for (let i = 0; i < count; i++) {
                frames.push({ x: (i % args.columns) * w, y: Math.floor(i / args.columns) * h, w, h })
            }
            writeFile(OUT + "/" + args.name + ".json", JSON.stringify({ image: args.name + ".png", width, height, frames }, null, 2))
            return { frames: count }
        },
    })
}
`

function guide(): string {
    return `# Extensions: the person's own commands

An extension is a folder of commands the person runs from a key, an Action
Bar slot, or \`magerie extension run\`. You write it once; they run it as
often as they like. Each run is one undo step, all or nothing.

## The loop

1. \`magerie extension new sprite-sheet\`: a starter folder in the extensions
   folder (the answer prints its path), with one working command. It loads at once.
2. Edit its \`extension.js\`. Each save reloads it. A reload that fails keeps
   the last good version running, and the person sees a card with the line.
3. \`magerie extension check sprite-sheet\`: does it load, and what is wrong,
   with the file and line, and whether the save you made is the version
   running. Exit 22 when it does not load. A syntax error's
   line is where the parser stopped: an unclosed bracket or string is named
   at the first line that cannot continue it, so look above it too.
4. \`magerie extension run sprite-sheet.packSheet columns=4 name=hero_run\`:
   runs it as the key does. The answer says what \`run\` returned, the undo
   step, the files it wrote and the time; a failure names the line.
5. \`magerie extension list\`: every extension, its commands, keys and args;
   its last line is the extensions folder's full path (~/.magerie/extensions;
   a development build: ~/.magerie-dev/extensions).

A command with no args runs with plain \`magerie extension run rock-set.rockSet\`.
Node types and their params: \`magerie read magerie://nodes/catalog\`.

## The folder

\`\`\`
sprite-sheet/            the extension's id: lowercase letters, digits, single hyphens
  extension.json         { "name": "Sprite Sheet", "version": "1.0.0", "api": 1 }
  extension.js           an ES module: export default function setup({ ... }) { ... }
  ...                    files it reads with readFile, or imports by a relative path
\`\`\`

## setup and commands.add

\`setup\` gets the build-script names (\`magerie run --types\` prints their
types): \`board\`, \`picture\`, \`pixels\`, \`exportImage\`, \`save\`, \`readFile\`,
\`writeFile\`, \`listFolder\`, \`console\`, and \`commands\`. Nothing else: no fs, no
network.

\`\`\`js
commands.add({
    id: "packSheet",               // the command is <folder>.<id>: sprite-sheet.packSheet
    label: "Pack sprite sheet",    // its name in Settings > Keyboard Shortcuts, and its undo step
    key: "F5",                     // optional: binds only when no other command holds it
    args: {                        // optional: each one's kind and default
        columns: { type: "number", default: 4, min: 1, max: 16 },
        name: { type: "text", default: "hero_run" },
        trim: { type: "switch", default: true },
    },
    run({ args, selection }) {     // args: each declared one; selection: the selected nodes
        // the work, with the same calls a build script makes
    },
})
\`\`\`

- \`setup\` only adds commands. The board is reached from a command's \`run\`.
- \`selection\` holds the selected nodes as \`board.node\` returns them
  (\`id\`, \`type\`, \`name\`, \`get()\`, \`set()\`).
- A command finds what it made last time by name (\`board.nodes({ name })\`),
  so running it again updates the same nodes instead of adding a second set.
- Inside a Subgraph, an input and an output proxy may share a name, as a
  node's ports do: each proxy carries \`direction\` \`"in"\` or \`"out"\`,
  and \`board.node(name, { direction: "in" })\` picks one.
- A key and an Action Bar slot run a command with its args' defaults (a slot:
  with the args of the run it was bound from). To change one for the key,
  change its \`default\` in extension.js; the save reloads it. The person
  can also type it: \`magerie extension run sprite-sheet.packSheet columns=8\`.

## How a run behaves

- A fresh runtime for each run, freed after it: nothing is kept between runs.
  Keep state on the board or in files.
- One undo step named after its label, or none when it changed nothing. A
  throw, a refused call or a limit puts the board back and writes no file.
- Limits: 10 s and 20000 calls into the app a run, 64 MB of memory. A
  command that loops forever is stopped at 10 s and the board goes back.
- Never while the person is drawing or dragging: a key waits for them to
  let go; your \`extension run\` is refused with the reason (run it again).

## Files it opens and writes

\`readFile\`, a mesh import and an Image node's file open files in its own
folder (\`readFile("data/rings.json")\`), or by full path in a folder the
person allowed. Opening outside both asks them, as a write does: one yes
covers opening and saving in that folder.

\`writeFile\` (.json, .txt, .csv, .md, .xml, .cube, .gpl, .hex, .pal), \`exportImage\`, \`picture\`
with a file, a mesh export and \`save\` write only in a folder the person
allowed for this extension, and its folders. The first write anywhere else
stops the run, writes nothing, and asks the person in a dialog with the
folder's full path: Allow and Run Again runs the command again. From
\`magerie extension run\` the answer waits for theirs (up to 40 s): they
did not allow it, or they did and here is the run again, or they have not
answered yet (their Allow later still runs it). They see and remove
their folders in Settings > Integrations. Give each write a full path.
A file already there is replaced: the old one goes to the Trash first,
where Put Back brings it back, and the person is told.
On Windows, double each backslash in a folder written into the code
(\`"C:\\\\Users\\\\me\\\\Game\\\\Art"\`): in a JavaScript string one backslash starts
an escape, so \`"C:\\Users"\` reads as \`"C:Users"\`.

The person allows a folder once for each extension, not for each command:
commands that should share a folder belong in one extension.

\`exportImage\` makes no folder: the folder must already exist, or the run
fails and says so. \`writeFile\` makes the folders it needs.
\`exportImage\` answers \`{ filePath, format, width, height }\`: the size it wrote.

Some places are never written and never asked for: anything in a hidden
folder or file (a name starting with ".", such as ~/.config, and so the
extension's own folder too), a system folder, and ~/Library (Windows:
AppData), where apps keep their settings. A write there fails the run with
the reason. Ask the person for a plain folder, such as one in their
Documents or their game project.

## Keys and Action Bar slots (Story E: "F5 should run my sprite sheet steps")

- \`key: "F5"\` binds F5 when no other command holds it. When one does, the
  command stays without a key, and \`magerie extension list\` and \`check\`
  name who holds it. The person rebinds it in Settings > Keyboard
  Shortcuts, under Extensions; that holds across reloads.
- An Action Bar slot: the person runs the command once, then presses
  Cmd+Alt+digit; the slot runs it again with the same args.

## Story A: "Turn my painted tile into a seamless set, with my export names"

Folder \`rock-set\`, run with F6 or \`magerie extension run rock-set.rockSet\`.
Put the person's own folder in \`ART\`.

"Seamless" here is a Tile of 2 by 2, mirrored: each edge meets its mirror
image, so every export repeats without a seam, and shows the painting four
times, mirrored. Say so, or ask the person if they meant another kind.
Making \`HUES\` shorter later leaves the versions it made before on the board
and their files in the folder: a command cannot remove nodes, so tell the
person which ones they may delete.

\`\`\`js
${STORY_A}\`\`\`

## Story B: "A one-click step for my sprite sheet"

Folder \`sprite-sheet\`, run with F5 or
\`magerie extension run sprite-sheet.packSheet columns=4 name=hero_run\`.
Frame Grid has no trim or padding, so this command does neither: say so.

\`\`\`js
${STORY_B}\`\`\`

## Not possible yet

- A panel, a button on the side, or a tab of the extension's own.
- An event (\`on(...)\`): a command runs only when called.
- Writing settings, other extensions, or the Library.
`
}

export const extensionsGuideResource: ResourceHandler = {
    resources: [{
        uri: URI,
        name: "Extensions Guide",
        description:
            "How to write an extension: the person's own commands, run from a key, an Action Bar slot, or " +
            "magerie extension run. The folder, setup and commands.add, args, limits, the folder grant for files, keys " +
            "and slots, and worked examples. READ THIS before writing an extension.",
        mimeType: "text/markdown",
    }],
    matches: (uri: string) => uri === URI,
    read(uri: string): ResourceContent[] {
        return [{ uri, mimeType: "text/markdown", text: guide() }]
    },
}
