// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export { _resetPlotCompileCacheForTests } from "./generators/plot/compiler"
export { _kernelFallbackCountForTests, _resetKernelFallbackCountForTests } from "./_kernelFallback"
export { _setJavaScriptRunRequestForTests } from "./generators/javascript/executor"
