import { Mastra } from "@mastra/core"
import { MastraAuthProvider, getWebRequest, type MastraAuthRequest } from "@mastra/core/server"
import { timingSafeEqual } from "node:crypto"
import { fuelmeterServer } from "./mcp"

// The dashboard runs the model in the browser on home time; days and "today" must match it.
// Hosts often set TZ=UTC themselves, so a separate variable overrides it.
process.env.TZ = process.env.HOME_TZ || "Europe/Rome"

function keyMatches(given: string | undefined): boolean {
  const expected = process.env.MCP_KEY
  if (!expected || !given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

type KeyHolder = { id: string; isAdmin: true }

// Without a server auth of its own, the Mastra platform installs its own, which turns away MCP_KEY
class McpKeyAuth extends MastraAuthProvider<KeyHolder> {
  async authenticateToken(token: string, request: MastraAuthRequest): Promise<KeyHolder | null> {
    const url = getWebRequest(request)?.url
    const fromQuery = url ? new URL(url).searchParams.get("key") : null
    return keyMatches(fromQuery ?? token) ? { id: "mcp-key", isAdmin: true } : null
  }

  authorizeUser(): boolean {
    return true
  }
}

export const mastra = new Mastra({
  mcpServers: { fuelmeter: fuelmeterServer },
  server: {
    auth: new McpKeyAuth(),
    middleware: [
      {
        path: "/api/*",
        // Some MCP clients cannot send a header, so the key also travels in the URL
        handler: async (c, next) => {
          const bearer = c.req.header("Authorization")?.replace(/^Bearer /, "")
          if (!keyMatches(c.req.query("key") ?? bearer)) {
            return new Response("Unauthorized", { status: 401 })
          }
          await next()
        },
      },
    ],
  },
})
