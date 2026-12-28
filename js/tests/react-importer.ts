// A second importer of React and its JSX runtime: react-one-interop.test
// compares their namespaces with its own.
import * as React from "react"
import * as JsxRuntime from "react/jsx-runtime"

export const importedReact = React
export const importedJsxRuntime = JsxRuntime
