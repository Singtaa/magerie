import { mountTestHarness, expect, test, describe, getText } from "./framework"
import { ButtonControl } from "../src/node-graph/controls/ButtonControl"

// The consuming end of the async-generation "Generating..." feedback, used by the
// on-device addon nodes (Upscale, Remove Background, Content-Aware Fill):
// NodeParameters resolves statusValue from params[statusParam] and passes it here
// as `status`, so once the live status reaches params.genStatus (via the
// slot-level merge) this is exactly what renders. These assert the status ->
// label mapping offline. (Named for Generative Fill until the cloud-AI removal;
// the control and the status seam it tests are shared and stayed.)
describe("ButtonControl status (async-generation feedback)", () => {
    test("shows the plain label when there is no status", () => {
        mountTestHarness(
            <ButtonControl label="Generate" buttonLabel="Generate" onPress={() => {}} testID="genbtn" />,
        )
        expect(getText("genbtn")).toBe("Generate")
    })

    test("shows Cancel on the button and Generating... below when generating", () => {
        mountTestHarness(
            <ButtonControl
                label="Generate"
                buttonLabel="Generate"
                onPress={() => {}}
                status="generating"
                testID="genbtn"
                busyTestID="genbtn-busy"
            />,
        )
        // The button becomes an (enabled) Cancel affordance; the busy indicator
        // moves to the sub-line. ButtonControl animates the dots via setInterval,
        // so match the prefix on the busy line.
        expect(getText("genbtn")).toBe("Cancel")
        expect(getText("genbtn-busy").startsWith("Generating")).toBe(true)
    })

    test("keeps the button label and shows the error message below on error", () => {
        mountTestHarness(
            <ButtonControl
                label="Generate"
                buttonLabel="Generate"
                onPress={() => {}}
                status="error:Sign in to use AI generation"
                testID="genbtn"
                errorTestID="genbtn-error"
            />,
        )
        // Button stays "Generate" (retryable), error shown persistently below.
        expect(getText("genbtn")).toBe("Generate")
        expect(getText("genbtn-error")).toBe("Sign in to use AI generation")
    })

    test("falls back to a generic message for a bare error status", () => {
        mountTestHarness(
            <ButtonControl
                label="Generate"
                buttonLabel="Generate"
                onPress={() => {}}
                status="error"
                testID="genbtn"
                errorTestID="genbtn-error"
            />,
        )
        expect(getText("genbtn-error")).toBe("Generation failed")
    })

    test("shows no error text when idle", () => {
        mountTestHarness(
            <ButtonControl
                label="Generate"
                buttonLabel="Generate"
                onPress={() => {}}
                testID="genbtn"
                errorTestID="genbtn-error"
            />,
        )
        expect(getText("genbtn")).toBe("Generate")
        expect(magerie.findElementByTestId("genbtn-error")).toBeUndefined()
    })
})
