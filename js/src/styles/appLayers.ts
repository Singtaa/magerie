// The app's stacking order (#1044), lowest first. An app-level surface sits in
// an AppLayer (primitives/) named here, so what draws and takes the click
// above what is decided in this table, not by JSX order or a z number at each
// site. Native zIndex orders siblings only, so an AppLayer belongs at the app
// root: App's top level, or a provider around it.

export const APP_LAYERS = {
    /** The board and the app's chrome (title bar, toolbars, panels), in JSX order. */
    base: 0,
    /** Dialogs and their scrims: About, Settings, Export, the confirms, document trust. */
    dialog: 1,
    /** Passive notices: progress toasts and the notification stack. Above the
     *  dialogs, so a dialog's own action shows its feedback (About's Check for
     *  Updates acknowledges the click with a toast). */
    notice: 2,
    /** The crash-recovery dialog, above the notices on purpose: it is the first
     *  question at launch, and no toast may cover it. */
    recovery: 3,
    /** What the person opened: the title bar's menu, popovers and flyouts, the
     *  brush dropdown, the app overlay slot (dropdowns), right-click menus. A
     *  surface the person opened draws above a passive one. */
    popover: 4,
    /** Hover help: the tooltip HUD. */
    tooltip: 5,
    /** The internal drag ghost: it follows the cursor, over everything. */
    drag: 6,
} as const
