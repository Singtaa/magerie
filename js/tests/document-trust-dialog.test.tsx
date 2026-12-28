// DocumentTrustDialog (#281) — the "run code in this document?" prompt shown
// when a .mage opened from disk contains a JavaScript node and has not been
// trusted. Verifies it renders only when shown and wires the grant/decline
// actions. The trust *classification* is covered by documentRequiresTrustPrompt
// (apply-opened-document.test.tsx); the executor gate by javascript-node.test.

import React from "react"
import { describe, test, expect } from "./framework"
import { mountTestHarness, click, elementExists, expectElement } from "./framework"
import { DocumentTrustDialog } from "../src/app"

describe("DocumentTrustDialog (#281)", () => {
    test("renders nothing when show is false", () => {
        mountTestHarness(<DocumentTrustDialog show={false} onTrust={() => {}} onDecline={() => {}} />)
        expect(elementExists("confirm-dialog")).toBe(false)
    })

    test("shows the prompt and Trust and Run fires onTrust", () => {
        let trusted = false
        mountTestHarness(<DocumentTrustDialog show={true} onTrust={() => { trusted = true }} onDecline={() => {}} />)
        expectElement("confirm-dialog").toBeVisible()
        click("confirm-dialog-confirm")
        expect(trusted).toBe(true)
    })

    test("Keep Disabled fires onDecline", () => {
        let declined = false
        mountTestHarness(<DocumentTrustDialog show={true} onTrust={() => {}} onDecline={() => { declined = true }} />)
        click("confirm-dialog-cancel")
        expect(declined).toBe(true)
    })
})
