// A native save request reaches the JS save handler (saving stopped working
// once).
//
// On macOS, File > Save and the save panel go through NSDocument, which asks
// JS to save via App::RequestDocumentSave -> the handler registered with
// magerie.document.onSaveRequested. The window controller used to install a
// no-op save callback of its own while wiring the document, AFTER JS init.
// That was harmless while App registered its handler a tick later, but since
// #750 (the node-panel portal host sets state from a ref during the first
// commit) App's first effects flush inside JS init, so the handler registered
// first and the no-op replaced it: every Save from the menu or the panel did
// nothing, and the file was never written.
//
// The handler below is registered at MODULE SCOPE on purpose: a test file is
// evaluated inside JS init, before the window controller's wiring, which is
// exactly when App's own handler registers now. Registered inside a test, it
// would come after the wiring and pass even with the bug.

import { describe, test, expect } from "./framework"
import { productionAppMounts } from "./test-helpers"

const requests: string[] = []
magerie.document?.onSaveRequested((savePath?: string) => {
    requests.push(savePath ?? "")
    magerie.document?.completeSave(true)
})

describe("a native save request reaches the JS handler registered at boot", () => {
    test("File > Save / the save panel: the handler runs with the path and the save completes", () => {
        // An App mounted earlier in the run registered App's own handler over
        // this one, and it stays (#1403's gate red): keep every
        // mountProductionApp file after this one in index.tsx.
        expect(productionAppMounts() === 0 ? "no App mounted before this test" : `${productionAppMounts()} App mount(s) before this test replaced the handler registered at boot: move them after document-save-request in js/tests/index.tsx`).toBe("no App mounted before this test")
        expect(magerie.injectDocumentSaveRequest("/tmp/magerie-save-request.mage")).toBe("saved")
        expect(requests).toEqual(["/tmp/magerie-save-request.mage"])
    })
})
