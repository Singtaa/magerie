// board-control - shape file (#618)
//
// The "is anyone asking for the board's MCP server?" store. Terminal-node
// shells are the first consumer: each running shell holds one unit of
// demand, and the app keeps the MCP server up while demand > 0 or the
// Settings toggle is on. The provider (app/useMCPServer) publishes the
// endpoint it bound so consumers can spawn only once the environment they
// will inherit is real.

export interface BoardControlState {
    /** Number of live consumers that need the server (shells, later others). */
    demand: number
    /** True while a provider is mounted and honours demand. Without one
     *  (bare harnesses, examples) consumers must not wait for resolution. */
    providerMounted: boolean
    /** The bound MCP port, 0 when stopped or failed. */
    port: number
    /** False from the moment demand first becomes positive until the provider
     *  publishes an outcome for it (bound or failed). */
    resolved: boolean
}

export interface BoardControlStore {
    getState(): BoardControlState
    subscribe(listener: () => void): () => void
    /** Hold one unit of demand. Returns the release; releasing twice is a no-op. */
    acquire(): () => void
    /** Provider lifecycle (one provider per process). */
    setProviderMounted(mounted: boolean): void
    /** Provider outcome for the current demand: the bound port, or 0 on failure/stop. */
    publishEndpoint(port: number): void
    /** Resolves as soon as the current demand has an outcome (immediately when
     *  no provider is mounted or the endpoint is already resolved). */
    whenResolved(): Promise<void>
}
