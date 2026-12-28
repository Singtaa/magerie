import { MCPServer } from "./server"
import type { MCPContext, MCPServerOptions } from "./types"
import { getAllTools } from "./tools"
import { getAllResourceHandlers } from "./resources"

export function createMCPServer(context: MCPContext, options?: MCPServerOptions): MCPServer {
    const server = new MCPServer(context, options)

    for (const tool of getAllTools()) {
        server.registerTool(tool)
    }

    for (const handler of getAllResourceHandlers()) {
        server.registerResourceHandler(handler)
    }

    return server
}
