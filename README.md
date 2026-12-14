# mmem

Minimal memory shared by your agents. Claude Code, Codex and your own harnesses read and write one SQLite
database; the model decides what is worth remembering, and each session is told when something it saw
has changed.

```sh
npm i -g mmem
mmem init        # creates ~/.agents/memory.db; memory is on while it exists
mmem ui          # browse, search, edit, merge and audit memories in the browser
```

Requires Node 22.16 or later.

## What the model gets

- At session start, every memory for where it is: the space root, then its project (or persona).
- Three tools: `recall` (search), `remember` (with `replaces` to supersede), `forget`.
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

```ts
import { locate, pendingUpdate, renderContext, Store } from "mmem"

const store = Store.open()!
const here = locate({ space: "tavern", persona: "kiri" })
systemPrompt += renderContext(here, store.startSession(session, here)) // at start
const notice = pendingUpdate(store, session) // before each turn; undefined when nothing changed
store.remember(here, { text, session, source: "my-app" })
store.recall(here, { query, session })
```

## Commands

| Command | |
|---|---|
| `mmem init` | create the database |
| `mmem show` | what a session starting here sees |
| `mmem ui` | the web manager on 127.0.0.1 (token in the URL) |
| `mmem export` | every live memory in the space as Markdown |
| `mmem stats` | counts per path and writer, most recalled |
| `mmem purge <id>...` | delete memories for good |
| `mmem hook [--turn]` | for SessionStart / UserPromptSubmit hooks |
| `mmem mcp` | the MCP server |

See [SPEC.md](SPEC.md) for the data model, so other implementations can share the database.

## License

MIT
