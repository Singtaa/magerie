// The effect module's public types.

/** What changed a node's effect: an edit (the default), or the node's own
 *  run handing it new Texture inputs (`ran`: the output already holds them,
 *  so nothing need run the node again). */
export interface EffectChange { ran?: boolean }
