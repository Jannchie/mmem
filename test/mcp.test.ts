import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { serve } from "../src/mcp.ts"
import { Store } from "../src/store.ts"

/** Drives a server in-process: send a message, wait for the reply with that id. */
function client(options: Parameters<typeof serve>[0]) {
  const input = new PassThrough()
  const output = new PassThrough()
  const sent: any[] = []
  const waiting = new Map<unknown, (message: any) => void>()
  let buffer = ""
  output.on("data", (chunk) => {
    buffer += chunk
    let newline: number
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      sent.push(message)
      waiting.get(message.id)?.(message)
    }
  })
  const done = serve({ ...options, input, output })
  let next = 1
  return {
    sent,
    notify: (method: string, params?: object) =>
      input.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`),
    reply: (id: string, result: object) => input.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`),
    request(method: string, params?: object): Promise<any> {
      const id = next++
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
      })
    },
    async call(name: string, args: object, meta?: object) {
      const reply = await this.request("tools/call", { name, arguments: args, _meta: meta })
      return reply.result.content[0].text as string
    },
    close: () => {
      input.end()
      return done
    },
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "mmem-mcp-"))
  const db = join(dir, "memory.db")
  Store.open({ db, create: true })!.close()
  const repo = (name: string) => {
    const path = join(dir, name)
    mkdirSync(join(path, ".git"), { recursive: true })
    return path
  }
  return { dir, db, repo }
}

test("one server keeps projects apart by the cwd each call names", async () => {
  const { db, repo, dir } = setup()
  const a = repo("alpha")
  const b = repo("beta")
  const server = client({ db, home: dir, instructions: false })
  await server.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t" },
  })

  assert.match(await server.call("remember", { text: "alpha uses pnpm", cwd: a }), /Saved at default\/alpha/)
  assert.match(await server.call("remember", { text: "be brief", global: true, cwd: b }), /Saved at default:/)
  const fromB = await server.call("recall", { cwd: b })
  assert.match(fromB, /be brief/)
  assert.doesNotMatch(fromB, /alpha uses pnpm/)
  await server.close()
})

test("Codex's turn metadata gives the session and the workspace", async () => {
  const { db, repo, dir } = setup()
  const a = repo("alpha")
  const server = client({ db, home: dir, instructions: false })
  await server.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "codex-mcp-client" },
  })
  const meta = {
    "x-codex-turn-metadata": { session_id: "codex-1", workspaces: { [a]: { has_changes: false } } },
  }
  const saved = await server.call("remember", { text: "alpha deploys on fridays" }, meta)
  assert.match(saved, /default\/alpha/)
  assert.match(saved, /\(codex\)/)
  await server.close()

  const store = Store.open({ db })!
  const events = store.db.prepare("SELECT session, kind FROM memory_events").all()
  store.close()
  assert.deepEqual(
    events.map((e) => [e.session, e.kind]),
    [["codex-1", "written"]],
  )
})

test("a client's root becomes the default workspace", async () => {
  const { db, repo, dir } = setup()
  const a = repo("rooted")
  const server = client({ db, home: dir, instructions: false })
  await server.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: { roots: {} },
    clientInfo: { name: "t" },
  })
  server.notify("notifications/initialized")
  await new Promise((resolve) => setTimeout(resolve, 20))
  const ask = server.sent.find((message) => message.method === "roots/list")
  assert.ok(ask)
  server.reply(ask.id, { roots: [{ uri: pathToFileURL(a).href }] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.match(await server.call("remember", { text: "rooted fact" }), /default\/rooted/)
  await server.close()
})

test("instructions carry the memory, and a later tool call carries what changed", async () => {
  const { db, repo, dir } = setup()
  const a = repo("alpha")
  const seed = Store.open({ db })!
  const { locate } = await import("../src/location.ts")
  const old = seed.remember(locate({ cwd: a }), { text: "build with make" }).memory
  seed.close()

  const server = client({ db, home: dir, cwd: a })
  const init = await server.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t" },
  })
  assert.match(init.result.instructions, /build with make/)

  // Another agent replaces it while this session runs.
  const other = Store.open({ db })!
  other.remember(locate({ cwd: a }), { text: "build with just", replaces: old.id })
  other.close()

  const reply = await server.call("recall", { query: "nothing-matches-this" })
  assert.match(reply, /mmem-update/)
  assert.match(reply, /build with just/)
  assert.doesNotMatch(await server.call("recall", { query: "nothing-matches-this" }), /mmem-update/)
  await server.close()
})

test("the persona and space are fixed by the host, not the model", async () => {
  const { db, dir } = setup()
  const server = client({ db, home: dir, space: "tavern", persona: "小雪", instructions: false })
  await server.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t" },
  })
  assert.match(await server.call("remember", { text: "用户喜欢猫" }), /Saved at tavern\/小雪/)
  await server.close()
})
