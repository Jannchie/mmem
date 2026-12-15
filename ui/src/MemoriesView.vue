<script setup lang="ts">
import {
  type ComboboxOption,
  hasOpenLayer,
  RButton,
  RCombobox,
  RDialog,
  RResizeHandle,
  RSegmented,
  RSwitch,
  type SegmentedOption,
  useConfirm,
  useToast,
} from "@roku-ui/vue"
import { computed, onMounted, onUnmounted, ref, watch } from "vue"

import { api, bodyLines, type Memory, rev, titleOf, type TreeRow } from "./api"
import MemoryDetail from "./MemoryDetail.vue"

type Node = { path: string; name: string; depth: number; live: number; ended: number }
type Scope = "here" | "visible" | "below"

const scopes: SegmentedOption<Scope>[] = [
  { value: "here", label: "This path" },
  { value: "visible", label: "As seen here" },
  { value: "below", label: "With children" },
]

const tree = ref<TreeRow[]>([])
const path = ref("")
const scope = ref<Scope | null>("below")
const search = ref("")
const showEnded = ref(false)
const unused = ref(false)
const memories = ref<Memory[]>([])
const selected = ref(new Set<string>())
const open = ref<string>()
const detailWidth = ref(420)
const draft = ref("")
// A dialog keeps what it shows while it closes, so each has its own switch.
const previewOpen = ref(false)
const preview = ref({ path: "", text: "" })
const bulkOpen = ref(false)
const bulk = ref<{ kind: "move" | "merge"; count: number }>({ kind: "move", count: 0 })
const bulkPath = ref("")
const bulkText = ref("")

const { confirm } = useConfirm()
const toast = useToast()
const counted = (n: number) => `${n} ${n === 1 ? "memory" : "memories"}`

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

/** The paths there are, offered wherever a path is typed: each with how many memories live under it. */
const pathOptions = computed<ComboboxOption[]>(() =>
  nodes.value.map((node) => ({ value: node.path, note: String(node.live) })),
)

const total = computed(() => tree.value.reduce((sum, row) => sum + row.live, 0))

