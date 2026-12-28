/**
 * Devtools Module
 *
 * In-app React component tree inspector. Place `<Inspector />` in your
 * React tree and press F12 to toggle. Shows component hierarchy, props,
 * hooks state, and highlights native elements on hover.
 *
 * Usage:
 * ```tsx
 * import { Inspector } from "../devtools"
 *
 * createApp(
 *     <>
 *         <MyApp />
 *         <Inspector />
 *     </>
 * )
 * ```
 */

export { Inspector } from "./Inspector"
export type { TreeNode, HookInfo, FiberNode } from "./types"
