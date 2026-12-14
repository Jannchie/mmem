import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { dirname, resolve } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

import { fromToolCall, processSession, sourceName, text } from "./host.ts"
import { type Location, locate } from "./location.ts"
import { pendingUpdate, renderContext, renderGrouped, renderMemory } from "./render.ts"
import { MemoryError, Store, type StoreOptions } from "./store.ts"

export type ServeOptions = StoreOptions & {
  /** The space every call is confined to. Defaults to `MMEM_SPACE`, then `default`. */
  space?: string
  /** The persona every call speaks as. Defaults to `MMEM_PERSONA`. */
  persona?: string
  /** The workspace calls default to. Defaults to `MMEM_CWD`. */
  cwd?: string
  /** Put the memory in the server's `instructions`, for hosts that show them to the model. Default true. */
  instructions?: boolean
  version?: string
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

const CWD = {
  type: "string",
  description:
    "Absolute path of the directory you are working in, when you know it: it selects which project's memories apply.",
}

const TOOLS = [
  {
    name: "recall",
    title: "Recall",
    description:
      "Search long-term memory for where you are. Without a query, list every memory you can see. Pass ended: true to include memories that were replaced or forgotten.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for. Leave out to list everything." },
        ended: { type: "boolean", description: "Include ended memories, to see how something used to be." },
        cwd: CWD,
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "remember",
    title: "Remember",
    description:
      "Save a memory for later sessions and other agents. Set replaces to the id of a memory this one makes outdated.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "One point, written so it makes sense on its own later." },
        global: {
          type: "boolean",
          description:
            "True when it holds everywhere in this space, not only in the current project or persona.",
        },
        replaces: { type: "string", description: "Id of the memory this one supersedes." },
        cwd: CWD,
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "forget",
    title: "Forget",
    description: "End a memory that is wrong or that the user asked you to forget.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Id of the memory, as shown in brackets." },
        cwd: CWD,
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
]

const NO_WORKSPACE =
  "No project directory is known yet: pass your working directory as `cwd` to the mmem tools to see and save that project's memories."

type Message = {
  jsonrpc: "2.0"
  id?: string | number | null
  method?: string
  params?: any
  result?: any
}

/**
 * A Model Context Protocol server over stdio: newline-delimited JSON-RPC, three tools.
 *
 * One process may serve many sessions and projects. A call's session is the host's session id when the
 * host passes one (see host.ts); its workspace is the call's `cwd`, the host's workspace in `_meta`,
 * `MMEM_CWD`, the client's first root, or the server's own directory when that looks like a project.
 */
