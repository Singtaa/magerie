// Every context menu and Pressable test this, so a click that opens a menu
// is never also a press.

/** The right button, which is also how a pen's barrel button arrives. */
export function isContextClick(e: { button?: number }): boolean {
    return e.button === 2
}

export function isPrimaryPress(e: { button?: number }): boolean {
    return (e.button ?? 0) === 0
}

/** For a control inside something with its own menu (a title-pill badge):
 *  stops the pointer-down so a press doesn't drag the parent, but lets a
 *  context click through to the parent's menu. */
export function stopUnlessContextClick(e: { button?: number; stopPropagation?: () => void }): void {
    if (!isContextClick(e)) e.stopPropagation?.()
}
