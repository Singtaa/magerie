// nodes/addon: the module's public types (#926 A8).

export type AddonModelOp = "upscale" | "background-removal" | "inpaint"

export interface AddonModelNodeConfig {
    /** The node type becomes `addon:<addonId>`. */
    addonId: string
    op: AddonModelOp
    /** Menu + node label. */
    displayName: string
    /** Absolute path to the CoreML `.mlpackage` / `.mlmodelc`. */
    modelPath: string
    icon?: string
}

/** readbackTexture's shape. */
export interface AddonBakeRGBA {
    data: Uint8Array
    width: number
    height: number
}

export interface KnownAddon {
    /** The install-dir name and the node type suffix (addon:<id>). */
    id: string
    op: AddonModelOp
    displayName: string
    /** Mac .mlpackage filename, same bundled or installed. */
    modelFile: string
    /** Windows .onnx filename. Absent = uninstallable on Windows. */
    modelFileWindows?: string
    /** Shipped + signed by Magerie. */
    official?: boolean
    /** "download" = fetched from R2 on demand (NOT in the .app); "bundled" =
     *  in-package (default). Keep in sync with scripts/models.config.json, the
     *  build/publish source of truth. */
    delivery?: "download" | "bundled"
}

export type AddonModelSource = "installed" | "bundled" | "none"

export interface ResolvedAddonModel {
    /** A present download, else a present bundle, else the nominal bundled
     *  path so the node still registers and prompts to install. null only when
     *  no location is knowable. */
    path: string | null
    /** Gates UI affordances. */
    present: boolean
    source: AddonModelSource
}
