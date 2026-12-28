import { useEffect, useRef } from "react"
import type { CommandRegistry, AppCommandContext } from "../commands"
import type { MenuRoutes } from "./types"

/**
 * The OS menu's items that are not app commands (macOS; the rest go to the
 * command registry, Connect / Disconnect Claude Code and Codex among them):
 * Open Recent carries a path; Clear Menu and About are app UI. True when
 * `type` was one of them.
 */
export function routeMenuCommand(type: string, arg: string | undefined, routes: MenuRoutes): boolean {
    switch (type) {
        case "app.openRecent":
            if (arg) routes.openRecent(arg)
            return true
        case "app.clearRecent":
            routes.clearRecent()
            return true
        case "app.about":
            routes.showAbout()
            return true
        default:
            return false
    }
}

/**
 * What the native menu bridge runs (magerie.setMenuCommandHandler): the menu's
 * own items, else the registered app command. Returns whether either took
 * `type`, which native passes back (magerie.injectMenuCommand's `routed`), so
 * a native id nothing handles is visible instead of dropped (#922 H9).
 */
function runMenuCommand(
    type: string,
    arg: string | undefined,
    routes: MenuRoutes,
    registry: CommandRegistry<AppCommandContext>,
    getContext: () => AppCommandContext,
): boolean {
    if (routeMenuCommand(type, arg, routes)) return true
    const reg = registry.get(type)
    if (!reg) return false
    const cmd = reg.factory({ type, id: `menu-${type}`, label: type, payload: {}, timestamp: Date.now() })
    cmd.execute(getContext())
    return true
}

/**
 * The OS menu runs commands by type and greys items through the validator,
 * reading the live context and the latest routes each call.
 */
export function useMenuCommandBridge(
    routes: MenuRoutes,
    registry: CommandRegistry<AppCommandContext>,
    getContext: () => AppCommandContext,
): void {
    const live = useRef(routes)
    live.current = routes
    useEffect(() => {
        if (typeof magerie === "undefined" || !magerie.setMenuCommandHandler) return
        magerie.setMenuCommandHandler((type: string, arg?: string) => runMenuCommand(type, arg, live.current, registry, getContext))
        magerie.setMenuCommandValidator?.((type: string) => registry.isMenuEnabled(type, getContext()))
        return () => magerie.setMenuCommandHandler?.(null)
    }, [registry, getContext])
}
