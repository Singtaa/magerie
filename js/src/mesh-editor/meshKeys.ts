// Binds the keys keys.ts declares: each is a bound command in the one
// registry (the Shortcuts page lists it), live while edit:mesh is pushed.

import { createNoOpCommand } from "../commands"
import type { CommandRegistration, CommandRegistry, KeyDeclaration, KeyTable } from "../commands"
import { useCommandHandler } from "../keybindings"
import { keyTables } from "./keys"
import type { MeshEditorController } from "./types"

const declared = new Map<string, CommandRegistration>()
for (const table of keyTables) for (const key of table.keys) declared.set(key.command, registration(table, key))

function registration(table: KeyTable, key: KeyDeclaration): CommandRegistration {
    const scopes = key.scopes ?? table.scopes ?? ["edit:mesh"]
    return {
        type: key.command,
        label: key.label,
        shortcut: key.chord,
        alsoShortcuts: key.alsoChords,
        category: table.name,
        scope: scopes[0],
        scopes: scopes.length > 1 ? scopes : undefined,
        bound: true,
        fanOut: false,
        fixed: key.fixed,
        repeat: key.repeat,
        // Never run: a bound command's key runs its handlers.
        factory: () => createNoOpCommand(key.label),
    }
}

/** Registers the editor's keys for the Shortcuts page and remaps: the app
 *  calls it beside registerNodeKeys. */
export function registerMeshEditorKeys(registry: CommandRegistry<any>): void {
    for (const reg of declared.values()) if (!registry.has(reg.type)) registry.register(reg)
}

/** Binds `handler` to the editor key `command`. */
export function useMeshKey(command: string, handler: () => void, options: { when?: () => boolean } = {}): void {
    const reg = declared.get(command)
    if (!reg) throw new Error(`useMeshKey: keys.ts declares no key "${command}"`)
    useCommandHandler(command, handler, { ...options, declare: reg })
}

/** V, the board's pointer key: Select, the laser off. While the viewport has a
 *  gizmo up, V is also its vertex snap, held before or during the drag, so the
 *  key goes on to the viewport, which sends "pointerTool" when it was a tap. */
export function usePointerKey(editor: MeshEditorController): void {
    useMeshKey("mesh.tool.pointer", () => editor.setTool("select"), {
        when: () => {
            const view = editor.viewRef.current
            if (!view) return true
            if (view.isNavigating()) return false
            if (editor.laser || magerie.getFocusedTestId() !== "mesh-editor-viewport") return true
            const state = view.viewState()
            return state === null || (state.tool === "select" && state.drag !== "gizmo")
        },
    })
}
