import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

const PACKAGE = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string
  version: string
}

/** The running version. */
export const version = PACKAGE.version

/** The version npm calls latest, or `undefined` when the registry cannot be reached in time. */
export async function latestVersion(timeoutMs = 3000): Promise<string | undefined> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${PACKAGE.name.replace("/", "%2f")}/latest`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return undefined
    return ((await response.json()) as { version?: string }).version
  } catch {
    return undefined
  }
}

/** Whether `latest` is a later release than `current`; prereleases never count as later. */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => v.split("-")[0]!.split(".").map(Number)
  if (latest.includes("-")) return false
  const [a, b] = [parse(latest), parse(current)]
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return current.includes("-")
}

/**
 * The command that installed this copy globally, told by where it lives, or `undefined` when it is not a
 * global install (a project dependency, a checkout) and updating it is someone else's business.
 */
export function installCommand(path = fileURLToPath(import.meta.url)): string | undefined {
  const where = normal(realpathSync(path))
  const name = `${PACKAGE.name}@latest`
  if (where.includes("/.bun/install/global/")) return `bun add -g ${name}`
  if (where.includes("/pnpm/global/") || where.includes("/pnpm-global/")) return `pnpm add -g ${name}`
  if (where.includes("/.yarn/") || where.includes("/yarn/global/")) return `yarn global add ${name}`
  // npm's prefix may itself be a link (nvm for Windows), so compare where both really are.
  const prefix = spawnSync("npm prefix -g", { encoding: "utf8", shell: true }).stdout?.trim()
  if (prefix && existsSync(prefix) && where.startsWith(`${normal(realpathSync(prefix))}/`))
    return `npm i -g ${name}`
  return undefined
}

/** `mmem update`: installs the latest release with whatever installed this one. */
export async function update(options: { check?: boolean } = {}): Promise<number> {
  const latest = await latestVersion()
  if (latest === undefined) {
    console.error("Could not reach the npm registry.")
    return 1
  }
  if (!isNewer(latest, version)) {
    console.log(`mmem ${version} is the latest.`)
    return 0
  }
  const command = installCommand()
  if (options.check === true || command === undefined) {
    console.log(`mmem ${latest} is out (this is ${version}).`)
    console.log(
      command === undefined
        ? `This copy is not a global install; update it where it was installed, or run: npm i -g ${PACKAGE.name}@latest`
        : `Run \`mmem update\` or: ${command}`,
    )
    return 0
  }
  console.log(`Updating mmem ${version} → ${latest}: ${command}`)
  const result = spawnSync(command, { stdio: "inherit", shell: true })
  if (result.status !== 0) return result.status ?? 1
  console.log("Done. Running agents keep the old version until their next session.")
  return 0
}

function normal(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase()
}
