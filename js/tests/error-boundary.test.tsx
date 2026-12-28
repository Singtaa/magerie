// ErrorBoundary Tests
// The app's last line of defense against render crashes. Tests the three
// components of the boundary contract:
//   1. Children render normally when they don't throw
//   2. A throw during render activates the fallback UI via getDerivedStateFromError
//   3. componentDidCatch logs the error (verified via a local captureConsole)
//   4. The Reload button resets state when magerie.reload isn't available

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    click,
    elementExists,
    captureConsole,
    auditLayout,
    getText,
} from "./framework"
import { View, Text, Pressable } from "magerie-react"
import { ErrorBoundary } from "../src/components"

// A child that throws on render. Toggled via a prop so we can mount it
// in a non-throwing state first and then force a throw by swapping props.
function MaybeThrow({ shouldThrow, message }: { shouldThrow: boolean; message: string }) {
    if (shouldThrow) {
        throw new Error(message)
    }
    return (
        <View testID="safe-child">
            <Text testID="safe-text">safe content</Text>
        </View>
    )
}

// A child that always throws — used for the error-on-initial-render case.
function AlwaysThrow({ message }: { message: string }) {
    throw new Error(message)
}

describe("ErrorBoundary: happy path", () => {
    test("renders children when they do not throw", () => {
        mountTestHarness(
            <ErrorBoundary>
                <View testID="child">
                    <Text testID="child-text">hello world</Text>
                </View>
            </ErrorBoundary>
        )
        expectElement("child").toBeVisible()
        expect(getText("child-text")).toBe("hello world")
        // The fallback UI is not rendered
        expect(elementExists("error-boundary-reload")).toBe(false)
    })

    test("does not interfere with child state updates", () => {
        function Counter() {
            const [count, setCount] = useState(0)
            return (
                <View testID="counter">
                    <Text testID="count-value">{String(count)}</Text>
                    <Pressable testID="count-btn" onPress={() => setCount(c => c + 1)}>
                        <Text>+1</Text>
                    </Pressable>
                </View>
            )
        }
        mountTestHarness(
            <ErrorBoundary>
                <Counter />
            </ErrorBoundary>
        )
        expect(getText("count-value")).toBe("0")
        click("count-btn")
        expect(getText("count-value")).toBe("1")
        click("count-btn")
        expect(getText("count-value")).toBe("2")
        expect(elementExists("error-boundary-reload")).toBe(false)
    })
})

describe("ErrorBoundary: catches render errors", () => {
    test("renders fallback UI when a child throws on first render", () => {
        // React logs the caught error via its own console.error, plus our
        // componentDidCatch explicitly calls console.error. Swallow both so
        // the test runner's captureConsole doesn't fail the test.
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <AlwaysThrow message="boom from child" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        // Fallback UI elements exist
        expectElement("error-boundary-reload").toBeVisible()
        // The original child is gone
        expect(elementExists("safe-child")).toBe(false)

        // At least one captured error should contain our message (componentDidCatch logs it)
        const hasOurError = captured.errors.some(e => e.includes("boom from child"))
        expect(hasOurError).toBe(true)
    })

    test("displays the error message inside the fallback UI", () => {
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <AlwaysThrow message="specific diagnostic text" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        expect(getText("error-boundary-message")).toBe("specific diagnostic text")
    })

    test("displays the 'Something went wrong' heading", () => {
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <AlwaysThrow message="whatever" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        expect(getText("error-boundary-title")).toBe("Something went wrong")
    })

    test("activates when a previously-safe child starts throwing", () => {
        // Initial render: child is fine
        mountTestHarness(
            <ErrorBoundary>
                <MaybeThrow shouldThrow={false} message="late boom" />
            </ErrorBoundary>
        )
        expectElement("safe-child").toBeVisible()
        expect(elementExists("error-boundary-reload")).toBe(false)

        // Re-render with the same boundary but a throwing child —
        // MaybeThrow's render will throw, which the boundary should catch.
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <MaybeThrow shouldThrow={true} message="late boom" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }
        expectElement("error-boundary-reload").toBeVisible()
        expect(elementExists("safe-child")).toBe(false)
    })
})

describe("ErrorBoundary: fallback UI layout", () => {
    test("reload button has a visible, non-zero hit target", () => {
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <AlwaysThrow message="layout check" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        expectElement("error-boundary-reload").toHaveNonZeroSize()
        expectElement("error-boundary-reload").toBeVisible()
    })

    test("fallback UI passes auditLayout with no errors", () => {
        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <AlwaysThrow message="audit check" />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        const issues = auditLayout("error-boundary-fallback").filter(i => i.severity === "error")
        expect(issues).toHaveLength(0)
    })
})

describe("ErrorBoundary: reload", () => {
    test("clicking Reload resets state to render children again", () => {
        // MaybeThrow's behavior is driven by a ref so we can flip the switch
        // without re-mounting.
        const shouldThrowRef = { current: true }
        function StatefulChild() {
            if (shouldThrowRef.current) {
                throw new Error("initial crash")
            }
            return <Text testID="recovered-text">recovered</Text>
        }

        const captured = captureConsole()
        try {
            mountTestHarness(
                <ErrorBoundary>
                    <StatefulChild />
                </ErrorBoundary>
            )
        } finally {
            captured.restore()
        }

        // Fallback is up
        expectElement("error-boundary-reload").toBeVisible()

        // Flip the switch so the child no longer throws, then click reload
        shouldThrowRef.current = false
        click("error-boundary-reload")

        // Children should now render — the boundary's state reset
        // (magerie.reload is not defined in the test environment, so
        // handleReload falls through to setState)
        expect(elementExists("error-boundary-reload")).toBe(false)
        expect(getText("recovered-text")).toBe("recovered")
    })
})
