// Runtime globals ES2020 lacks. Declared one by one, not "lib": ["DOM"],
// which would admit window, document etc. that QuickJS doesn't have.

declare function setTimeout(callback: (...args: any[]) => void, ms?: number): number
declare function clearTimeout(id: number): void
declare function setInterval(callback: (...args: any[]) => void, ms?: number): number
declare function clearInterval(id: number): void
// Driven by the App update loop (JSRuntime.cpp).
declare function requestAnimationFrame(callback: (timestampMs: number) => void): number
declare function cancelAnimationFrame(id: number): void

declare class AbortController {
    readonly signal: AbortSignal
    abort(): void
}

declare interface AbortSignal {
    readonly aborted: boolean
}

declare class TextEncoder {
    encode(input: string): Uint8Array
}

declare class TextDecoder {
    decode(input?: ArrayBuffer | ArrayBufferView): string
}

declare const navigator: {
    platform: string
    userAgent: string
}
