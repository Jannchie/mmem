import { execFile } from "node:child_process"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"

import { visiblePaths } from "./location.ts"
import { renderContext } from "./render.ts"
import { type Memory, MemoryError, Store, type StoreOptions } from "./store.ts"

export type UiOptions = StoreOptions & {
  port?: number
  /** Open the browser once listening. Default true. */
  open?: boolean
  /** Where the built pages are. Defaults to `ui/` beside this module. */
  assets?: string
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
}

/**
 * The memory manager: a local web server on 127.0.0.1. Pages are public, the JSON API is not: each call
 * needs the token printed in the URL, and a Host header naming this server, so no other web page can read
 * or change memory through the browser.
 */
export async function startUi(options: UiOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const store = Store.open(options)
  if (store === undefined) throw new MemoryError("Memory is off: no database. Run `mmem init` first.")
  const token = randomBytes(18).toString("base64url")
  const assets = options.assets ?? fileURLToPath(new URL("./ui/", import.meta.url))
  let port = 0

  const server = createServer(async (request, response) => {
    try {
      const host = request.headers.host ?? ""
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
        return send(response, 403, { error: "Bad host" })
      const url = new URL(request.url ?? "/", `http://${host}`)
      if (url.pathname.startsWith("/api/")) {
        if (!sameToken(request.headers["x-mmem-token"], token))
          return send(response, 401, { error: "Bad token" })
        const body = request.method === "POST" ? await readJson(request) : {}
        return send(response, 200, api(store, request.method ?? "GET", url, body))
      }
      return await serveFile(response, assets, url.pathname)
    } catch (error) {
      if (error instanceof MemoryError) return send(response, 409, { error: error.message })
      send(response, 500, { error: (error as Error).message })
    }
  })

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve))
  port = (server.address() as { port: number }).port
  const url = `http://127.0.0.1:${port}/#token=${token}`
  if (options.open !== false) openBrowser(url)
  return {
    url,
    close: () =>
      new Promise((resolve) =>
        server.close(() => {
          store.close()
          resolve()
        }),
      ),
  }
}

function api(store: Store, method: string, url: URL, body: Record<string, any>): unknown {
  const route = `${method} ${url.pathname}`
  const q = url.searchParams
  switch (route) {
    case "GET /api/rev":
      return { rev: store.rev(), file: store.file }
    case "GET /api/tree":
      return store.db
        .prepare(
          `SELECT path, sum(ended_at IS NULL) AS live, sum(ended_at IS NOT NULL) AS ended
           FROM memories GROUP BY path ORDER BY path`,
        )
        .all()
        .map((row) => ({ path: String(row.path), live: Number(row.live), ended: Number(row.ended) }))
    case "GET /api/memories":
      return listMemories(store, q)
    case "GET /api/memory": {
      const id = q.get("id") ?? ""
      const memory = store.get(id)
      if (memory === undefined) throw new MemoryError(`No memory [${id}].`)
      const replaced = store.db.prepare("SELECT id FROM memories WHERE ended_by = ? ORDER BY rowid").all(id)
      const events = store.db
        .prepare(
          "SELECT session, kind, at FROM memory_events WHERE memory_id = ? ORDER BY rowid DESC LIMIT 200",
        )
        .all(id)
      return {
        memory,
        replacedBy:
          memory.endedBy === undefined || memory.endedBy === "forget" ? undefined : store.get(memory.endedBy),
        replaces: replaced.map((row) => store.get(String(row.id))!),
        events,
      }
    }
    case "GET /api/preview": {
      const path = q.get("path") ?? "default"
      const space = q.get("space") ?? path.split("/")[0]!
      return { text: renderContext(store, { space, path }) }
    }
    case "GET /api/sessions":
      return store.db
        .prepare(
          `SELECT s.id, s.seen_at AS seenAt,
             sum(e.kind = 'shown') AS shown, sum(e.kind = 'recalled') AS recalled,
             sum(e.kind = 'written') AS written, sum(e.kind IN ('replaced', 'forgotten')) AS ended,
             sum(e.kind = 'notified') AS notified, min(e.at) AS firstAt
           FROM sessions s LEFT JOIN memory_events e ON e.session = s.id
           GROUP BY s.id ORDER BY s.seen_at DESC LIMIT 200`,
        )
        .all()
    case "GET /api/session":
      return store.db
        .prepare(
          `SELECT e.kind, e.at, e.memory_id AS memoryId, m.text, m.path, m.ended_at AS endedAt
           FROM memory_events e LEFT JOIN memories m ON m.id = e.memory_id
           WHERE e.session = ? ORDER BY e.rowid`,
        )
        .all(q.get("id") ?? "")
    case "GET /api/stats":
      return stats(store)
    case "POST /api/remember":
      return store.supersede([], {
        text: String(body.text ?? ""),
        path: String(body.path ?? ""),
        source: "ui",
      })
    case "POST /api/supersede":
      return store.supersede(ids(body.ids), {
        text: String(body.text ?? ""),
        path: String(body.path ?? ""),
        source: "ui",
      })
    case "POST /api/end":
      store.end(ids(body.ids))
      return { ok: true }
    case "POST /api/restore":
      store.restore(String(body.id ?? ""))
      return { ok: true }
    case "POST /api/purge":
      for (const id of ids(body.ids)) store.purge(id)
      return { ok: true }
    default:
      throw new MemoryError(`No route ${route}`)
  }
}

