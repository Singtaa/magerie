declare const magerie: {
    icons: {
        register(name: string, svgSource: string): void
        has(name: string): boolean
        list(): string[]
        getViewBox(name: string): { x: number; y: number; width: number; height: number } | null
        getPathCount(name: string): number
    }
}

/** `svgSource` is the full SVG, `<svg>` tag included. */
export function registerIcon(name: string, svgSource: string): void {
    magerie.icons.register(name, svgSource)
}

export function registerIcons(icons: Record<string, string>): void {
    for (const [name, svgSource] of Object.entries(icons)) {
        magerie.icons.register(name, svgSource)
    }
}

export function hasIcon(name: string): boolean {
    return magerie.icons.has(name)
}

export function listIcons(): string[] {
    return magerie.icons.list()
}

export function getIconViewBox(name: string): { x: number; y: number; width: number; height: number } | null {
    return magerie.icons.getViewBox(name)
}

/** 0 if not found. */
export function getIconPathCount(name: string): number {
    return magerie.icons.getPathCount(name)
}
