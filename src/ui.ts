import { execFile } from "node:child_process"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"

import { locationAt, visiblePaths } from "./location.ts"
import { renderContext } from "./render.ts"
import { MemoryError, Store, type StoreOptions } from "./store.ts"
import { isNewer, latestVersion, version } from "./update.ts"

export type UiOptions = StoreOptions & {
  port?: number
  /** Open the browser once listening. Default true. */
  open?: boolean
}

const ASSETS = fileURLToPath(new URL("./ui/", import.meta.url))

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
 * or change memory through the browser. Every API response carries the database revision in `x-mmem-rev`.
 */
export async function startUi(options: UiOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const store = Store.open(options)
  if (store === undefined) throw new MemoryError("Memory is off: no database. Run `mmem init` first.")
  const token = randomBytes(18).toString("base64url")
  // Asked once per run, in the background: the page shows a notice when a newer release is out.
  let latest: string | undefined
  void latestVersion().then((found) => (latest = found))
  let port = 0

  const server = createServer(async (request, response) => {
    try {
      const host = request.headers.host ?? ""
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
        return send(response, 403, { error: "Bad host" })
      const url = new URL(request.url ?? "/", `http://${host}`)
      if (!url.pathname.startsWith("/api/")) return await serveFile(response, url.pathname)
      if (!sameToken(request.headers["x-mmem-token"], token))
        return send(response, 401, { error: "Bad token" })
      const body = request.method === "POST" ? await readJson(request) : {}
      const result = api(store, `${request.method} ${url.pathname}`, url.searchParams, body, latest)
      send(response, 200, result, store.rev())
    } catch (error) {
      send(response, error instanceof MemoryError ? 409 : 500, { error: (error as Error).message })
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

function api(
  store: Store,
  route: string,
  q: URLSearchParams,
  body: Record<string, any>,
  latest: string | undefined,
): unknown {
  switch (route) {
    case "GET /api/version":
      return { version, newer: latest !== undefined && isNewer(latest, version) ? latest : undefined }
    case "GET /api/rev":
      return { file: store.file }
    case "GET /api/tree":
      return store.tree()
    case "GET /api/memories": {
      const path = q.get("path") || undefined
      const scope = q.get("scope")
      return store.list({
        below: path !== undefined && scope === "below" ? path : undefined,
        paths:
          path === undefined || scope === "below"
            ? undefined
            : scope === "visible"
              ? visiblePaths(locationAt(path))
              : [path],
        query: q.get("q") ?? undefined,
        ended: q.get("ended") === "1",
        unused: q.get("unused") === "1",
      })
    }
    case "GET /api/memory":
      return store.history(q.get("id") ?? "")
    case "GET /api/preview": {
      const location = locationAt(q.get("path") ?? "")
      return { text: renderContext(location, store.visible(location), undefined, store.elsewhere(location)) }
    }
    case "GET /api/sessions":
      return store.sessions()
    case "GET /api/session":
      return store.sessionEvents(q.get("id") ?? "")
    case "GET /api/stats":
      return store.stats()
    case "POST /api/supersede":
      return store.supersede(Array.isArray(body.ids) ? body.ids.map(String) : [], {
        text: String(body.text ?? ""),
        path: String(body.path ?? ""),
        source: "ui",
      })
    case "POST /api/move":
      return store.move(ids(body.ids), String(body.path ?? ""), "ui")
    case "POST /api/forget":
      return store.forget(ids(body.ids))
    case "POST /api/restore":
      return store.restore(String(body.id ?? ""))
    case "POST /api/purge":
      return store.purge(ids(body.ids))
    default:
      throw new MemoryError(`No route ${route}`)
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

async function serveFile(response: ServerResponse, pathname: string) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "")
  if (relative.startsWith("..")) return send(response, 404, { error: "Not found" })
  const file = join(ASSETS, relative === "" ? "index.html" : relative)
  let data: Buffer
  try {
    data = await readFile(file)
  } catch {
    // Unknown paths are the single page's, so a reload on any view works.
    data = await readFile(join(ASSETS, "index.html")).catch(() =>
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

function send(response: ServerResponse, status: number, body: unknown, rev?: number) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(rev === undefined ? {} : { "x-mmem-rev": String(rev) }),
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
