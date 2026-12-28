/**
 * Parse a user-typed dimension string into width and height.
 *
 * Accepted formats:
 *   "1024"           → 1024×1024   (single number = square)
 *   "1024x768"       → 1024×768    (WxH with x/X/×)
 *   "1024 768"       → 1024×768    (space-separated)
 *   "1024,768"       → 1024×768    (comma-separated)
 *   "1024*768"       → 1024×768    (asterisk)
 *   "1024:768"       → 1024×768    (colon)
 *   "1024 by 768"    → 1024×768    ("by" as separator)
 *   "1k"             → 1024×1024   (k = ×1024)
 *   "2k"             → 2048×2048
 *   "1kx2k"          → 1024×2048
 *   "512x1k"         → 512×1024
 *   "1.5k"           → 1536×1536
 *   "0.5k"           → 512×512
 *
 * Returns null when the input can't be parsed.
 */
export function parseDimensions(input: string): { width: number; height: number } | null {
    const s = input.trim().toLowerCase()
    if (!s) return null

    const cleaned = s.replace(/\bby\b/g, " ")
    const tokenRe = /(\d+\.?\d*|\.\d+)\s*(k)?/gi
    const tokens: number[] = []

    let match: RegExpExecArray | null
    while ((match = tokenRe.exec(cleaned)) !== null) {
        let value = parseFloat(match[1])
        if (match[2]) value *= 1024
        if (isFinite(value) && value > 0) {
            tokens.push(Math.round(value))
        }
        if (tokens.length >= 2) break
    }

    if (tokens.length === 0) return null

    const clamp = (v: number) => Math.max(1, Math.min(8192, v))

    if (tokens.length === 1) {
        const size = clamp(tokens[0])
        return { width: size, height: size }
    }
    return { width: clamp(tokens[0]), height: clamp(tokens[1]) }
}
