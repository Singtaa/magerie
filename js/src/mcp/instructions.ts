// Orientation returned as `instructions` on MCP initialize.
// Every harness (Claude Code, Codex, ...) folds this into the model's
// context on connect, so an agent started from a Terminal node knows where
// it is and how to look around without a human briefing. Keep it short:
// it is prepended to every session, and the docs resources carry the rest.

import { FEEDBACK_LIVE } from "../feedback"
import { voiceConnectLine } from "./voiceNotesGuide"

export const BOARD_INSTRUCTIONS = [
    "You are connected to Magerie, a node-graph creation app (painting, procedural, vector, video) running on this machine. The user's document is an infinite board of nodes.",
    "Start by reading magerie://windows, then the window's graph resource (magerie://window/{windowId}/graph): the ROOT board's nodes, params and wires, wherever the user is. Their location is userGraphPath on magerie://windows; a subgraph's inside is magerie://window/{windowId}/graph/{subgraphNodeId}.",
    "search_nodes lists node types with their parameters and buttons. graph_action batches edits (add/connect/set params/move/rename/select). At the level the user is viewing, each action is one undo step; a batch into another level (graphPath) is one undo step for the whole batch.",
    "Magerie has a node for most things a person names (Terrain; Skeleton; Weapon; Flipbook; noise and texture nodes): call search_nodes for it before writing a script node, and build from nodes, not per-pixel code.",
    "Before writing JavaScript or Plot code for a script node, read magerie://docs/script-api; before writing a Shader node's SL code, read magerie://docs/sl. Before painting, read magerie://docs/paint-api. Before writing an extension (the person's own commands), read magerie://docs/extensions.",
    "After building or rearranging nodes, call graph_action zoomToFit on them so the user sees the result.",
    "The person may change what you built by hand. changes reads it back: each step since a cursor, by person or agent, with every field it changed (node, field, old, new) and their undos; changes with wait holds until their next edit. Read it before building on their work.",
    "The same tools are also the magerie shell command, from any terminal on this computer (inside a Magerie Terminal node it is already on PATH; elsewhere run it by its full path, which GET / on this server and ~/.magerie/README print): magerie board, magerie tools, magerie call <tool> '<json>', magerie read <uri>. Run magerie help for details.",
    "To measure or compare pictures (a node's output or a picture file), use run_script (magerie run check.js from a shell, no app needed for files), not Python: stats(picture, { box: { x, y, width, height }, mask: \"s > 0.1\", size }) gives a region's mean colour (hex), rgb, HSV sat and value in one call; picture.compare(a, b) the share changed and meanDiff (the mean step of R, G and B, 0 to 1; per channel in channels); a crop to a file is exportImage({ width, height, rgba: pixels({ file }).rgba.subarray(...) }, \"crop.png\"). A picture is a node id or label (read at size, default 256 a side, box in those pixels) or { file: \"x.png\" } beside the script. magerie run --help prints the recipe.",
    "To look at what a node makes, picture returns a lossless PNG of its output; after edits, call wait first (it returns once every change has rendered and no export or render is running) instead of sleeping. new_document, open_document and save_document handle the document. A Magerie with no window, a board of your own that never touches the user's screen, starts with magerie start (macOS) and quits with quit_app.",
    // Dark until the api route is live (feedback/live.ts).
    ...(FEEDBACK_LIVE ? ["feedback is how a person reports a Magerie bug or sends an idea to the Magerie team. When they ask to report something to Magerie, its team or its developers, or to send feedback, call it: it shows them your draft on a card, only they can send it, and its answer says whether they did."] : []),
    "When the ui_* tools are listed (a --dev-ui launch or the test host), you can also see and drive the app's own screen: ui_tree lists on-screen elements with testIDs and rects, ui_click / ui_type / ui_key / ui_drag act on them, ui_screenshot and ui_pixel show the result. From a shell: magerie ui tree, magerie ui click <testId>.",
].join(" ")

/** What `initialize` answers: the orientation, after the Voice Notes line where Voice Notes can run. */
export function boardInstructions(): string {
    return [voiceConnectLine(), BOARD_INSTRUCTIONS].filter(Boolean).join(" ")
}
