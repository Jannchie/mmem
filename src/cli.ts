#!/usr/bin/env node
import { readFileSync } from "node:fs"

import { locate } from "./location.ts"
import { serve } from "./mcp.ts"
import { pendingUpdate, renderContext, renderGrouped } from "./render.ts"
import { databasePath, Store } from "./store.ts"

const version: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version

const HELP = `mmem ${version}: memory shared by your agents

  mmem init             create the database (${databasePath()})
  mmem show             print what a session starting here sees
  mmem hook             for a SessionStart hook: the memory (on resume, only what changed)
  mmem hook --turn      for a UserPromptSubmit hook: what this session has seen that changed, else nothing
  mmem mcp              run the MCP server (tools: recall, remember, forget)
  mmem export           every live memory in the space, as Markdown (--ended to include ended ones)
  mmem stats            counts per path and source, and memories never recalled
  mmem purge <id>       delete a memory for good
  mmem ui               open the memory manager in the browser (--port <n>, --no-open)

Options:
  --space <path>        the space (or MMEM_SPACE); default "default"
  --persona <name>      the persona (or MMEM_PERSONA)
  --json                hook: wrap the output as hookSpecificOutput.additionalContext
  --no-instructions     mcp: leave the memory out of the server's instructions`

async function main(argv: string[]) {
  const [command, ...rest] = argv
  const flag = (name: string) => {
    const at = rest.indexOf(name)
    return at >= 0 ? rest[at + 1] : undefined
  }
  const space = flag("--space") ?? process.env.MMEM_SPACE
  const persona = flag("--persona") ?? process.env.MMEM_PERSONA

  switch (command) {
    case "init": {
      Store.open({ create: true })!.close()
      console.log(`Memory is on: ${databasePath()}`)
      return
    }
    case "show": {
      const store = openOrSay()
      if (store === undefined) return
      console.log(renderContext(store, locate({ space, persona, cwd: process.cwd() })))
      store.close()
      return
    }
    case "hook": {
      const input = parse(await readStdin())
      const store = Store.open()
      if (store === undefined) return
      const session = typeof input.session_id === "string" ? input.session_id : undefined
      const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd()
      const event = rest.includes("--turn") ? "UserPromptSubmit" : "SessionStart"
      // A resumed session still holds what it was shown: tell it only what changed, keeping history append-only.
      // A new, cleared or compacted one has lost it and gets everything again.
      const full = event === "SessionStart" && (input.source !== "resume" || session === undefined)
      const out = full
        ? renderContext(store, locate({ space, persona, cwd }), { session })
        : session === undefined
          ? undefined
          : pendingUpdate(store, session)
      store.close()
      if (out === undefined) return
      process.stdout.write(
        rest.includes("--json")
          ? JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: out } })
          : `${out}\n`,
      )
      return
    }
    case "mcp":
      await serve({ version, space, persona, instructions: !rest.includes("--no-instructions") })
      return
    case "ui": {
      const { startUi } = await import("./ui.ts")
      const port = flag("--port")
      const ui = await startUi({
        port: port === undefined ? undefined : Number(port),
        open: !rest.includes("--no-open"),
      })
      console.log(`mmem ui: ${ui.url}\nCtrl+C to stop.`)
      return
    }
    case "export": {
      const store = openOrSay()
      if (store === undefined) return
      const root = locate({ space }).space
      const ended = rest.includes("--ended") ? "" : "AND ended_at IS NULL"
      const rows = store.db
        .prepare(`SELECT id FROM memories WHERE (path = ? OR path LIKE ?) ${ended} ORDER BY path, rowid`)
        .all(root, `${root}/%`)
      const memories = rows.map((row) => store.get(String(row.id))!)
      console.log(memories.length === 0 ? "(no memories)" : renderGrouped(memories))
      store.close()
      return
    }
    case "stats": {
      const store = openOrSay()
      if (store === undefined) return
      console.log(stats(store))
      store.close()
      return
    }
    case "purge": {
      const id = rest[0]
      const store = openOrSay()
      if (store === undefined || id === undefined) return
      console.log(store.purge(id) ? `Purged [${id}].` : `No memory [${id}].`)
      store.close()
      return
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP)
      return
    case "--version":
    case "-v":
      console.log(version)
      return
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`)
      process.exitCode = 1
  }
}

function openOrSay(): Store | undefined {
  const store = Store.open()
  if (store === undefined) console.log(`Memory is off: ${databasePath()} does not exist. Run \`mmem init\`.`)
  return store
}

function stats(store: Store): string {
  const one = (sql: string, ...args: (string | number)[]) =>
    Number(Object.values(store.db.prepare(sql).get(...args) as object)[0])
  const live = one("SELECT count(*) FROM memories WHERE ended_at IS NULL")
  const ended = one("SELECT count(*) FROM memories WHERE ended_at IS NOT NULL")
  const sessions = one("SELECT count(*) FROM sessions")
  const neverRecalled = one("SELECT count(*) FROM memories WHERE ended_at IS NULL AND recall_count = 0")
  const paths = store.db
    .prepare("SELECT path, count(*) AS n FROM memories WHERE ended_at IS NULL GROUP BY path ORDER BY n DESC")
    .all()
  const sources = store.db
    .prepare(
      "SELECT coalesce(source, '?') AS source, count(*) AS n FROM memories GROUP BY source ORDER BY n DESC",
    )
    .all()
  const top = store.db
    .prepare(
      "SELECT id, text, recall_count FROM memories WHERE ended_at IS NULL AND recall_count > 0 ORDER BY recall_count DESC LIMIT 5",
    )
    .all()
  return [
    `${live} live, ${ended} ended, ${sessions} sessions tracked, ${neverRecalled} never recalled`,
    "",
    "Paths:",
    ...paths.map((row) => `  ${String(row.n).padStart(4)}  ${row.path}`),
    "",
    "Written by:",
    ...sources.map((row) => `  ${String(row.n).padStart(4)}  ${row.source}`),
    ...(top.length === 0
      ? []
      : [
          "",
          "Most recalled:",
          ...top.map((row) => `  ${String(row.recall_count).padStart(4)}  [${row.id}] ${row.text}`),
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

await main(process.argv.slice(2))
