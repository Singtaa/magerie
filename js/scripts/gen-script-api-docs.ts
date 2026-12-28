// Generates docs/script-api.md from the script API spec table + the node
// registry parameter schemas. Run via `npm run docs:scriptapi` (from js/).
//
// Runs under plain node with two module-order guards the app entry gets for
// free:
// 1. A minimal `magerie` global stub (nothing in this chain reads it at
//    module scope, but transitive imports may probe it).
// 2. graph-model/constants initialized first: theme/tokens iterates
//    PORT_TYPE_VISUALS at module scope, and this entry would otherwise reach
//    it mid-cycle through pipeline -> document -> node-graph. (Deep import
//    is deliberate: the graph-model entry itself re-enters the cycle.)
// The full nodes entry is then imported exactly like the app does, so the
// registry populates through the same initialization order.

// (The `magerie` stub itself is injected via the esbuild banner in the npm
// script, so it exists before ANY module initializer runs - an entry-body
// assignment would run after the imports.)

import "../src/graph-model/constants"
import "../src/nodes"
import * as fs from "node:fs"
import * as path from "node:path"
import { generateScriptAPIDocs } from "../src/nodes/scriptapi"

// The repo reference. (The website copy, website/content/docs/scripting-api.md,
// was retired with the 2026-09 Handbook rebuild; its slug 301s to code-nodes.)
// The runner (gen-script-api-docs.sh) cds to js/ before invoking node on
// the bundled output, so cwd - not __dirname, which points at the bundle's
// location - anchors the repo root.
const repoRoot = path.resolve(process.cwd(), "..")
fs.writeFileSync(path.join(repoRoot, "docs", "script-api.md"), generateScriptAPIDocs() + "\n")
console.log("wrote docs/script-api.md")
