import { ConfirmDialog } from "../components"

export interface DocumentTrustDialogProps {
    show: boolean
    onTrust: () => void
    onDecline: () => void
}

/** For a `.mage` from disk with JavaScript nodes, not yet trusted. Until then
 *  the executor blocks JS-node code (arbitrary native-API access via
 *  `new Function`); the rest of the document works. */
export function DocumentTrustDialog({ show, onTrust, onDecline }: DocumentTrustDialogProps) {
    if (!show) return null
    return (
        <ConfirmDialog
            title="Run code in this document?"
            // The whole grant: a trusted script reaches the full native surface
            // (script-sandbox-surface.test.tsx), including screen capture and
            // synthetic input that can drive OTHER apps.
            message="This document contains JavaScript nodes. Running them lets this document read and write files, use the network, capture your screen, and send keyboard and mouse input. Only run code from documents you trust."
            confirmLabel="Trust and Run"
            cancelLabel="Keep Disabled"
            onConfirm={onTrust}
            onCancel={onDecline}
        />
    )
}
