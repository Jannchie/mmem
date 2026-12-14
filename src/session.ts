import { text } from "./host.ts"
import { type Location } from "./location.ts"
import { renderChanges, renderContext, renderGrouped, renderMemory } from "./render.ts"
import { MemoryError, type Store } from "./store.ts"

/** The tools a model is given, described the way MCP describes tools. `Session.call` runs them. */
export const TOOLS = [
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
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
]

/**
 * One conversation's memory, and all a host needs once the database is open: text to put in front of the
 * model, and the model's tool calls. Everything the model is given here is recorded for the session, which
 * is how it can later be told that something it saw has changed.
 */
export class Session {
  /** The host's id for the conversation. A hook and a server of one conversation must use the same. */
  readonly id: string
  readonly location: Location
  private readonly store: Store
  private readonly source: string | undefined

  constructor(store: Store, options: { id: string; location: Location; source?: string }) {
    this.store = store
    this.id = options.id
    this.location = options.location
    this.source = options.source
  }

  /**
   * How to use the memory and everything the session sees, for the model's context. At the start, and
   * again whenever the context was lost: after a clear or a compaction.
   */
  start(note?: string): string {
    return renderContext(this.location, this.store.startSession(this.id, this.location), note)
  }

  /**
   * The notice to append before the next model turn, or `undefined` when nothing the session has seen
   * changed. A resumed session needs only this: it still holds what it was shown.
   */
  update(): string | undefined {
    const changes = this.store.changesSince(this.id)
    return changes === undefined ? undefined : renderChanges(changes)
  }

  /** Whether mmem has a record of this conversation: it was started or given a memory, and not pruned. */
  get known(): boolean {
    return this.store.knows(this.id)
  }

  /**
   * What to tell the model before a turn, and which kind it is: everything when the host says the model
   * no longer holds it (`fresh`: a new, cleared or compacted context) or mmem has no record of the
   * conversation; otherwise only what changed, or `undefined` when nothing did.
   */
  brief(
    options: { fresh?: boolean; note?: string } = {},
  ): { kind: "briefing" | "changes"; text: string } | undefined {
    if (options.fresh === true || !this.known) return { kind: "briefing", text: this.start(options.note) }
    const text = this.update()
    return text === undefined ? undefined : { kind: "changes", text }
  }

  /** For a resumed conversation: `brief()`'s text. */
  resume(note?: string): string | undefined {
    return this.brief({ note })?.text
  }

  /**
   * Runs one of `TOOLS` for the model and answers in text. A pending notice comes first, also before a
   * refusal, so the model never acts on what has ended unawares. A host that delivers notices itself
   * before every turn passes `notices: false`, so they reach the model one way only.
   */
  call(
    name: string,
    args: Record<string, unknown> = {},
    options: { notices?: boolean } = {},
  ): { text: string; isError: boolean } {
    const update = options.notices === false ? undefined : this.update()
    const prefix = update === undefined ? "" : `${update}\n\n`
    try {
      return { text: `${prefix}${this.run(name, args)}`, isError: false }
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error
      return { text: `${prefix}${error.message}`, isError: true }
    }
  }

  private run(name: string, args: Record<string, unknown>): string {
    const { store, location, id: session, source } = this
    if (name === "recall") {
      const memories = store.recall(location, {
        query: text(args.query),
        ended: args.ended === true,
        session,
      })
      return memories.length === 0 ? "No memories found." : renderGrouped(memories)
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
      return lines.join("\n")
    }
    if (name === "forget") {
      const [memory] = store.forget([String(args.id ?? "")], { location, session })
      return `Forgot [${memory!.id}] ${memory!.text}`
    }
    throw new MemoryError(`Unknown tool: ${name}`)
  }
}
