// A part's dials as its bodyPart op reads them: numbers as they are,
// a select's counts (text in the menu) as numbers.

export function dialSettings<T>(params: object): T {
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(params)) {
        if (typeof value === "number") out[key] = value
        else if (typeof value === "string" && Number.isFinite(Number(value))) out[key] = Number(value)
    }
    return out as T
}
