// Test bootstrap: the piece of the test entry that the C++ host calls.
//
// Shared by BOTH test entries so they cannot drift:
//   - tests/index.tsx            the full registered suite (every test file)
//   - build.js file mode         `--filter <test-file-name>` bundles ONLY that
//                                file (plus this bootstrap) for a ~1s loop
//
// Importing this module installs `globalThis.bootstrap`; the host invokes it
// with the root element once the runtime is up (ScriptLoader / App.cpp).

import { render, View, Text } from "magerie-react"
import type { Element } from "magerie-react"
import { runTestRunner, setTestRoot } from "./framework"

function TestPlaceholder() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text style={{ color: "#ffffff", fontSize: 14 }}>
                Initializing tests...
            </Text>
        </View>
    )
}

// Note: the semicolon before (globalThis) is REQUIRED to prevent ASI issues
;(globalThis as unknown as Record<string, unknown>).bootstrap = (root: Element) => {
    // Store root for test harnesses
    setTestRoot(root)

    // Render initial placeholder
    render(<TestPlaceholder />, root)

    // Run tests on next tick (allows app initialization to complete)
    setTimeout(() => {
        runTestRunner()
    }, 0)
}
