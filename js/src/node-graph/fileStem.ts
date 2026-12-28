// A file's name, from its path: what a node made from a file is called, and
// what its body shows ("/Music/Rain Loop.wav" -> "Rain Loop.wav", stem
// "Rain Loop"). Either separator, so a Windows path reads the same.

/** The file's name without its folder ("Rain Loop.wav"). */
export function fileName(path: string): string {
    return path.split(/[\\/]/).pop() ?? ""
}

/** The file's name without its folder or extension ("Rain Loop"). */
export function fileStem(path: string): string {
    const name = fileName(path)
    const dot = name.lastIndexOf(".")
    return dot > 0 ? name.slice(0, dot) : name
}
