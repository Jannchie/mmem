// Plain data, importable anywhere (a browser too): no Node modules.

/** The tools a model is given, described the way MCP describes tools. `Session.call` runs them. */
export const TOOLS = [
  {
    name: "recall",
    title: "Recall",
    description:
      "Read long-term memory. With query: search the whole space, best matches first, titles only. With id: open one memory and read all of it. With neither: list the titles where you are (your path and the ones above), most recent first, 50 a page.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Keywords separated by spaces. Any of them matches; the more a memory holds, the higher it ranks. Give several ways of saying it, in each language it may be written in: `deploy release 部署 发版`.",
        },
        id: {
          type: "string",
          description: "Id of one memory, as shown in brackets: returns its whole text, not just the title.",
        },
        path: {
          type: "string",
          description:
            "Narrow a search, or list somewhere else: a path in this space such as default/other-project (and what is below it), or * for the whole space.",
        },
        cursor: {
          type: "string",
          description:
            "For the next page of a list: the value after `next:` in the page before, with the same path.",
        },
        ended: { type: "boolean", description: "Include ended memories, to see how something used to be." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "remember",
    title: "Remember",
    description:
      "Save a memory for later sessions and other agents: only what they could not find out by reading the files, running a command or searching. Set replaces to the id of a memory this one makes outdated.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description:
            "One point. Line 1 is its title, all that lists and searches show: one sentence that stands on its own, about 100 characters, with the nouns someone will search for; a rule or preference states the rule itself. Good: `Format with oxfmt, never prettier, in every project`. Bad: `Formatting notes`. Details, if any, from line 2 on, as long as needed.",
        },
        global: {
          type: "boolean",
          description:
            "True when it holds everywhere in this space, not only in the current project or persona.",
        },
        replaces: {
          type: "string",
          description:
            "Id of the memory this one supersedes. The new one takes its place, on its path unless global is set.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "forget",
    title: "Forget",
    description: "End a memory that is wrong or that the user asked you to forget.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Id of the memory, as shown in brackets." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
]
