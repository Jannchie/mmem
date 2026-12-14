<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue"

import { api, bodyLines, type Memory, rev, titleOf, type TreeRow } from "./api"
import MemoryDetail from "./MemoryDetail.vue"

type Node = { path: string; name: string; depth: number; live: number; ended: number }

const tree = ref<TreeRow[]>([])
const path = ref("")
const scope = ref<"here" | "visible" | "below">("below")
const search = ref("")
const showEnded = ref(false)
const unused = ref(false)
const memories = ref<Memory[]>([])
const selected = ref(new Set<string>())
const open = ref<string>()
const preview = ref<string>()
const draft = ref("")
const bulk = ref<"move" | "merge">()
const bulkPath = ref("")
const bulkText = ref("")

/** Every path and its ancestors, with counts summed from below, in tree order. */
const nodes = computed<Node[]>(() => {
  const all = new Map<string, Node>()
  for (const row of tree.value) {
    const parts = row.path.split("/")
    for (let i = 1; i <= parts.length; i++) {
      const key = parts.slice(0, i).join("/")
      const node = all.get(key) ?? { path: key, name: parts[i - 1]!, depth: i - 1, live: 0, ended: 0 }
      node.live += row.live
      node.ended += row.ended
      all.set(key, node)
    }
  }
  return [...all.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
})

const total = computed(() => tree.value.reduce((sum, row) => sum + row.live, 0))

// Only the latest request's answer is kept: typing or clicking quickly never shows a stale list.
let latest = 0
async function load() {
  const request = ++latest
  const [nextTree, nextMemories] = await Promise.all([
    api.tree(),
    api.memories({
      path: path.value,
      scope: path.value === "" ? undefined : scope.value,
      q: search.value,
      ended: showEnded.value,
      unused: unused.value,
    }),
  ])
  if (request !== latest) return
  tree.value = nextTree
  memories.value = nextMemories
  const present = new Set(memories.value.map((memory) => memory.id))
  selected.value = new Set([...selected.value].filter((id) => present.has(id)))
}

let pending: ReturnType<typeof setTimeout> | undefined
watch([path, scope, showEnded, unused], () => void load())
watch(search, () => {
  clearTimeout(pending)
  pending = setTimeout(load, 200)
})
watch(rev, () => void load(), { immediate: true })

function toggle(id: string) {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}
const allSelected = computed(
  () => memories.value.length > 0 && memories.value.every((m) => selected.value.has(m.id)),
)
function toggleAll() {
  selected.value = allSelected.value
    ? new Set()
    : new Set(memories.value.filter((m) => !m.endedAt).map((m) => m.id))
}
const selection = computed(() => memories.value.filter((memory) => selected.value.has(memory.id)))

async function add() {
  const text = draft.value.trim()
  if (text === "" || path.value === "") return
  await api.supersede([], path.value, text)
  draft.value = ""
}

async function showPreview() {
  preview.value = (await api.preview(path.value || "default")).text
}

function startBulk(kind: "move" | "merge") {
  bulk.value = kind
  bulkPath.value = path.value || selection.value[0]?.path || "default"
  bulkText.value = selection.value.map((memory) => memory.text).join("\n")
}

// Each write moves the revision, and the list reloads from that; here only the selection is cleared.
async function onSelection(write: (ids: string[]) => Promise<unknown>) {
  await write([...selected.value])
  selected.value = new Set()
  bulk.value = undefined
}

const runBulk = () =>
  onSelection((ids) =>
    bulk.value === "merge"
      ? api.supersede(ids, bulkPath.value, bulkText.value)
      : api.move(ids, bulkPath.value),
  )
const forgetSelected = () => onSelection(api.forget)

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape") return
  if (preview.value !== undefined) preview.value = undefined
  else if (bulk.value !== undefined) bulk.value = undefined
  else open.value = undefined
}
onMounted(() => window.addEventListener("keydown", onKey))
onUnmounted(() => window.removeEventListener("keydown", onKey))

