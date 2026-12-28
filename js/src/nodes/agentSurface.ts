// Agent-surface button lookup: the one place a pressed key is matched against
// the buttons a node type declares for agents (MCP triggerButton's gate, its
// completion contract, and anything else that asks "is this a button?").

import type { NodeAgentButton, NodeDefinition } from "./types"

/** The declared agent button a pressed `buttonKey` belongs to: the whole
 *  key, never a prefix or a lookalike. */
export function findAgentButton(def: Pick<NodeDefinition, "agentSurface">, buttonKey: string): NodeAgentButton | undefined {
    return (def.agentSurface?.buttons ?? []).find(b => b.key === buttonKey)
}
