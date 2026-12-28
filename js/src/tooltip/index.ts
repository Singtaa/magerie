// Tooltip system — single bottom-right HUD shared by every hover source.
//
// Static call sites use the registry:
//   <Tooltip id="toolbar.brush"><Pressable>...</Pressable></Tooltip>
//
// Dynamic call sites pass content inline (see useTooltip for the lazy form):
//   <Tooltip title={pkg.label} description={`${pkg.nodes.length} nodes`}>
//
// Add new static entries in `registry.ts`.

export { TooltipProvider, useTooltipController, DWELL_DEFAULT_MS, CLOSE_DELAY_MS, TRIGGER_HOLD_MS } from "./TooltipProvider"
export type { TooltipProviderProps } from "./TooltipProvider"
export { TOOLTIP_FADE_MS } from "./TooltipHUD"

export { Tooltip } from "./Tooltip"
export type { TooltipProps } from "./Tooltip"

export { useTooltip } from "./useTooltip"

export { tooltipRegistry, getRegisteredTooltip } from "./registry"

export type { TooltipContent, TooltipBinding, TooltipDetails, TooltipHandlers, TooltipKey } from "./types"