async function purgeSelected() {
  if (
    !confirm(`Delete ${selected.value.size} memories for good? Their text and history cannot be recovered.`)
  )
    return
  await onSelection(api.purge)
}
</script>

<template>
  <div class="flex">
    <!-- Paths -->
    <aside class="w-64 shrink-0 border-r hairline overflow-y-auto py-2 text-sm">
      <button
        class="w-full flex items-center px-3 h-7 cursor-pointer hover:bg-stone-100 dark:hover:bg-stone-900"
        :class="path === '' && 'bg-stone-200 dark:bg-stone-800 font-medium'"
        @click="path = ''"
      >
        <span class="flex-1 text-left">All</span>
        <span class="muted tabular-nums">{{ total }}</span>
      </button>
      <button
        v-for="node in nodes"
        :key="node.path"
        class="w-full flex items-center h-7 pr-3 cursor-pointer hover:bg-stone-100 dark:hover:bg-stone-900"
        :class="path === node.path && 'bg-stone-200 dark:bg-stone-800 font-medium'"
        :style="{ paddingLeft: `${12 + node.depth * 14}px` }"
        :title="node.path"
        @click="path = node.path"
      >
        <span class="flex-1 text-left truncate font-mono text-[13px]">{{ node.name }}</span>
        <span class="muted tabular-nums">{{ node.live }}</span>
      </button>
    </aside>

    <!-- List -->
    <section class="flex-1 min-w-0 flex flex-col">
      <div class="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b hairline">
        <input v-model="search" class="field w-72" placeholder="Search" />
        <div v-if="path !== ''" class="flex rounded-md border hairline overflow-hidden text-sm">
          <button
            v-for="[value, label] in [
              ['here', 'This path'],
              ['visible', 'As seen here'],
              ['below', 'With children'],
            ] as const"
            :key="value"
            class="h-8 px-2.5 cursor-pointer"
            :class="
              scope === value
                ? 'bg-stone-200 dark:bg-stone-800'
                : 'hover:bg-stone-100 dark:hover:bg-stone-900'
            "
            @click="scope = value"
          >
            {{ label }}
          </button>
        </div>
        <label class="flex items-center gap-1.5 text-sm"
          ><input v-model="showEnded" type="checkbox" /> Ended</label
        >
        <label class="flex items-center gap-1.5 text-sm"
          ><input v-model="unused" type="checkbox" /> Never recalled</label
        >
        <button class="btn ml-auto" :disabled="path === ''" @click="showPreview">Preview injection</button>
      </div>

      <form v-if="path !== ''" class="flex gap-2 px-4 py-2.5 border-b hairline" @submit.prevent="add">
        <input v-model="draft" class="field flex-1" :placeholder="`New memory at ${path}`" />
        <button class="btn-primary" :disabled="draft.trim() === ''">Add</button>
      </form>

      <div
        v-if="selected.size > 0"
        class="flex items-center gap-2 px-4 py-2 border-b hairline bg-stone-100 dark:bg-stone-900 text-sm"
      >
        <span class="tabular-nums">{{ selected.size }} selected</span>
        <button class="btn" @click="startBulk('move')">Move</button>
        <button class="btn" :disabled="selected.size < 2" @click="startBulk('merge')">Merge</button>
        <button class="btn" @click="forgetSelected">Forget</button>
        <button class="btn-danger" @click="purgeSelected">Delete</button>
        <button class="ml-auto muted cursor-pointer" @click="selected = new Set()">Clear</button>
      </div>

      <div class="flex-1 overflow-y-auto">
        <table class="w-full text-sm border-collapse">
          <thead class="sticky top-0 bg-stone-50 dark:bg-stone-950 text-left muted text-xs">
            <tr class="border-b hairline">
              <th class="w-9 pl-4 py-2">
                <input type="checkbox" :checked="allSelected" @change="toggleAll" />
              </th>
              <th class="w-20 font-normal">Id</th>
              <th class="font-normal">Memory</th>
              <th class="w-28 font-normal">Source</th>
              <th class="w-24 font-normal">Written</th>
              <th class="w-20 pr-4 font-normal text-right">Recalled</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="memory in memories"
              :key="memory.id"
              class="border-b hairline cursor-pointer hover:bg-white dark:hover:bg-stone-900 align-top"
              :class="[open === memory.id && 'bg-white dark:bg-stone-900', memory.endedAt && 'opacity-50']"
              @click="open = memory.id"
            >
              <td class="pl-4 py-2" @click.stop>
                <input
                  type="checkbox"
                  :disabled="!!memory.endedAt"
                  :checked="selected.has(memory.id)"
                  @change="toggle(memory.id)"
                />
              </td>
              <td class="py-2 font-mono text-xs muted pt-2.5">{{ memory.id }}</td>
              <td class="py-2 pr-4">
                <div :class="memory.endedAt && 'line-through'">
                  {{ titleOf(memory.text)
                  }}<span v-if="bodyLines(memory.text) > 0" class="muted text-xs tabular-nums ml-1.5"
                    >+{{ bodyLines(memory.text) }} lines</span
                  >
                </div>
                <div v-if="memory.path !== path" class="font-mono text-xs muted mt-0.5">
                  {{ memory.path }}
                </div>
              </td>
              <td class="py-2 muted truncate">{{ memory.source ?? "—" }}</td>
              <td class="py-2 muted tabular-nums">{{ memory.createdAt }}</td>
              <td class="py-2 pr-4 text-right tabular-nums" :class="memory.recallCount === 0 && 'muted'">
                {{ memory.recallCount }}
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="memories.length === 0" class="text-center muted text-sm py-16">No memories.</p>
      </div>
    </section>

    <MemoryDetail
      v-if="open"
      :id="open"
      class="w-[420px] shrink-0 border-l hairline"
      @close="open = undefined"
      @open="open = $event"
    />

    <!-- Injection preview -->
    <div
      v-if="preview !== undefined"
      class="fixed inset-0 bg-black/40 grid place-items-center p-8 z-10"
      @click.self="preview = undefined"
    >
      <div class="bg-white dark:bg-stone-900 rounded-lg w-full max-w-3xl max-h-full flex flex-col shadow-xl">
        <div class="flex items-center px-4 h-11 border-b hairline">
          <span class="font-medium text-sm"
            >What a session at <span class="font-mono">{{ path }}</span> starts with</span
          >
          <span class="ml-3 muted text-xs tabular-nums">{{ preview.length }} characters</span>
          <button class="ml-auto muted cursor-pointer" @click="preview = undefined">Close</button>
        </div>
        <pre class="flex-1 overflow-auto m-0 p-4 font-mono text-xs whitespace-pre-wrap">{{ preview }}</pre>
      </div>
    </div>

    <!-- Move / merge -->
    <div
      v-if="bulk"
      class="fixed inset-0 bg-black/40 grid place-items-center p-8 z-10"
      @click.self="bulk = undefined"
    >
      <form
        class="bg-white dark:bg-stone-900 rounded-lg w-full max-w-xl p-4 flex flex-col gap-3 shadow-xl"
        @submit.prevent="runBulk"
      >
        <span class="font-medium text-sm">
          {{
            bulk === "merge" ? `Merge ${selected.size} memories into one` : `Move ${selected.size} memories`
          }}
        </span>
        <label class="flex flex-col gap-1 text-sm">
          <span class="muted">Path</span>
          <input v-model="bulkPath" class="field font-mono" list="mmem-paths" />
        </label>
        <label v-if="bulk === 'merge'" class="flex flex-col gap-1 text-sm">
          <span class="muted">Text</span>
          <textarea v-model="bulkText" rows="4" class="field h-auto py-2" />
        </label>
        <datalist id="mmem-paths">
          <option v-for="node in nodes" :key="node.path" :value="node.path" />
        </datalist>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn" @click="bulk = undefined">Cancel</button>
          <button class="btn-primary">{{ bulk === "merge" ? "Merge" : "Move" }}</button>
        </div>
      </form>
    </div>
  </div>
</template>
