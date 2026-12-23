# mmem

<p>
  <a href="https://harl.jannchie.com/u/jannchie?project=mmem"><img src="https://harl.jannchie.com/badge/jannchie/tokens.svg?project=mmem&amp;range=all" alt="Harness Tokens"></a>
  <a href="https://harl.jannchie.com/u/jannchie?project=mmem"><img src="https://harl.jannchie.com/badge/jannchie/cost.svg?project=mmem&amp;range=all" alt="Harness Cost"></a>
  <a href="https://harl.jannchie.com/u/jannchie?project=mmem"><img src="https://harl.jannchie.com/badge/jannchie/hours.svg?project=mmem&amp;range=all" alt="Harness Time"></a>
</p>

Minimal memory shared by your agents. Claude Code, Codex and your own harnesses read and write one SQLite
database; the model decides what is worth remembering, and each session is told when something it saw
has changed.

```sh
npm i -g @jannchie/mmem
mmem init        # creates ~/.mmem/memory.db; memory is on while it exists
mmem ui          # browse, search, edit, merge and audit memories in the browser
```

Requires Node 22.16 or later.

## What the model gets

- At session start, the title of every memory for where it is (the space root, then its project or
  persona), and a map of the rest of the space: each other path with a few of its titles.
- Three tools: `recall` (search the whole space, open one memory by id, or list a path), `remember` (with
  `replaces` to supersede), `forget`. `@jannchie/mmem/tools` exports their descriptions alone, safe in a
  browser.
- Later, only if a memory it has seen was replaced or forgotten, a short `<mmem-update>` notice appended
  before its next turn. Nothing already in its context is rewritten, so the prompt cache holds.

A memory's first line is its title: one sentence that stands on its own, with the words someone will
search for. Lists and searches show titles; the lines after it are read when the model opens the memory.
What a session is given at its start takes at most 9,500 characters (`MMEM_CHARS`), because agents cut longer
hook output: its own titles first, then the map in the room left (`MMEM_MAP_CHARS`, or `mapChars` on a
`Session`, limits the map further; 0 for none).

## Claude Code

Hooks inject the memory and the updates; the MCP server provides the tools.

```sh
claude mcp add --scope user mmem -- mmem mcp --no-instructions
```

`~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "mmem hook --json" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "mmem hook --turn --json" }] }]
  }
}
```

Without hooks, `mmem mcp` alone also works: the memory goes in the server instructions. Claude Code cuts
those at 4,096 characters, so give the server `MMEM_CHARS=4000`.

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.mmem]
command = "mmem"
args = ["mcp", "--no-instructions"]
```

`~/.codex/hooks.json`: the same two hooks as above, with `"additionalContextLimit": 0` beside `command` in
the first. Codex otherwise cuts hook output at about 2,500 tokens; mmem keeps to its own limit. Codex passes
its session and workspace with every tool call, so one server keeps projects apart.

## Spaces, personas, projects

Memories live at paths. The host fixes the space (`MMEM_SPACE` or `--space`, default `default`) and
optionally a persona (`MMEM_PERSONA` or `--persona`); the project comes from the working directory's git
root. A session is given its own path and the ones above it, and writes there; the rest of its space it
can search and read, but not change. It never reads another space:

```
default                    given to every session in the space
default/mmem               given in the mmem repo; found by a search from anywhere in default
tavern/小雪                 a companion app's persona, in a space of its own
```

The project is the directory's name, so two directories of the same name share their memories. The home
directory is no project, nor is a drive or file system root: a session there stands at the space root.

## As a library

A `Session` is one conversation's memory: it gives you the text to put in front of the model and runs
the model's tool calls, and keeps track of what the model has seen.

```ts
import { locate, Session, Store, TOOLS } from "@jannchie/mmem"

const store = Store.open()! // undefined while memory is off
const memory = new Session(store, {
  id: conversationId, // yours, the same for as long as the conversation lives
  location: locate({ space: "tavern", persona: "kiri" }),
  source: "my-app",
})

// Before each turn: everything (kind "briefing") when the context is new, cleared or compacted, or
// only what changed (kind "changes"), or undefined when nothing it saw has changed. Append it.
const brief = memory.brief({ fresh: contextIsNew })

// Give the model TOOLS (recall, remember, forget: name, description, inputSchema), then run its calls:
const { text, isError } = memory.call(name, args) // { notices: false } if you deliver brief() every turn
```

`Store` itself is for managing memory rather than using it: `list`, `supersede`, `move`, `forget`,
`restore`, `purge`, `stats`.

## Commands

| Command | |
|---|---|
| `mmem init` | create the database |
| `mmem show` | what a session starting here is given |
| `mmem search <words>` | search the space as `recall` does (`--path <path>` to narrow, `--ended`) |
| `mmem ui` | the web manager on 127.0.0.1 (token in the URL) |
| `mmem export` | every live memory in the space, whole, as Markdown |
| `mmem stats` | counts per path and writer, most recalled |
| `mmem purge <id>...` | delete memories for good |
| `mmem import [claude\|codex]` | bring in Claude Code auto memory and Codex memories (`--dry-run`); safe to run again |
| `mmem update [--check]` | install the latest release with whatever installed this one (npm, pnpm, bun, yarn) |
| `mmem hook [--turn]` | for SessionStart / UserPromptSubmit hooks |
| `mmem mcp` | the MCP server |

See [SPEC.md](SPEC.md) for the data model, so other implementations can share the database.

## From 0.1

0.2 changes the database (schema 2): the first mmem 0.2 to open it upgrades it, and 0.1 then refuses it.
Update every copy that shares the database, also one built into a host.

`mmem import` now brings in each Claude Code memory whole, its description as the title, and `--full` is
gone. Memories imported by 0.1 hold the description alone and stay as they are: importing again adds the
whole ones next to them. If the database holds nothing but an import, start over: delete
`~/.mmem/memory.db`, then `mmem init` and `mmem import`.

## License

MIT