// Only the latest request's answer is kept: typing or clicking quickly never shows a stale list.
let latest = 0
async function load() {
  const request = ++latest
  const [nextTree, nextMemories] = await Promise.all([
    api.tree(),
    api.memories({
      path: path.value,
      scope: path.value === "" ? undefined : (scope.value ?? undefined),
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
  toast.show("Added")
}

async function showPreview() {
  const at = path.value || "default"
  preview.value = { path: at, text: (await api.preview(at)).text }
  previewOpen.value = true
}

function startBulk(kind: "move" | "merge") {
  bulk.value = { kind, count: selected.value.size }
  bulkPath.value = path.value || selection.value[0]?.path || "default"
  bulkText.value = selection.value.map((memory) => memory.text).join("\n")
  bulkOpen.value = true
}

// Each write moves the revision, and the list reloads from that; here only the selection is cleared.
async function onSelection(done: string, write: (ids: string[]) => Promise<unknown>) {
  const count = selected.value.size
  await write([...selected.value])
  selected.value = new Set()
  bulkOpen.value = false
  toast.show(`${done} ${counted(count)}`)
}

const runBulk = () =>
  bulk.value.kind === "merge"
    ? onSelection("Merged", (ids) => api.supersede(ids, bulkPath.value, bulkText.value))
    : onSelection("Moved", (ids) => api.move(ids, bulkPath.value))
const forgetSelected = () => onSelection("Forgot", api.forget)

async function purgeSelected() {
  const count = selected.value.size
  const sure = await confirm({
    title: `Delete ${counted(count)} for good?`,
    message: `${count === 1 ? "Its" : "Their"} text and history cannot be recovered.`,
    confirmLabel: "Delete",
    danger: true,
  })
  if (sure) await onSelection("Deleted", api.purge)
}

// Esc closes the detail. A dialog, a list or a menu that is open takes the key itself.
function onKey(event: KeyboardEvent) {
  if (event.key === "Escape" && !hasOpenLayer()) open.value = undefined
}
onMounted(() => window.addEventListener("keydown", onKey))
onUnmounted(() => window.removeEventListener("keydown", onKey))
</script>

<template>
  <div class="flex">
    <!-- Paths, in the sidebar of the app -->
    <Teleport defer to="#mmem-side">
      <p class="group-label shrink-0 px-3 pb-1 pt-4">Paths</p>
      <nav class="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto" aria-label="Paths">
        <RButton
          variant="ghost"
          size="sm"
          class="justify-start"
          :aria-current="path === '' ? 'page' : undefined"
          @click="path = ''"
        >
          <span class="flex-1 text-left">All</span>
          <span class="num text-xs font-normal text-text-3">{{ total }}</span>
        </RButton>
        <RButton
          v-for="node in nodes"
          :key="node.path"
          variant="ghost"
          size="sm"
          class="justify-start"
          :style="{ paddingLeft: `${10 + node.depth * 14}px` }"
          :label="node.depth > 0 ? node.path : undefined"
          :aria-current="path === node.path ? 'page' : undefined"
          @click="path = node.path"
        >
          <span class="min-w-0 flex-1 truncate text-left font-mono font-normal">{{ node.name }}</span>
          <span class="num text-xs font-normal text-text-3">{{ node.live }}</span>
        </RButton>
      </nav>
    </Teleport>

    <!-- List -->
    <section class="page h-full min-w-0 flex-1">
      <header class="page-header">
        <div class="page-header__title">
          <h1 class="page-title">Memories</h1>
          <span class="page-header__meta">
            <template v-if="path !== ''"><span class="font-mono">{{ path }}</span> · </template>
            {{ memories.length }}
          </span>
        </div>
        <div class="page-header__actions">
          <RButton :disabled="path === ''" @click="showPreview">Preview injection</RButton>
        </div>
      </header>

      <div class="page-toolbar">
        <label class="search-field">
          <span class="i-jannchie-search" aria-hidden="true" />
          <input
            v-model="search"
            class="search-field__input"
            type="search"
            placeholder="Search"
            aria-label="Search"
          />
        </label>
        <RSegmented v-if="path !== ''" v-model="scope" :options="scopes" label="Scope" />
        <label class="flex cursor-pointer items-center gap-2 pl-1 text-text-2">
          <RSwitch v-model="showEnded" />
          Ended
        </label>
        <label class="flex cursor-pointer items-center gap-2 pl-1 text-text-2">
          <RSwitch v-model="unused" />
          Never recalled
        </label>
      </div>

      <form v-if="path !== ''" class="page-toolbar" @submit.prevent="add">
        <input
          v-model="draft"
          class="input min-w-0 flex-1"
          :placeholder="`New memory at ${path}`"
          aria-label="New memory"
        />
        <RButton variant="primary" type="submit" :disabled="draft.trim() === ''">Add</RButton>
      </form>

      <div v-if="selected.size > 0" class="shrink-0 px-[var(--page-pad)] pb-3">
        <div class="panel flex flex-wrap items-center gap-2 py-2 pl-4 pr-2">
          <span class="num mr-2">{{ selected.size }} selected</span>
          <RButton size="sm" @click="startBulk('move')">Move</RButton>
          <RButton size="sm" :disabled="selected.size < 2" @click="startBulk('merge')">Merge</RButton>
          <RButton size="sm" @click="forgetSelected">Forget</RButton>
          <RButton size="sm" variant="danger" @click="purgeSelected">Delete</RButton>
          <RButton size="sm" variant="ghost" class="ml-auto" @click="selected = new Set()">Clear</RButton>
        </div>
      </div>

      <div class="page-body min-h-0 overflow-y-auto pt-0">
        <table class="table sticky-head">
          <thead>
            <tr>
              <th class="w-9">
                <input
                  class="checkbox block"
                  type="checkbox"
                  aria-label="Select all"
                  :checked="allSelected"
                  :indeterminate="selected.size > 0 && !allSelected"
                  @change="toggleAll"
                />
              </th>
              <th class="w-20">Id</th>
              <th>Memory</th>
              <th class="w-28">Source</th>
              <th class="w-28">Written</th>
              <th class="table__num w-20">Recalled</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="memory in memories"
              :key="memory.id"
              class="open-row"
              :class="[open === memory.id && 'open-row--open', memory.endedAt && 'opacity-50']"
              @click="open = memory.id"
            >
              <td @click.stop>
                <input
                  class="checkbox block"
                  type="checkbox"
                  :aria-label="`Select ${memory.id}`"
                  :disabled="!!memory.endedAt"
                  :checked="selected.has(memory.id)"
                  @change="toggle(memory.id)"
                />
              </td>
              <td class="font-mono text-xs">{{ memory.id }}</td>
              <td>
                <button
                  type="button"
                  class="text-left text-text"
                  :class="memory.endedAt && 'line-through'"
                  @click.stop="open = memory.id"
                >
                  {{ titleOf(memory.text) }}
                </button>
                <span v-if="bodyLines(memory.text) > 0" class="num ml-1.5 text-xs text-text-3"
                  >+{{ bodyLines(memory.text) }} lines</span
                >
                <div v-if="memory.path !== path" class="mt-0.5 font-mono text-xs text-text-3">
                  {{ memory.path }}
                </div>
              </td>
              <td class="truncate">{{ memory.source ?? "—" }}</td>
              <td class="num whitespace-nowrap">{{ memory.createdAt }}</td>
              <td class="table__num" :class="memory.recallCount === 0 && 'text-text-3'">
                {{ memory.recallCount }}
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="memories.length === 0" class="empty-state">
          <p class="empty-title">No memories</p>
        </div>
      </div>
    </section>

    <template v-if="open">
      <RResizeHandle
        v-model="detailWidth"
        label="Detail width"
        side="end"
        :min="320"
        :max="720"
        storage-key="mmem:detail"
      />
      <MemoryDetail
        :id="open"
        :paths="pathOptions"
        :style="{ width: `${detailWidth}px` }"
        @close="open = undefined"
        @open="open = $event"
      />
    </template>

    <!-- Injection preview -->
    <RDialog v-model:open="previewOpen" title="Injection preview" size="lg" close-label="Close">
      <p class="dialog__text mb-3">
        What a session at <span class="font-mono">{{ preview.path }}</span> starts with ·
        <span class="num">{{ preview.text.length }}</span> characters
      </p>
      <!-- Not code--wrap: that stops at 24rem, and the briefing is read whole. The dialog scrolls. -->
      <div class="code">
        <RButton class="code__copy" size="sm" :copy="preview.text" label="Copy" copied-label="Copied" />
        <pre class="whitespace-pre-wrap wrap-anywhere"><code>{{ preview.text }}</code></pre>
      </div>
    </RDialog>

    <!-- Move / merge -->
    <RDialog
      v-model:open="bulkOpen"
      :title="bulk.kind === 'merge' ? `Merge ${counted(bulk.count)} into one` : `Move ${counted(bulk.count)}`"
      close-label="Close"
    >
      <form id="mmem-bulk" class="grid gap-3" @submit.prevent="runBulk">
        <div class="field">
          <span class="field__label">Path</span>
          <RCombobox
            v-model="bulkPath"
            :options="pathOptions"
            label="Path"
            class="font-mono"
            spellcheck="false"
            data-autofocus
          />
        </div>
        <label v-if="bulk.kind === 'merge'" class="field">
          <span class="field__label">Text</span>
          <textarea v-model="bulkText" rows="4" class="input" />
        </label>
      </form>
      <template #footer>
        <RButton variant="ghost" @click="bulkOpen = false">Cancel</RButton>
        <RButton variant="primary" type="submit" form="mmem-bulk">
          {{ bulk.kind === "merge" ? "Merge" : "Move" }}
        </RButton>
      </template>
    </RDialog>
  </div>
</template>
