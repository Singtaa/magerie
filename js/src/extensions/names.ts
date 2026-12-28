// Every public name an extension sees, in one place, so a rename is one line
// here (settled for phase 1: docs/develop-your-own-tool.md Parts 7 and 8).

/** The files of an extension's folder. */
export const MANIFEST_FILE = "extension.json"
export const SOURCE_FILE = "extension.js"

/** The API number a phase 1 manifest says. */
export const API_VERSION = 1

/** What `setup` receives, beyond the build-script names it shares. */
export const COMMANDS = "commands"
/** `commands.add`. */
export const ADD = "add"

/** What `run` receives: `run({ args, selection })`. */
export const RUN_ARGS = "args"
export const RUN_SELECTION = "selection"

/** The build-script names `setup` receives too (mcp/scriptPrelude.ts).
 *  `args` is not one of them: a command's args come to its `run`. */
export const SETUP_SCRIPT_NAMES = ["board", "picture", "exportImage", "save", "readFile", "writeFile", "listFolder", "pixels", "console"] as const

/** The argument kinds, and the fields each takes beside `type`. */
export const ARG_KINDS = {
    number: ["default", "min", "max", "label"],
    text: ["default", "label"],
    switch: ["default", "label"],
} as const
