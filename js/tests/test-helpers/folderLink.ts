import { isWindowsPlatform } from "../../src/utils"

/** Makes `at` a link to the folder `target`: a symbolic link, or on Windows a
 *  junction, which needs no Developer Mode but does need the folder there.
 *  False when the system refused. */
export function folderLink(target: string, at: string): boolean {
    return isWindowsPlatform() ? magerie.fs._junctionForTests(target, at) : magerie.fs._symlinkForTests(target, at)
}
