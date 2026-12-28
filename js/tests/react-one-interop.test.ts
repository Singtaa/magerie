// React and its JSX runtime are CommonJS. esbuild wraps a CommonJS module
// once per importing file (__toESM: a namespace object, a getter closure per
// export), and ~540 of our files import them: ~12.6k closures and as many
// captured keys held for the session, walked by every GC (#922 lane8o).
// Every importer shares one wrap.
import * as React from "react"
import * as JsxRuntime from "react/jsx-runtime"
import { describe, test, expect } from "./framework"
import { importedJsxRuntime, importedReact } from "./react-importer"

describe("React's CommonJS wrap", () => {
    test("is one namespace for every importer", () => {
        expect({
            // Liveness: the namespaces are React's.
            hooks: typeof React.useState === "function" && typeof JsxRuntime.jsx === "function",
            react: React === importedReact,
            jsxRuntime: JsxRuntime === importedJsxRuntime,
        }).toEqual({ hooks: true, react: true, jsxRuntime: true })
    })
})
