import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Store } from "../src/store.ts"

/** A fresh directory with an empty memory database, and a way to make git repositories in it. */
export function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "mmem-"))
  const db = join(dir, "memory.db")
  Store.open({ db, create: true })!.close()
  const repo = (name: string) => {
    const path = join(dir, name)
    mkdirSync(join(path, ".git"), { recursive: true })
    return path
  }
  return { dir, db, repo }
}
