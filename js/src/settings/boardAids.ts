// The board aids' live values from settings, with their defaults in one place:
// the board, Shift+R / Cmd+' and the Settings rows all read them here, so a
// settings file without either key shows the same thing everywhere.

import type { AppSettings, BoardAids } from "./types"

export function boardAids(settings: Pick<AppSettings, "rulersVisible" | "pixelGridVisible">): BoardAids {
    return { rulers: settings.rulersVisible ?? false, pixelGrid: settings.pixelGridVisible ?? true }
}
