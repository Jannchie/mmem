#!/usr/bin/env node
import { version } from "./update.ts"
import { parseArgs } from "node:util"

import { fromHook, processSession } from "./host.ts"
import { locate } from "./location.ts"
import { renderChanges, renderContext, renderExport, renderSearch } from "./render.ts"
import { Session } from "./session.ts"
import { databasePath, Store } from "./store.ts"
import { listed } from "./title.ts"

const HELP = `mmem: memory shared by your agents

  mmem init             create the database
  mmem show             print what a session starting here is given
  mmem search <words>   search the space as recall does (--path <p> to narrow, --ended)
  mmem hook             for a SessionStart hook: the memory (on resume, only what changed)
  mmem hook --turn      for a UserPromptSubmit hook: what this session has seen that changed, else nothing
  mmem mcp              run the MCP server (tools: recall, remember, forget)
  mmem ui               open the memory manager in the browser (--port <n>, --no-open)
  mmem export           every live memory in the space, whole, as Markdown (--ended for ended ones too)
  mmem stats            counts per path and writer, most recalled
  mmem purge <id>...    delete memories for good
  mmem update           install the latest release (--check to only look)
  mmem import [claude|codex]
                        bring in Claude Code and Codex memories (--dry-run to only list)

Options:
  --space <path>        the space (or MMEM_SPACE); default "default"
  --persona <name>      the persona (or MMEM_PERSONA)
  --json                hook: wrap the output as hookSpecificOutput.additionalContext
  --no-instructions     mcp: leave the memory out of the server's instructions

Database: MMEM_DB, default ~/.mmem/memory.db
Room for what a session is given at its start: MMEM_CHARS characters, default 9500;
of those at most MMEM_MAP_CHARS for the map of other paths, default all that is left`

let parsed
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      space: { type: "string" },
      persona: { type: "string" },
      turn: { type: "boolean" },
      json: { type: "boolean" },
      "no-instructions": { type: "boolean" },
      "no-open": { type: "boolean" },
      port: { type: "string" },
      ended: { type: "boolean" },
      "dry-run": { type: "boolean" },
      check: { type: "boolean" },
      path: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  })
} catch (error) {
  console.error(`${(error as Error).message}\n\n${HELP}`)
  process.exit(1)
}
const { values: flags, positionals } = parsed
const [command, ...rest] = positionals
// Where a session stands is the host's to say: as a command, mmem takes it from flags and the
// environment here; as a library, only from arguments.
const space = flags.space ?? process.env.MMEM_SPACE
const persona = flags.persona ?? process.env.MMEM_PERSONA

/** Runs with the database open, or says memory is off. */
function withStore(run: (store: Store) => void) {
  const store = Store.open()
  if (store === undefined)
    return console.log(`Memory is off: ${databasePath()} does not exist. Run \`mmem init\`.`)
  try {
    run(store)
  } finally {
    store.close()
  }
}

