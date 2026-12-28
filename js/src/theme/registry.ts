import type { Theme, ThemeId } from "./types"
import { carbonTheme } from "./tokens"

const themes: Record<string, Theme> = {
    carbon: carbonTheme,
}

/** Unknown ids get Carbon. */
export function getTheme(id: string): Theme {
    return themes[id] ?? carbonTheme
}

export function getAvailableThemes(): Array<{ id: ThemeId; name: string }> {
    return [
        { id: "carbon", name: carbonTheme.name },
    ]
}
