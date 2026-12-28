// createDocument -> embedAssets -> updateGraph -> save -> close -> exit, for a
// fixture spec that index.ts looks up by slug. Any error exits 1 so
// make-fixture.sh surfaces it.

import type { DocumentGraph, DocumentHandle } from "../document"
import { createDocument } from "../document"

export interface FixtureSpec {
    /** The document's `meta.name`. */
    name: string
    description: string
    /** Relative to the binary's cwd, which make-fixture.sh sets to the repo
     *  root. */
    outputPath: string
    /** No handle, no I/O, so `js/tests/fixtures-roundtrip.test.tsx` can
     *  replay it. Embedded assets are referenced by deterministic id here
     *  (`assetRef: "assets/pis-0.png"`) and written in `embedAssets`. */
    build(): DocumentGraph
    /** Runs before updateGraph, so the save captures blobs and graph
     *  together. Throw to abort. A graph it returns is saved instead of
     *  build()'s: a fixture whose nodes depend on its input files (a body's
     *  material slots). */
    embedAssets?(handle: DocumentHandle): DocumentGraph | void | Promise<DocumentGraph | void>
}

export async function runFixture(spec: FixtureSpec): Promise<void> {
    try {
        let graph = spec.build()

        const created = createDocument(spec.outputPath, spec.name)
        if (!created.ok) {
            fail(spec, `createDocument failed: ${created.error.message}`)
            return
        }

        const handle = created.value

        if (spec.embedAssets) graph = (await spec.embedAssets(handle)) ?? graph

        handle.updateGraph(graph)

        const saved = handle.save()
        handle.close()

        if (!saved.ok) {
            fail(spec, `save failed: ${saved.error.message}`)
            return
        }

        console.log(
            `[fixture ${spec.name}] wrote ${spec.outputPath} ` +
            `(${graph.nodes.length} nodes, ${graph.connections.length} connections)`,
        )
        magerie.exitApp(0)
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        fail(spec, `builder threw: ${msg}`)
    }
}

function fail(spec: FixtureSpec, msg: string): void {
    console.error(`[fixture ${spec.name}] ${msg}`)
    magerie.exitApp(1)
}