if (flags.version) console.log(version)
else if (flags.help || command === undefined || command === "help") console.log(HELP)
else
  switch (command) {
    case "init":
      Store.open({ create: true })!.close()
      console.log(`Memory is on: ${databasePath()}`)
      break
    case "show":
      withStore((store) => {
        const location = locate({ space, persona, cwd: process.cwd() })
        console.log(renderContext(location, store.briefing(location)))
      })
      break
    case "search":
      withStore((store) => {
        const query = rest.join(" ")
        const location = locate({ space, persona, cwd: process.cwd() })
        if (query.trim() === "") {
          console.error("Search for what? mmem search <words> [--path <path>] [--ended]")
          process.exitCode = 1
          return
        }
        const found = store.search(location, { query, path: flags.path, ended: flags.ended })
        console.log(renderSearch(found, location.space))
      })
      break
    case "hook":
      await hook()
      break
    case "mcp": {
      const { serve } = await import("./mcp.ts")
      await serve({
        version,
        space,
        persona,
        // For a host that starts its servers somewhere else than where it works.
        cwd: process.env.MMEM_CWD,
        session: processSession(),
        instructions: !flags["no-instructions"],
      })
      break
    }
    case "ui": {
      const { startUi } = await import("./ui.ts")
      const port = flags.port === undefined ? undefined : Number(flags.port)
      const ui = await startUi({ port, open: !flags["no-open"] })
      console.log(`mmem ui: ${ui.url}\nCtrl+C to stop.`)
      break
    }
    case "export":
      withStore((store) => {
        const below = locate({ space }).space
        const memories = store.list({ below, ended: flags.ended, limit: Number.MAX_SAFE_INTEGER })
        console.log(memories.length === 0 ? "(no memories)" : renderExport(memories))
      })
      break
    case "stats":
      withStore((store) => console.log(formatStats(store.stats(5))))
      break
    case "purge":
      withStore((store) => {
        if (rest.length === 0) {
          console.error("Purge what? mmem purge <id>...")
          process.exitCode = 1
          return
        }
        const purged = store.purge(rest)
        if (purged.length > 0) console.log(`Purged ${purged.map((id) => `[${id}]`).join(" ")}.`)
        if (purged.length < rest.length) {
          console.error(`${rest.length - purged.length} of ${rest.length} ids name no memory.`)
          process.exitCode = 1
        }
      })
      break
    case "update": {
      const { update } = await import("./update.ts")
      process.exitCode = await update({ check: flags.check })
      break
    }
    case "import":
      await importCommand()
      break
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`)
      process.exitCode = 1
  }

async function hook() {
  const input = fromHook(parse(await readStdin()))
  const store = Store.open()
  if (store === undefined) return
  const event = flags.turn ? "UserPromptSubmit" : "SessionStart"
  let out: string | undefined
  try {
    if (flags.turn) {
      // Run before every turn, and what changed is the same wherever the session stands: the location is
      // not worked out. Run by hand there is nobody to tell.
      const changes = input.session === undefined ? undefined : store.changesSince(input.session)
      if (changes !== undefined) out = renderChanges(changes)
    } else {
      const location = locate({ space, persona, cwd: input.cwd ?? process.cwd() })
      if (input.session === undefined) {
        // Run by hand: nobody to keep track of, so the same as `mmem show`.
        out = renderContext(location, store.briefing(location))
      } else {
        const session = new Session(store, { id: input.session, location })
        // A resumed session still holds what it was shown: tell it only what changed, keeping history
        // append-only. A new, cleared or compacted one has lost it and gets everything again.
        out = input.resumed ? session.resume() : session.start()
      }
    }
  } finally {
    store.close()
  }
  if (out === undefined) return
  process.stdout.write(
    flags.json
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: out } })
      : `${out}\n`,
  )
}

async function importCommand() {
  const { findClaude, findCodex, importFound } = await import("./import.ts")
  const from = rest[0] ?? "all"
  if (!["all", "claude", "codex"].includes(from)) {
    console.error(`Import from claude, codex, or both (no argument), not ${from}.`)
    process.exitCode = 1
    return
  }
  const options = { space }
  const found = [
    ...(from === "codex" ? [] : findClaude(options)),
    ...(from === "claude" ? [] : findCodex(options)),
  ]
  const byPath = (items: typeof found) =>
    [...Map.groupBy(items, (item) => item.path)].map(
      ([path, group]) => `  ${String(group.length).padStart(4)}  ${path}`,
    )
  if (found.length === 0) return console.log("Nothing to import.")
  if (flags["dry-run"])
    return console.log([`Would import ${found.length} memories:`, ...byPath(found)].join("\n"))
  withStore((store) => {
    const { added, skipped } = importFound(store, found)
    console.log(
      [`Imported ${added.length}, skipped ${skipped.length} already there.`, ...byPath(added)].join("\n"),
    )
  })
}

function formatStats(stats: ReturnType<Store["stats"]>): string {
  const { totals } = stats
  const row = (n: number, label: string) => `  ${String(n).padStart(4)}  ${label}`
  return [
    `${totals.live} live, ${totals.ended} ended, ${totals.sessions} sessions tracked, ${totals.neverRecalled} never recalled`,
    "",
    "Paths:",
    ...stats.paths.filter((path) => path.live > 0).map((path) => row(path.live, path.path)),
    "",
    "Written by:",
    ...stats.sources.map((source) => row(source.n, source.source)),
    ...(stats.mostRecalled.length === 0
      ? []
      : [
          "",
          "Most recalled:",
          ...stats.mostRecalled.map((m) => row(m.recallCount, `[${m.id}] ${listed(m.text)}`)),
        ]),
  ].join("\n")
}

function parse(input: string): Record<string, unknown> {
  try {
    const value = JSON.parse(input)
    return value !== null && typeof value === "object" ? value : {}
  } catch {
    return {}
  }
}

/** Whatever the hook runner pipes in; nothing when run by hand, and never more than a second's wait. */
function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("")
  return new Promise((done) => {
    let data = ""
    const finish = () => {
      clearTimeout(timer)
      process.stdin.pause()
      done(data)
    }
    const timer = setTimeout(finish, 1000)
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => (data += chunk))
    process.stdin.on("end", finish)
    process.stdin.on("error", finish)
  })
}
