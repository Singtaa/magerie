// Mirrors src/core/graph/GraphCore.h (design: src/core/graph/README.md).

/** Keep in sync with C++ `PortType` and graph-model's PortType. */
export type GraphPortType =
    | "any" | "image" | "number"
    | "vector2" | "vector3" | "vector4"
    | "color" | "text" | "video" | "renderer2d" | "material" | "imageArray"
    | "signal" | "mesh" | "skeleton" | "effect" | "path" | "table";

/** `alignWithParam`: a subgraph proxy port whose type follows a param. */
export interface GraphPortDef {
    id: string;
    type: GraphPortType;
    alignWithParam?: string;
}

export interface GraphNodeTypeSchema {
    type: string;
    inputs?: GraphPortDef[];
    outputs?: GraphPortDef[];
    /** For the playback dirty walk. */
    isTimeDependent?: boolean;
    /** Its image ports take a video and carry it on (#1060). */
    followsInput?: boolean;
    /** Its mesh inputs take a Skeleton's Character (Scene; port review B5). */
    takesCharacter?: boolean;
    /** What a person calls it, for a message about the node. */
    displayName?: string;
}

/** `params` is opaque to native (stored as JSON). `ports`: the instance's
 *  inputs/outputs for dynamic-port nodes (Plot, subgraphs), in the JS
 *  schema's shape. */
export interface GraphNodeData {
    id: string;
    type: string;
    x: number;
    y: number;
    label?: string;
    width?: number;
    height?: number;
    rotation?: number;
    params?: unknown;
    ports?: { inputs?: unknown[]; outputs?: unknown[] };
    hidden?: boolean;
    minimal?: boolean;
    exported?: boolean;
    instanceOf?: string;
    subgraph?: string;
    managedBy?: string;
}

export interface GraphConnectionData {
    id: string;
    fromNodeId: string;
    fromPortId: string;
    toNodeId: string;
    toPortId: string;
    managed?: boolean;
}

/** An input takes one connection: `replacedConnectionId` names the one
 *  displaced. */
export interface GraphConnectResult {
    success: boolean;
    replacedConnectionId?: string;
    reason?: string;
}

export interface GraphCanConnectResult {
    ok: boolean;
    /** `connect` would atomically remove it. */
    replacesConnectionId?: string;
    needsCoercion: boolean;
    reason?: string;
}

export type GraphChangeEvent =
    | { kind: "nodeAdded";         nodeId: string }
    | { kind: "nodeRemoved";       nodeId: string }
    | { kind: "nodeMoved";         nodeId: string }
    | { kind: "nodeResized";       nodeId: string }
    | { kind: "nodeLabelChanged";  nodeId: string }
    /** Absent or empty `changedKeys` means every key changed. */
    | { kind: "nodeParamsChanged"; nodeId: string; changedKeys?: string[] }
    | { kind: "nodeFlagsChanged";  nodeId: string }
    | { kind: "connectionAdded";   connectionId: string; fromNodeId: string; toNodeId: string }
    | { kind: "connectionRemoved"; connectionId: string; fromNodeId: string; toNodeId: string }
    | { kind: "bulkChange" };

export interface GraphHandle {
    readonly id: string;

    /** Validation queries read this table, not the JS registry. A second
     *  call for a type replaces it. False without `type`. */
    registerNodeType(schema: GraphNodeTypeSchema): boolean;
    unregisterNodeType(type: string): void;

    /** False on a duplicate id or missing id/type. */
    addNode(node: GraphNodeData): boolean;
    /** Removes its connections too. */
    removeNode(nodeId: string): boolean;
    moveNode(nodeId: string, x: number, y: number): boolean;
    resizeNode(nodeId: string, width?: number, height?: number, rotation?: number): boolean;
    setNodeLabel(nodeId: string, label: string): boolean;
    /** `changedKeys` rides the nodeParamsChanged event. */
    setNodeParams(nodeId: string, params: unknown, changedKeys?: string[]): boolean;
    setNodePorts(nodeId: string, ports: { inputs?: unknown[]; outputs?: unknown[] }): boolean;
    setNodeFlags(nodeId: string, hidden: boolean, minimal: boolean, exported: boolean): boolean;
    setNodeManagedBy(nodeId: string, managedBy: string): boolean;
    /** Atomic, one `bulkChange` event. On a validation failure (duplicate
     *  ids, dangling endpoints) returns false and keeps the old state. */
    /** Bulk replace. `keepView`: a node already in the graph keeps its
     *  position, size, rotation, label, hidden and minimal (the pipeline's
     *  pushes own topology and params, not the board's view, #1126). */
    setGraph(nodes: GraphNodeData[], connections: GraphConnectionData[], options?: { keepView?: boolean }): boolean;

    connect(conn: GraphConnectionData): GraphConnectResult;
    disconnect(connectionId: string): boolean;
    /** One `connectionAdded` event, no transient missing input. */
    replaceConnection(oldId: string, newConn: GraphConnectionData): GraphConnectResult;

    getNode(nodeId: string): GraphNodeData | null;
    getConnection(connectionId: string): GraphConnectionData | null;
    listNodeIds(): string[];
    listConnectionIds(): string[];
    nodeCount(): number;
    connectionCount(): number;
    hasNode(nodeId: string): boolean;
    hasConnection(connectionId: string): boolean;

    // O(1), from maintained indices.
    connectionsToNode(nodeId: string): string[];
    connectionsFromNode(nodeId: string): string[];
    connectionsToPort(nodeId: string, portId: string): string[];
    connectionsFromPort(nodeId: string, portId: string): string[];

    /** Default `transitive=true`. */
    downstreamNodes(nodeId: string, transitive?: boolean): string[];
    /** Default `transitive=true`. */
    upstreamNodes(nodeId: string, transitive?: boolean): string[];
    /** Empty array when the graph has a cycle. */
    topologicalOrder(): string[];
    isTimeNode(nodeId: string): boolean;
    /** Cached. Overestimates JS `filterTimeDependentNodeIds`: the walk is
     *  not filter-port-aware. */
    hasUpstreamTimeDependent(nodeId: string): boolean;

    arePortTypesCompatible(source: GraphPortType, target: GraphPortType): boolean;
    canConnect(fromNodeId: string, fromPortId: string,
               toNodeId: string,   toPortId: string): GraphCanConnectResult;
    wouldCreateCycle(fromNodeId: string, toNodeId: string): boolean;

    /** One per handle; null clears. Dispatched synchronously, before the
     *  mutator returns. */
    onChange(callback: ((event: GraphChangeEvent) => void) | null): void;

    snapshotNodes(): GraphNodeData[];
    snapshotConnections(): GraphConnectionData[];

    release(): void;
}

declare module "./magerie" {
  interface MagerieGlobal {
    graph: {
      /** @owns release(); dropping the handle frees nothing */
      create(): GraphHandle | null;
      /** @borrowed the graph the id names; release() here destroys it for every holder */
      get(graphId: string): GraphHandle | null;
      list(): string[];
      release(graphId: string): void;
    };
  }
}

export {}
