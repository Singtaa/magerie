// Context Providers
// Shared state contexts for cross-component communication

export {
    InternalDragProvider,
    useInternalDrag,
    useInternalDragOptional,
} from "./InternalDragContext"


export { useInternalDragSource } from "./useInternalDragSource"

export {
    DocumentProvider,
    useDocumentOptional,
} from "./DocumentContext"

export type { DocumentProviderProps } from "./DocumentContext"

// Re-exported from keybindings for backward compatibility
export {
    onTextInputFocusChange,
    setTextInputFocused,
} from "../keybindings"
export type { InternalDragState, InternalDragContextValue, InternalDragPayload, InternalDragColor, InternalDropHandler, InternalDropZoneBounds, InternalDragSource, UseInternalDragSourceOptions, DocumentContextValue } from "./types"
