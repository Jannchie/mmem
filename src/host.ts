/**
 * What each agent host tells mmem about a session, in one place. A hook and the MCP server of the same
 * session must arrive at the same session id, or updates cannot be matched to what the session saw:
 * Claude Code passes it to hooks as `session_id` and to MCP servers as `CLAUDE_CODE_SESSION_ID`; Codex
 * passes it to hooks as `session_id` and with every tool call in `_meta`.
 */

export type HookInput = {
  session?: string
  cwd?: string
  /** A resumed session still holds what it was shown at start. */
  resumed: boolean
}

/** A SessionStart or UserPromptSubmit hook's stdin, as Claude Code and Codex send it. */
export function fromHook(input: Record<string, unknown>): HookInput {
  return { session: text(input.session_id), cwd: text(input.cwd), resumed: input.source === "resume" }
}

/** The session a whole process belongs to, when the host that started it says so in its environment. */
export function processSession(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CLAUDE_CODE_SESSION_ID ?? env.MMEM_SESSION
}

/** The session and workspace of one tool call, from its `_meta`. */
export function fromToolCall(meta: Record<string, any> = {}): { session?: string; cwd?: string } {
  const codex = meta["x-codex-turn-metadata"]
  const workspaces = codex?.workspaces
  return {
    session: text(meta.sessionId) ?? text(codex?.session_id),
    cwd: workspaces !== null && typeof workspaces === "object" ? Object.keys(workspaces)[0] : undefined,
  }
}

/** A short name for who wrote a memory, from the MCP client's name. */
export function sourceName(client: unknown): string {
  if (client === "codex-mcp-client") return "codex"
  return text(client) ?? "mcp"
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}