function listMemories(store: Store, q: URLSearchParams): Memory[] {
  const path = q.get("path") ?? ""
  const scope = q.get("scope") ?? "here"
  const ended = q.get("ended") === "1"
  const query = (q.get("q") ?? "").trim()
  const where: string[] = []
  const args: (string | number)[] = []
  if (path !== "") {
    if (scope === "below") {
      where.push("(m.path = ? OR m.path LIKE ? ESCAPE '\\')")
      args.push(path, `${path.replace(/[\\%_]/g, "\\$&")}/%`)
    } else if (scope === "visible") {
      const paths = visiblePaths({ space: path.split("/")[0]!, path })
      where.push(`m.path IN (${paths.map(() => "?").join(", ")})`)
      args.push(...paths)
    } else {
      where.push("m.path = ?")
      args.push(path)
    }
  }
  if (!ended) where.push("m.ended_at IS NULL")
  if (q.get("unused") === "1") where.push("m.recall_count = 0")
  let from = "memories m"
  let order = "m.rowid DESC"
  if (query !== "") {
    const long = query.split(/\s+/).filter((term) => [...term].length >= 3)
    if (long.length > 0) {
      from = "memories_fts JOIN memories m ON m.rowid = memories_fts.rowid"
      where.push("memories_fts MATCH ?")
      args.push(long.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR "))
      order = "bm25(memories_fts)"
    } else {
      where.push("m.text LIKE ? ESCAPE '\\'")
      args.push(`%${query.replace(/[\\%_]/g, "\\$&")}%`)
    }
  }
  const sql = `SELECT m.id FROM ${from} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT 1000`
  return store.db
    .prepare(sql)
    .all(...args)
    .map((row) => store.get(String(row.id))!)
}

function stats(store: Store) {
  const all = <T>(sql: string) => store.db.prepare(sql).all() as T[]
  return {
    totals: store.db
      .prepare(
        `SELECT sum(ended_at IS NULL) AS live, sum(ended_at IS NOT NULL) AS ended,
           sum(ended_at IS NULL AND recall_count = 0) AS neverRecalled,
           (SELECT count(*) FROM sessions) AS sessions
         FROM memories`,
      )
      .get(),
    perDay: all(
      `SELECT created_at AS day, count(*) AS written FROM memories GROUP BY created_at ORDER BY created_at DESC LIMIT 60`,
    ),
    sources: all(
      `SELECT coalesce(source, '?') AS source, count(*) AS n FROM memories GROUP BY 1 ORDER BY n DESC`,
    ),
    mostRecalled: all(
      `SELECT id, path, text, recall_count AS recallCount FROM memories
       WHERE ended_at IS NULL AND recall_count > 0 ORDER BY recall_count DESC LIMIT 10`,
    ),
  }
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new MemoryError("No memories selected.")
  return value.map(String)
}

function sameToken(header: string | string[] | undefined, token: string): boolean {
  if (typeof header !== "string") return false
  const a = Buffer.from(header)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function serveFile(response: ServerResponse, root: string, pathname: string) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "")
  if (relative.startsWith("..")) return send(response, 404, { error: "Not found" })
  const file = join(root, relative === "" ? "index.html" : relative)
  let data: Buffer
  try {
    data = await readFile(file)
  } catch {
    // Unknown paths are the single page's, so a reload on any view works.
    data = await readFile(join(root, "index.html")).catch(() =>
      Buffer.from("mmem ui is not built. Run `pnpm build`."),
    )
    response.writeHead(200, { "content-type": TYPES[".html"]!, "cache-control": "no-store" })
    return response.end(data)
  }
  response.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-store",
  })
  response.end(data)
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  })
  response.end(JSON.stringify(body ?? null))
}

async function readJson(request: IncomingMessage): Promise<Record<string, any>> {
  let data = ""
  for await (const chunk of request) {
    data += chunk
    if (data.length > 1_000_000) throw new MemoryError("Request too large.")
  }
  const value = data === "" ? {} : JSON.parse(data)
  return value !== null && typeof value === "object" ? value : {}
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]]
  execFile(command, args, () => {})
}
