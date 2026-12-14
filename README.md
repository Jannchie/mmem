# mmem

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

- At session start, every memory for where it is: the space root, then its project (or persona).
- Three tools: `recall` (search here, or with `path` anywhere in the space), `remember` (with `replaces` to
  supersede), `forget`. `@jannchie/mmem/tools` exports their descriptions alone, safe in a browser.
- Later, only if a memory it has seen was replaced or forgotten, a short `<mmem-update>` notice appended
  before its next turn. Nothing already in its context is rewritten, so the prompt cache holds.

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

Without hooks, `mmem mcp` alone also works: the memory goes in the server instructions.

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.mmem]
command = "mmem"
args = ["mcp", "--no-instructions"]
```

`~/.codex/hooks.json`: the same two hooks as above. Codex passes its session and workspace with every tool
call, so one server keeps projects apart.

## Spaces, personas, projects

Memories live at paths. The host fixes the space (`MMEM_SPACE` or `--space`, default `default`) and
optionally a persona (`MMEM_PERSONA` or `--persona`); the project comes from the working directory's git
root. A session sees its own path and the ones above it, never its siblings:

```
default                    seen everywhere in the space
default/mmem               seen only in the mmem repo
tavern/小雪                 a companion app's persona, in a space of its own
```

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
| `mmem show` | what a session starting here sees |
| `mmem ui` | the web manager on 127.0.0.1 (token in the URL) |
| `mmem export` | every live memory in the space as Markdown |
| `mmem stats` | counts per path and writer, most recalled |
| `mmem purge <id>...` | delete memories for good |
| `mmem import [claude\|codex]` | bring in Claude Code auto memory and Codex memories (`--dry-run`, `--full`); safe to run again |
| `mmem update [--check]` | install the latest release with whatever installed this one (npm, pnpm, bun, yarn) |
| `mmem hook [--turn]` | for SessionStart / UserPromptSubmit hooks |
| `mmem mcp` | the MCP server |

See [SPEC.md](SPEC.md) for the data model, so other implementations can share the database.

## License

MIT
