// Plain data, importable anywhere (a browser too): no Node modules.

/** The tools a model is given, described the way MCP describes tools. `Session.call` runs them. */
export const TOOLS = [
  {
    name: "recall",
    title: "Recall",
    description:
      "Search long-term memory: where you are by default, or another path in this space with path. Without a query, list every memory there. Pass ended: true to include memories that were replaced or forgotten.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for. Leave out to list everything." },
        ended: { type: "boolean", description: "Include ended memories, to see how something used to be." },
        path: {
          type: "string",
          description:
            "Look somewhere else in this space: a path such as default/other-project (and what is below it), or * for the whole space. Leave out for where you are.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "remember",
    title: "Remember",
    description:
      "Save a memory for later sessions and other agents. Set replaces to the id of a memory this one makes outdated.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "One point, written so it makes sense on its own later." },
        global: {
          type: "boolean",
          description:
            "True when it holds everywhere in this space, not only in the current project or persona.",
        },
        replaces: { type: "string", description: "Id of the memory this one supersedes." },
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
