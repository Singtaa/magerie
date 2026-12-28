// What a replay window calls its take, and its way to the file.

/** A take's name: its file name without .mgr. */
export function takeName(path: string): string {
    const base = magerie.fs.basename(path)
    return base.toLowerCase().endsWith(".mgr") ? base.slice(0, -4) : base
}

export function showInFolderLabel(): string {
    return magerie.platform === "windows" ? "Show in Explorer" : "Show in Finder"
}
