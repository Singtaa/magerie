// Built-in MCP server: one per process, serving every window.

export { MCPServer } from "./server"
export { getAllTools } from "./tools"
export { waitUntilIdle } from "./waitIdle"
export { getAllResourceHandlers } from "./resources"
export { startMCPTransport, stopMCPTransport, setMCPTransportPublic, isMCPTransportRunning, getMCPTransportPort, getMCPTransportRequestedPort, canMoveMCPTransport, otherMagerieOnPort, rotateMCPToken, getMCPEnvPort, isAllowedOrigin, isAllowedHost, createTransportHandler, buildAuthHelperScript, buildCliShim, handleCliRequest, agentPromptLine } from "./transport"
export type { TransportRequest, TransportResponse } from "../magerie"
export { MCP_LOOPBACK_HOST } from "./types"
export { ensureClaudeCodeRegistration, removeClaudeCodeRegistration, getClaudeRegistrationStatus, onClaudeRegistrationChange, buildManualConfigJson, readLocalToken } from "./clientRegistration"
export { ensureCodexConnection, removeCodexConnection, getCodexConnectionStatus, onCodexConnectionChange } from "./codexConnection"
export { currentInstance, instanceLabel, targetId } from "./instance"

export { access } from "./pathPolicy"

export { runSandboxed, SCRIPT_TOOLS } from "./runScript"
export { SCRIPT_PRELUDE } from "./scriptPrelude"

export { createMCPContext } from "./createContext"

export { createMCPPipelineRefs } from "./pipelineRefs"

export { createMCPServer } from "./createServer"
export { BOARD_INSTRUCTIONS, boardInstructions } from "./instructions"
export { agentWorking, onAgentWorking } from "./agentSession"
export { ownUndo, ownRedo, ownPeek, ownCan, ownStepNote, onOwnStepNote } from "./ownSteps"

export type { JSONRPCRequest, JSONRPCResponse, JSONRPCNotification, JSONRPCMessage, JSONRPCError, ToolDefinition, ToolCallParams, ToolCallResult, ToolAnnotations, ContentBlock, TextContent, ImageContent, ResourceDefinition, ResourceTemplate, ResourceContent, InitializeParams, InitializeResult, ToolHandler, ResourceHandler, MagerieInstance, MCPContext, WindowInfo, ViewportSnapshot, GraphSnapshot, NodeSnapshot, FrameMemberSnapshot, PortSnapshot, ConnectionSnapshot, OutputSnapshot, PipelineSnapshot, NodeCatalogEntry, UndoSnapshot, TransportSnapshot, TransportToolAction, GraphMutationAction, MCPServerOptions, MCPTransportOptions, ClaudeRegistrationStatus, CodexConnectionStatus, PathPolicyResult, AccessMode, AccessOptions, PathCaller, MCPAppRefs, RecoveryChoice, SandboxSpec, SandboxOutcome, MCPExtensions, MCPExtensionAnswer, MCPHistoryLog, HistoryStep, HistoryFlip, StepChange, OwnStepOutcome, OwnStepBoard } from "./types"
