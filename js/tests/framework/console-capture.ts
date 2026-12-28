// Console error/warning capture for test assertions.
//
// `errors`/`warnings` retain the legacy `string[]` shape — each entry is the
// joined message followed by ` — at <first stack frame>` when a source frame
// is recoverable. This lets the runner surface a clickable origin without
// changing TestResult's shape or any consumer that walks `captured.errors`.

interface CapturedConsole {
    errors: string[]
    warnings: string[]
    restore(): void
}

/** Extract the first non-framework stack frame as a one-liner. Returns
 *  empty string when no useful frame is available (e.g. QuickJS without
 *  stack support). */
function firstSourceFrame(stack: string | undefined): string {
    if (!stack) return ""
    const lines = stack.split("\n")
    // Skip frames inside this file's wrappers (console.error override + the
    // `new Error()` line itself).
    for (const raw of lines) {
        const line = raw.trim()
        if (!line) continue
        if (line.startsWith("Error")) continue
        if (line.includes("console-capture.ts")) continue
        return line
    }
    return ""
}

function formatEntry(args: unknown[]): string {
    const msg = args.map(String).join(" ")
    const frame = firstSourceFrame(new Error().stack)
    return frame ? `${msg} — ${frame}` : msg
}

export function captureConsole(): CapturedConsole {
    const errors: string[] = []
    const warnings: string[] = []
    const origError = console.error
    const origWarn = console.warn

    console.error = (...args: unknown[]) => {
        errors.push(formatEntry(args))
    }
    console.warn = (...args: unknown[]) => {
        warnings.push(formatEntry(args))
    }

    return {
        errors,
        warnings,
        restore() {
            console.error = origError
            console.warn = origWarn
        }
    }
}

export function expectNoConsoleErrors(captured: CapturedConsole): void {
    if (captured.errors.length > 0) {
        throw new Error(
            `Unexpected console errors (${captured.errors.length}):\n` +
            captured.errors.map(e => `  - ${e}`).join("\n")
        )
    }
}
