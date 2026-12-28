// A stub document handle for the render hooks. A render stages its output
// (#1068), so the stub's `stageAsset` stores it the way its `writeAsset` does:
// the test's capture or write log sees the render as before. A render hands
// its file over with `stageFileAsync` (#1084 P2): the stub reads the file and
// stores it the same way, resolving at once.

type Writes = { writeAsset: (...args: never[]) => boolean }

type Staging = {
    stageAsset(id: string, type: string, data: ArrayBuffer): boolean
    stageFileAsync(id: string, type: string, path: string): Promise<boolean>
}

export function stagesLikeWrites<T extends Writes>(stub: T): T & Staging {
    const write = stub.writeAsset as unknown as (id: string, type: string, data: ArrayBuffer) => boolean
    return Object.assign(stub, {
        stageAsset: (id: string, type: string, data: ArrayBuffer) => write(id, type, data),
        stageFileAsync: (id: string, type: string, path: string) => {
            const read = magerie.fs.readFileBuffer(path)
            return Promise.resolve(read.ok && write(id, type, read.value))
        },
    })
}
