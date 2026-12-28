// The one "a field has the keys" flag, module-level so TextInput (components)
// can report focus to KeybindingsProvider without components and keybindings
// importing each other. The provider's own setter writes it too, and the
// provider mirrors it into its runtime state through the callback.

let focusCallback: ((focused: boolean) => void) | null = null

/** KeybindingsProvider registers here; null unregisters. */
export function onTextInputFocusChange(callback: ((focused: boolean) => void) | null): void {
    focusCallback = callback
}

let textInputFocused = false
// Counts writes, so an early flag can tell whether anything wrote it since.
let writes = 0

/** TextInput calls it on focus and blur. */
export function setTextInputFocused(focused: boolean): void {
    writes++
    textInputFocused = focused
    focusCallback?.(focused)
}

/** Sets the flag ahead of a field's own focus (an editor that opens on a
 *  press, before its TextInput mounts) and returns the release for the
 *  editor's unmount: it clears the flag unless something wrote it since. */
export function focusTextInputAhead(): () => void {
    setTextInputFocused(true)
    const mine = writes
    return () => {
        if (writes === mine) setTextInputFocused(false)
    }
}

/** A mounting KeybindingsProvider starts with no field focused: a flag left
 *  by an earlier tree is stale. Its own state starts false, so no callback. */
export function resetTextInputFocus(): void {
    writes++
    textInputFocused = false
}

/** A field has the keys: the shortcuts skip it, and so do raw key handlers
 *  its keys bubble to (the board's Tab and Space). */
export function isTextInputFocused(): boolean {
    return textInputFocused
}
