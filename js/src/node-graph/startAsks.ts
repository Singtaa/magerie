// A node that reaches the outside world when it mounts (a Terminal starts a
// shell, a Webpage fetches its page) does so only when the person just asked
// for it in this session: their add from the menu, their paste of an address
// (#1384). The ask is held here, never in the node's params, so a node that
// arrives as saved data (a file opened, a paste of copied nodes, a clone, an
// agent's add, a Subgraph's interior) has none and waits for the person's
// click, whatever its params say.

const asks = new Set<string>()

/** Node types whose fresh add from the menu starts at once. A Webpage added
 *  from the menu has no address yet; its paste asks instead. */
const STARTS_WHEN_ADDED: ReadonlySet<string> = new Set(["terminal"])

/** The person's own act: the node starts once, when it mounts. */
export function askToStartOnMount(nodeId: string): void {
    asks.add(nodeId)
}

/** The person's add of a fresh node from the menu: asks for the types that
 *  start when added, nothing for the rest. */
export function askToStartIfAdded(node: { id: string; type: string }): void {
    if (STARTS_WHEN_ADDED.has(node.type)) asks.add(node.id)
}

/** On mount: whether the person asked for this node to start. Taken once. */
export function takeStartAsk(nodeId: string): boolean {
    return asks.delete(nodeId)
}