export function serve(options: ServeOptions = {}): Promise<void> {
  const space = options.space ?? process.env.MMEM_SPACE
  const persona = options.persona ?? process.env.MMEM_PERSONA
  const configuredCwd = options.cwd ?? process.env.MMEM_CWD
  const ownCwd = looksLikeProject(process.cwd(), options.home ?? homedir()) ? process.cwd() : undefined
  const ownSession = processSession() ?? `mcp-${randomUUID()}`
  let rootCwd: string | undefined
  let clientHasRoots = false
  let source = "mcp"
  let store: Store | undefined

  const open = () => (store ??= Store.open(options))
  const output = options.output ?? process.stdout
  const send = (message: object) => output.write(`${JSON.stringify(message)}\n`)
  const lines = createInterface({ input: options.input ?? process.stdin, crlfDelay: Infinity })

  const handle = (request: Message): object | undefined => {
    switch (request.method) {
      case "initialize": {
        clientHasRoots = request.params?.capabilities?.roots !== undefined
        source = sourceName(request.params?.clientInfo?.name)
        const asked = request.params?.protocolVersion
        const result: Record<string, unknown> = {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "mmem", version: options.version ?? "0.0.0" },
        }
        const memory = open()
        if (options.instructions !== false && memory !== undefined) {
          const cwd = configuredCwd ?? ownCwd
          const location = locate({ space, persona, cwd })
          result.instructions = renderContext(
            location,
            memory.startSession(ownSession, location),
            cwd === undefined ? NO_WORKSPACE : undefined,
          )
        }
        return result
      }
      case "ping":
        return {}
      case "tools/list":
        return { tools: TOOLS }
      case "tools/call": {
        const args = request.params?.arguments ?? {}
        const call = fromToolCall(request.params?._meta)
        const argCwd = text(args.cwd)
        const cwd = (argCwd && resolve(argCwd)) ?? call.cwd ?? configuredCwd ?? rootCwd ?? ownCwd
        const memory = open()
        if (memory === undefined)
          return toolResult("Memory is off: no database. Run `mmem init` to turn it on.", true)
        const location = locate({ space, persona, cwd })
        return callTool(memory, request.params?.name, args, location, call.session ?? ownSession, source)
      }
      default:
        return undefined
    }
  }

  lines.on("line", (line) => {
    if (line.trim() === "") return
    let message: Message
    try {
      message = JSON.parse(line)
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    if (message.method === undefined) {
      // A reply to our roots/list: the first local directory becomes the default workspace.
      if (message.id === ROOTS) {
        const uri = message.result?.roots?.find((root: { uri?: string }) =>
          root.uri?.startsWith("file:"),
        )?.uri
        if (uri !== undefined) rootCwd = fileURLToPath(uri)
      }
      return
    }
    if (message.id === undefined || message.id === null) {
      const rootsChanged =
        message.method === "notifications/initialized" ||
        message.method === "notifications/roots/list_changed"
      if (clientHasRoots && rootsChanged) send({ jsonrpc: "2.0", id: ROOTS, method: "roots/list" })
      return
    }
    try {
      const result = handle(message)
      send(
        result === undefined
          ? {
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32601, message: `Method not found: ${message.method}` },
            }
          : { jsonrpc: "2.0", id: message.id, result },
      )
    } catch (error) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: (error as Error).message } })
    }
  })
  return new Promise((done) =>
    lines.on("close", () => {
      store?.close()
      done()
    }),
  )
}

const ROOTS = "mmem-roots"

function callTool(
  store: Store,
  name: string,
  args: Record<string, unknown>,
  location: Location,
  session: string,
  source: string,
): object {
  try {
    // Anything this session saw that has since ended comes first, so the model never acts on it unawares.
    const update = pendingUpdate(store, session)
    const prefix = update === undefined ? "" : `${update}\n\n`
    if (name === "recall") {
      const memories = store.recall(location, {
        query: text(args.query),
        ended: args.ended === true,
        session,
      })
      return toolResult(`${prefix}${memories.length === 0 ? "No memories found." : renderGrouped(memories)}`)
    }
    if (name === "remember") {
      const result = store.remember(location, {
        text: String(args.text ?? ""),
        global: args.global === true,
        replaces: text(args.replaces),
        session,
        source,
      })
      const lines = [
        `${result.duplicate ? "Already remembered" : `Saved at ${result.memory.path}`}: ${renderMemory(result.memory)}`,
      ]
      if (result.replaced !== undefined)
        lines.push(`It replaces [${result.replaced.id}] ${result.replaced.text}`)
      if (result.similar.length > 0)
        lines.push(
          "",
          "Similar memories; replace or forget any this one makes outdated:",
          ...result.similar.map((memory) => `- ${renderMemory(memory)}`),
        )
      return toolResult(`${prefix}${lines.join("\n")}`)
    }
    if (name === "forget") {
      const [memory] = store.forget([String(args.id ?? "")], { location, session })
      return toolResult(`${prefix}Forgot [${memory!.id}] ${memory!.text}`)
    }
    return toolResult(`Unknown tool: ${name}`, true)
  } catch (error) {
    if (!(error instanceof MemoryError)) throw error
    return toolResult(error.message, true)
  }
}

function toolResult(body: string, isError = false): object {
  return isError
    ? { content: [{ type: "text", text: body }], isError }
    : { content: [{ type: "text", text: body }] }
}

/** A host that starts its servers in the home directory or at a drive root has not said where it works. */
function looksLikeProject(dir: string, home: string): boolean {
  const full = resolve(dir)
  return full.toLowerCase() !== resolve(home).toLowerCase() && dirname(full) !== full
}
