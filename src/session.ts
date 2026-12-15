import { text } from "./host.ts"
import { type Location } from "./location.ts"
import { renderChanges, renderContext, renderGrouped, renderMemory, renderWhole } from "./render.ts"
import { MemoryError, type Store } from "./store.ts"
import { listed } from "./title.ts"

export { TOOLS } from "./tools.ts"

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
  private readonly mapChars: number | undefined

  constructor(
    store: Store,
    options: {
      id: string
      location: Location
      source?: string
      /** Characters the map of other paths may take in this session's briefings. Default: the store's. */
      mapChars?: number
    },
  ) {
    this.store = store
    this.id = options.id
    this.location = options.location
    this.source = options.source
    this.mapChars = options.mapChars
  }

  /**
   * How to use the memory, the titles of everything the session sees, and a map of the rest of its space,
   * for the model's context. At the start, and again whenever the context was lost: after a clear or a
   * compaction.
   */
  start(note?: string): string {
    const briefing = this.store.startSession(this.id, this.location, { mapChars: this.mapChars })
    return renderContext(this.location, briefing, note)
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
    if (name === "recall") return this.recall(args)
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
        lines.push(`It replaces [${result.replaced.id}] ${listed(result.replaced.text)}`)
      if (result.similar.length > 0)
        lines.push(
          "",
          "Similar memories. Replace or forget one of yours that this makes outdated; one on another path saying the same means the point holds beyond here, and belongs in a memory saved with global.",
          ...result.similar.map((memory) => `- ${memory.path}: ${renderMemory(memory)}`),
        )
      return lines.join("\n")
    }
    if (name === "forget") {
      const [memory] = store.forget([String(args.id ?? "")], { location, session })
      return `Forgot [${memory!.id}] ${listed(memory!.text)}`
    }
    throw new MemoryError(`Unknown tool: ${name}`)
  }

  /** One memory in full by `id`; a search of the space by `query`; otherwise a page of titles. */
  private recall(args: Record<string, unknown>): string {
    const { store, location, id: session } = this
    const path = text(args.path)
    const ended = args.ended === true
    const id = text(args.id)
    if (id !== undefined) return renderWhole(store.read(location, id, session))

    const query = text(args.query)
    if (query !== undefined) {
      const { memories, terms, scope } = store.search(location, { query, path, ended, session })
      if (memories.length > 0) return renderGrouped(memories)
      const where = scope === location.space ? `all of ${scope}` : `${scope} and below`
      const wider = scope === location.space ? "" : " Leave out path to search the whole space."
      return `No memories hold any of: ${terms.join(", ")} (searched ${where}). Try other words for it, in each language it may be written in.${wider}`
    }

    const { memories, next } = store.page(location, { path, ended, cursor: text(args.cursor), session })
    if (memories.length === 0) return "No memories found."
    return `${renderGrouped(memories)}${next === undefined ? "" : `\n\nnext: ${next}`}`
  }
}
