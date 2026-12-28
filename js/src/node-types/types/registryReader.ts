// The read-only registry contract the document layer migrates through
// (document/mage-format/convert.ts, document/wiredParamMigration.ts), kept
// here so `document` never imports `nodes`.

import type { GrowingInputs } from "../../graph-model"

/** Take this rather than the `NodeRegistry` class when only metadata is
 *  needed, to keep the dependency graph thin. */
export interface NodeRegistryReader {
    get(type: string): {
        paramsVersion?: number
        getDefaultParams(): unknown
        migrateParams?(fromVersion: number, params: Record<string, unknown>): Record<string, unknown>
        /** Neutral fill for keys a loaded node lacks; see NodeDefinition. */
        getMigrationDefaults?(): Record<string, unknown>
        /** Input ports, the registry's synthesized `in-param-<key>` ones
         *  included: what a wire can drive (#719). */
        ports?: {
            inputs: ReadonlyArray<{ id: string; alignWithParam?: string; formerIds?: readonly string[] }>
            /** With `formerIds`: a saved wire naming an old id loads onto
             *  the port's id now (document/formerPortIds.ts). */
            outputs?: ReadonlyArray<{ id: string; formerIds?: readonly string[] }>
        }
        /** `growingInputs`: a load sets each count from the saved wires
         *  (document/growingInputCounts.ts). */
        capabilities?: { growingInputs?: GrowingInputs | readonly GrowingInputs[] }
        /** Wire-aware half of a migration; see NodeDefinition. */
        migrateWiredParams?(
            fromVersion: number,
            oldParams: Record<string, unknown>,
            migratedParams: Record<string, unknown>,
            wired: ReadonlySet<string>,
        ): { params: Record<string, unknown>; convert: Record<string, WireConverterStep[]> }
    } | undefined
    has(type: string): boolean
    /** The node a removed type was folded into (`NodeDefinition.formerTypes`),
     *  for a type no node has now; undefined otherwise. */
    formerType?(type: string): { type: string; fold: FormerNodeType } | undefined
}

/** A node type that was folded into another (`NodeDefinition.formerTypes`):
 *  a node saved under it loads as the survivor, with its wires and params
 *  mapped so it draws what it drew (js/src/document/formerNodeTypes.ts). */
export interface FormerNodeType {
    /** The removed type's port ids (inputs and outputs, bare) that are
     *  another id on the survivor. An id not listed keeps its id. */
    ports?: Readonly<Record<string, string>>
    /** The removed node's saved params to the survivor's, at the
     *  survivor's current paramsVersion. The survivor's defaults fill
     *  what it leaves out. */
    params(saved: Record<string, unknown>): Record<string, unknown>
}

/** One Math node the loader inserts on a wire whose meaning changed (#719):
 *  the wire's value goes into `wireInto`, `constant` into the other operand,
 *  and the result goes on. `label` names the node on the board, so a person
 *  can see why it is there (and delete it once they rewire). */
export interface WireConverterStep {
    operation: "add" | "subtract" | "multiply" | "min" | "mod"
    wireInto: "a" | "b"
    constant: number
    label: string
}
