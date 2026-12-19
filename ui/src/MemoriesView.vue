<script setup lang="ts">
import {
  type ComboboxOption,
  type MenuItem,
  RButton,
  RCombobox,
  RDialog,
  RResizeHandle,
  RTable,
  type TableColumn,
  type TableSort,
  useConfirm,
  useHotkey,
  useMediaQuery,
  useMenu,
  useSidebar,
  useToast,
  vTooltip,
} from "@roku-ui/vue"
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue"

import { api, type Memory, rev, type TreeRow } from "./api"
import MemoryDetail from "./MemoryDetail.vue"
import {
  ancestry,
  buildNodes,
  folderKey,
  folderKeys,
  indexNodes,
  isFolderKey,
  isWithin,
  keyValue,
  memoryKey,
  memoryOrder,
  type MemoryNode,
  parentOf,
} from "./tree"

const tree = ref<TreeRow[]>([])
const memories = ref<Memory[]>([])
const search = ref("")
const showEnded = ref(false)
const unused = ref(false)

/** The path the tree starts at: "" for every path. With `open`, what the address keeps. */
const root = ref("")
/** The memory whose detail is open. */
const open = ref<string>()

const EXPANDED = "mmem:expanded"
const expanded = ref<string[]>(JSON.parse(localStorage.getItem(EXPANDED) ?? "null") ?? [folderKey("default")])
watch(expanded, (keys) => localStorage.setItem(EXPANDED, JSON.stringify(keys)))
const current = ref<string>()
const selectedKeys = ref<string[]>([])
const selected = computed(() => selectedKeys.value.filter((key) => !isFolderKey(key)).map(keyValue))

/** Where a new memory is being typed: the path, or nothing. */
const adding = ref<string>()
const draft = ref("")

const detailWidth = ref(440)
// A dialog keeps what it shows while it closes, so each has its own switch.
const previewOpen = ref(false)
const preview = ref({ path: "", text: "" })
const bulkOpen = ref(false)
const bulk = ref<{ kind: "move" | "merge"; ids: string[] }>({ kind: "move", ids: [] })
const bulkPath = ref("")
const bulkText = ref("")
const keysOpen = ref(false)

const treeRef = useTemplateRef<{
  reveal: (key: string, options?: { focus?: boolean }) => void
  focus: () => void
}>("tree")
const searchRef = useTemplateRef<HTMLInputElement>("search")
const draftRef = useTemplateRef<HTMLInputElement>("draft")

const { confirm } = useConfirm()
const toast = useToast()
const { openFromEvent, openFromAnchor } = useMenu()
const sidebar = useSidebar()
// Nothing fits beside the tree on a phone: the detail is a drawer over it.
const narrow = useMediaQuery("(max-width: 767px)")
const counted = (n: number) => `${n} ${n === 1 ? "memory" : "memories"}`

// ---- the tree -----------------------------------------------------------------------------------

const SORT = "mmem:sort"
/** How siblings are ordered; nothing for the order the server gives (most relevant first). */
const sort = ref<TableSort | null>(JSON.parse(localStorage.getItem(SORT) ?? "null"))
watch(sort, (value) => localStorage.setItem(SORT, JSON.stringify(value)))

// A date is ordered like a figure, newest first.
const columns: TableColumn[] = [
  { key: "name", title: "Name", sortable: true },
  { key: "id", title: "Id", width: "6rem", sortable: true, hideBelow: "md" },
  { key: "recalled", title: "Recalled", width: "6.5rem", numeric: true, sortable: true, hideBelow: "sm" },
  { key: "written", title: "Written", width: "7.5rem", numeric: true, sortable: true, hideBelow: "sm" },
]

const nodes = computed(() => buildNodes(memories.value, root.value, sort.value))
const byKey = computed(() => indexNodes(nodes.value))
const order = computed(() => memoryOrder(nodes.value))
const filtered = computed(() => search.value.trim() !== "" || unused.value)
const liveCount = computed(() => memories.value.filter((m) => !m.endedAt).length)

/** The paths there are, offered wherever a path is typed: each with how many memories live under it. */
const pathOptions = computed<ComboboxOption[]>(() => {
  const live = new Map<string, number>()
  for (const row of tree.value)
    for (const path of ancestry(row.path)) live.set(path, (live.get(path) ?? 0) + row.live)
  return [...live].sort(([a], [b]) => (a < b ? -1 : 1)).map(([value, n]) => ({ value, note: String(n) }))
})

/** The path a row stands for: a path's own, or the path a memory is at. */
const pathOf = (key: string | undefined) =>
  key === undefined ? undefined : isFolderKey(key) ? keyValue(key) : byKey.value.get(key)?.path

/** Where "new memory" and "preview" act: the current row's path, else the root, else `default`. */
const target = computed(() => pathOf(current.value) ?? (root.value || "default"))

// Only the latest request's answer is kept: typing or clicking quickly never shows a stale list.
let latest = 0
async function load() {
  const request = ++latest
  const [nextTree, nextMemories] = await Promise.all([
    api.tree(),
    api.memories({
      path: root.value,
      scope: root.value === "" ? undefined : "below",
      q: search.value,
      ended: showEnded.value,
      unused: unused.value,
    }),
  ])
  if (request !== latest) return
  tree.value = nextTree
  memories.value = nextMemories
  const present = new Set(nextMemories.map((memory) => memoryKey(memory.id)))
  selectedKeys.value = selectedKeys.value.filter((key) => present.has(key))
}

let pending: ReturnType<typeof setTimeout> | undefined
watch([root, showEnded, unused], () => void load())
// A press selects a row, so one left selected elsewhere would be acted on unseen.
watch(root, () => (selectedKeys.value = []))
watch(search, () => {
  clearTimeout(pending)
  pending = setTimeout(load, 200)
})
watch(rev, () => void load(), { immediate: true })

const expandAll = () => (expanded.value = [...new Set([...expanded.value, ...folderKeys(nodes.value)])])
const collapseAll = () =>
  (expanded.value = expanded.value.filter((key) => !isWithin(keyValue(key), root.value)))
function expandBelow(node: MemoryNode) {
  expanded.value = [...new Set([...expanded.value, node.key, ...folderKeys(node.children ?? [])])]
}
function collapseBelow(node: MemoryNode) {
  const below = new Set([node.key, ...folderKeys(node.children ?? [])])
  expanded.value = expanded.value.filter((key) => !below.has(key))
}

/** Show a row: open its ancestors, make it current, scroll to it. A path outside the root widens the root first. */
async function reveal(key: string, focus = true) {
  const path = pathOf(key) ?? (isFolderKey(key) ? keyValue(key) : undefined)
  if (path !== undefined && !isWithin(path, root.value)) {
    navigate({ root: "" })
    await load()
  }
  await nextTick()
  treeRef.value?.reveal(key, { focus })
}

// ---- where we are: the root and the open memory, in the address and the browser's history ------

const depth = ref(0)
const furthest = ref(0)

function address() {
  const parts: string[] = []
  if (root.value !== "") parts.push(`root=${encodeURIComponent(root.value).replaceAll("%2F", "/")}`)
  if (open.value !== undefined) parts.push(`open=${open.value}`)
  return parts.length === 0 ? location.pathname : `#${parts.join("&")}`
}

/**
 * Change the root or the open memory. A push is a step Back undoes (opening a memory by choice, changing
 * the root); a replace is not (the detail following the arrow keys).
 */
function navigate(next: { root?: string; open?: string | null }, mode: "push" | "replace" = "push") {
  const nextRoot = next.root ?? root.value
  const nextOpen = next.open === null ? undefined : (next.open ?? open.value)
  if (nextRoot === root.value && nextOpen === open.value) return
  root.value = nextRoot
  open.value = nextOpen
  if (mode === "push") furthest.value = ++depth.value
  history[mode === "push" ? "pushState" : "replaceState"]({ mmem: depth.value }, "", address())
}

function fromAddress() {
  const params = new URLSearchParams(location.hash.slice(1))
  root.value = params.get("root") ?? ""
  open.value = params.get("open") ?? undefined
}

function onPopState(event: PopStateEvent) {
  depth.value = typeof event.state?.mmem === "number" ? event.state.mmem : 0
  fromAddress()
  if (open.value !== undefined) void reveal(memoryKey(open.value), false)
}

const goBack = () => history.back()
const goForward = () => history.forward()

const openMemory = (id: string, mode: "push" | "replace" = "push") => navigate({ open: id }, mode)
const closeDetail = () => navigate({ open: null })
const zoom = (path: string) => {
  navigate({ root: path })
  current.value = undefined
}

/** The memory before or after the open one, in tree order. */
function neighbour(step: 1 | -1) {
  const at = open.value === undefined ? -1 : order.value.indexOf(open.value)
  return at < 0 ? undefined : order.value[at + step]
}
function stepTo(step: 1 | -1) {
  const id = neighbour(step)
  if (id === undefined) return
  openMemory(id, "replace")
  void reveal(memoryKey(id), false)
}

// With the detail open, it follows the arrow keys onto any memory.
watch(current, (key) => {
  if (open.value !== undefined && key !== undefined && !isFolderKey(key) && keyValue(key) !== open.value)
    openMemory(keyValue(key), "replace")
})

const crumbs = computed(() =>
  root.value === "" ? [] : ancestry(root.value).map((path) => ({ path, name: path.split("/").at(-1)! })),
)

// ---- acting on memories -------------------------------------------------------------------------

async function startAdding(path = target.value) {
  adding.value = path
  if (path !== root.value) await reveal(folderKey(path), false)
  await nextTick()
  draftRef.value?.focus()
}
function stopAdding() {
  adding.value = undefined
  draft.value = ""
  treeRef.value?.focus()
}
async function add() {
  const text = draft.value.trim()
  if (text === "" || adding.value === undefined) return
  const made = await api.supersede([], adding.value, text)
  draft.value = ""
  toast.show({ message: "Added", action: { label: "Open", onSelect: () => openMemory(made.id) } })
}
const insertAt = computed(() =>
  adding.value === undefined ? undefined : adding.value === root.value ? "" : folderKey(adding.value),
)

async function showPreview(path = target.value) {
  preview.value = { path, text: (await api.preview(path)).text }
  previewOpen.value = true
}

function startBulk(kind: "move" | "merge", ids = selected.value) {
  const chosen = memories.value.filter((memory) => ids.includes(memory.id))
  bulk.value = { kind, ids }
  bulkPath.value = chosen[0]?.path ?? target.value
  bulkText.value = chosen.map((memory) => memory.text).join("\n")
  bulkOpen.value = true
}

// Each write moves the revision, and the tree reloads from that; here only the selection is cleared.
async function runBulk() {
  const { kind, ids } = bulk.value
  if (kind === "merge") await api.supersede(ids, bulkPath.value, bulkText.value)
  else await api.move(ids, bulkPath.value)
  selectedKeys.value = []
  bulkOpen.value = false
  toast.show(`${kind === "merge" ? "Merged" : "Moved"} ${counted(ids.length)}`)
}

async function forget(ids: string[]) {
  if (ids.length === 0) return
  await api.forget(ids)
  selectedKeys.value = []
  toast.show({
    message: `Forgot ${counted(ids.length)}`,
    action: { label: "Undo", onSelect: () => Promise.all(ids.map((id) => api.restore(id))) },
  })
}

async function purge(ids: string[]) {
  if (ids.length === 0) return
  const sure = await confirm({
    title: `Delete ${counted(ids.length)} for good?`,
    message: `${ids.length === 1 ? "Its" : "Their"} text and history cannot be recovered.`,
    confirmLabel: "Delete",
    danger: true,
  })
  if (!sure) return
  await api.purge(ids)
  selectedKeys.value = []
  if (open.value !== undefined && ids.includes(open.value)) closeDetail()
  toast.show(`Deleted ${counted(ids.length)}`)
}

/** What an action on a memory acts on: the selected memories when it is one of them, else that one. */
const actedOn = (id: string) => (selected.value.includes(id) ? selected.value : [id])

function menuItems(node: MemoryNode): MenuItem[] {
  if (node.children) {
    const live = memories.value
      .filter((m) => !m.endedAt && isWithin(m.path, node.path))
      .map((m) => memoryKey(m.id))
    return [
      {
        id: "add",
        label: "New memory here",
        icon: "i-jannchie-plus",
        shortcut: "N",
        onSelect: () => startAdding(node.path),
      },
      {
        id: "zoom",
        label: "Open as root",
        icon: "i-jannchie-focus",
        shortcut: "Z",
        onSelect: () => zoom(node.path),
      },
      {
        id: "preview",
        label: "Preview injection",
        icon: "i-jannchie-eye",
        shortcut: "P",
        onSelect: () => showPreview(node.path),
      },
      { id: "d1", divider: true },
      {
        id: "expand",
        label: "Expand all below",
        icon: "i-jannchie-chevrons-up-down",
        shortcut: "*",
        onSelect: () => expandBelow(node),
      },
      {
        id: "collapse",
        label: "Collapse all below",
        icon: "i-jannchie-chevrons-down-up",
        onSelect: () => collapseBelow(node),
      },
      {
        id: "select",
        label: "Select all here",
        icon: "i-jannchie-check-list",
        disabled: live.length === 0,
        onSelect: () => (selectedKeys.value = [...new Set([...selectedKeys.value, ...live])]),
      },
      { id: "d2", divider: true },
      {
        id: "copy",
        label: "Copy path",
        icon: "i-jannchie-copy",
        onSelect: () => navigator.clipboard.writeText(node.path),
      },
    ]
  }
  const memory = node.memory!
  const ids = actedOn(memory.id)
  const many = ids.length > 1 ? ` ${counted(ids.length)}` : ""
  return [
    {
      id: "open",
      label: "Open",
      icon: "i-jannchie-file-text",
      shortcut: "Enter",
      onSelect: () => openMemory(memory.id),
    },
    {
      id: "copy",
      label: "Copy id",
      icon: "i-jannchie-copy",
      onSelect: () => navigator.clipboard.writeText(memory.id),
    },
    { id: "d1", divider: true },
    ...(memory.endedAt
      ? [{ id: "restore", label: "Restore", icon: "i-jannchie-undo", onSelect: () => api.restore(memory.id) }]
      : [
          {
            id: "move",
            label: `Move${many}…`,
            icon: "i-jannchie-folder-arrow-right",
            shortcut: "M",
            onSelect: () => startBulk("move", ids),
          },
          ...(ids.length > 1
            ? [
                {
                  id: "merge",
                  label: `Merge${many}…`,
                  icon: "i-jannchie-files",
                  onSelect: () => startBulk("merge", ids),
                },
              ]
            : []),
          {
            id: "forget",
            label: `Forget${many}`,
            icon: "i-jannchie-eye-off",
            shortcut: "Del",
            onSelect: () => forget(ids),
          },
        ]),
    { id: "d2", divider: true },
    {
      id: "purge",
      label: `Delete${many} for good`,
      icon: "i-jannchie-trash",
      danger: true,
      onSelect: () => purge(ids),
    },
  ]
}

function onMenu(event: MouseEvent | KeyboardEvent, node: MemoryNode) {
  openFromEvent(event, menuItems(node))
}

function onActivate(node: MemoryNode) {
  if (node.children) zoom(keyValue(node.key))
  else openMemory(keyValue(node.key))
}

// ---- keys ---------------------------------------------------------------------------------------

const VIM: Record<string, string> = { j: "ArrowDown", k: "ArrowUp", h: "ArrowLeft", l: "ArrowRight" }

/** Letters on a row, or in a cell of it. The table itself takes the arrows, Enter, Space, `*` and Ctrl+A. */
function onTreeKey(event: KeyboardEvent) {
  const at = event.target as HTMLElement
  if (at.closest(".table__row") === null || event.ctrlKey || event.metaKey || event.altKey) return
  const key = current.value
  const node = key === undefined ? undefined : byKey.value.get(key)
  // With Shift, J and K select on the way, as the arrows do.
  const vim = VIM[/^[JK]$/.test(event.key) ? event.key.toLowerCase() : event.key]
  if (vim !== undefined) {
    at.dispatchEvent(new KeyboardEvent("keydown", { key: vim, shiftKey: event.shiftKey, bubbles: true }))
  } else if (event.key === "n") void startAdding()
  else if (event.key === "p") void showPreview()
  else if (event.key === "z" && node?.children) zoom(node.path)
  else if ((event.key === "u" || event.key === "Backspace") && root.value !== "") zoom(parentOf(root.value))
  else if (event.key === "m" && node?.memory && !node.memory.endedAt)
    startBulk("move", actedOn(node.memory.id))
  else if (event.key === "Delete" && node?.memory && !node.memory.endedAt)
    void forget(actedOn(node.memory.id))
  else if (event.key === "o" && node?.memory) openMemory(node.memory.id)
  else return
  event.preventDefault()
}

/**
 * The table takes Esc to clear the selection. A press on a row selects it, so with the detail open that
 * would cost a second Esc to close it; only a selection of several is cleared first.
 */
function onTreeEscape(event: KeyboardEvent) {
  if ((event.target as HTMLElement).closest(".table__row") === null) return
  if (open.value === undefined || selected.value.length > 1) return
  closeDetail()
  event.preventDefault()
  event.stopPropagation()
}

// Keys anywhere on the page: `/` to search, `?` for the list of keys, Esc to close what is open.
useHotkey("/", () => searchRef.value?.focus())
useHotkey("?", () => (keysOpen.value = true))
useHotkey(
  "escape",
  (event) => {
    if (event.target === searchRef.value && search.value !== "") search.value = ""
    else if (adding.value !== undefined && (event.target as HTMLElement).closest("form")) stopAdding()
    else closeDetail()
  },
  {
    inFields: true,
    when: () => open.value !== undefined || search.value !== "" || adding.value !== undefined,
  },
)

const shortcuts = [
  {
    title: "Tree",
    rows: [
      { name: "Move up or down", keys: ["↑", "↓"], alt: ["K", "J"] },
      { name: "Open a path, then go into the row", keys: ["→"], alt: ["L"] },
      { name: "Close a path, or go out to its parent", keys: ["←"], alt: ["H"] },
      { name: "Open the paths beside this one", keys: ["*"] },
      { name: "First or last row", keys: ["Home", "End"] },
      { name: "Open a memory, or a path", keys: ["Enter"] },
      { name: "Actions on the row", keys: ["Shift", "F10"] },
    ],
  },
  {
    title: "Selection",
    rows: [
      { name: "Add or leave out a memory, or all in a path", keys: ["Space"] },
      { name: "Select on the way", keys: ["Shift", "↑"], alt: ["Shift", "↓"] },
      { name: "Select to the first or last row", keys: ["Shift", "Home"], alt: ["Shift", "End"] },
      { name: "Select every memory shown", keys: ["Ctrl", "A"] },
      { name: "Clear", keys: ["Esc"] },
    ],
  },
  {
    title: "Paths",
    rows: [
      { name: "Show only this path", keys: ["Z"] },
      { name: "Back up one level", keys: ["U"] },
      { name: "New memory here", keys: ["N"] },
      { name: "Preview what a session here starts with", keys: ["P"] },
    ],
  },
  {
    title: "Memories",
    rows: [
      { name: "Move", keys: ["M"] },
      { name: "Forget", keys: ["Del"] },
      { name: "Back, forward", keys: ["Alt", "←"], alt: ["Alt", "→"] },
      { name: "Close the detail", keys: ["Esc"] },
    ],
  },
  {
    title: "Anywhere",
    rows: [
      { name: "Search", keys: ["/"] },
      { name: "This list", keys: ["?"] },
    ],
  },
]

onMounted(() => {
  fromAddress()
  history.replaceState({ mmem: 0 }, "", address())
  window.addEventListener("popstate", onPopState)
  if (open.value !== undefined) {
    const id = open.value
    // The tree is drawn after the first load; the open memory is shown in it then.
    const stop = watch(byKey, (map) => {
      if (map.has(memoryKey(id))) void reveal(memoryKey(id), false)
      stop()
    })
  }
})
onUnmounted(() => {
  window.removeEventListener("popstate", onPopState)
})
</script>

<template>
  <div class="flex">
    <section class="page relative h-full min-w-0 flex-1">
      <div class="page-top">
        <header class="page-header">
          <div class="page-header__title min-w-0">
            <RButton
              class="shell__menu"
              icon="i-jannchie-menu"
              label="Menu"
              size="sm"
              @click="sidebar.show"
            />
            <nav class="breadcrumb" aria-label="Root">
              <ol>
                <li>
                  <h1 class="page-title">
                    <button v-if="root !== ''" type="button" class="breadcrumb__item" @click="zoom('')">
                      Memories
                    </button>
                    <span v-else class="breadcrumb__item" aria-current="page">Memories</span>
                  </h1>
                </li>
                <li v-for="(crumb, i) in crumbs" :key="crumb.path">
                  <button
                    v-if="i < crumbs.length - 1"
                    type="button"
                    class="breadcrumb__item"
                    @click="zoom(crumb.path)"
                  >
                    {{ crumb.name }}
                  </button>
                  <span v-else class="breadcrumb__item" aria-current="page">{{ crumb.name }}</span>
                </li>
              </ol>
            </nav>
            <span class="page-header__meta num">{{ liveCount }}</span>
          </div>
          <div class="page-header__actions">
            <RButton icon="i-jannchie-keyboard" label="Keyboard shortcuts" @click="keysOpen = true" />
            <RButton v-tooltip="`At ${target}`" icon="i-jannchie-eye" @click="showPreview()">Preview</RButton>
            <RButton variant="primary" icon="i-jannchie-plus" @click="startAdding()">New memory</RButton>
          </div>
        </header>

        <div class="page-toolbar">
          <label class="search-field">
            <span class="i-jannchie-search" aria-hidden="true" />
            <input
              ref="search"
              v-model="search"
              class="search-field__input"
              type="search"
              placeholder="Search"
              aria-label="Search"
            />
          </label>
          <div class="flex flex-wrap gap-2" role="group" aria-label="Show">
            <button type="button" class="chip" :aria-pressed="showEnded" @click="showEnded = !showEnded">
              Ended
            </button>
            <button type="button" class="chip" :aria-pressed="unused" @click="unused = !unused">
              Never recalled
            </button>
          </div>
          <div class="ml-auto flex gap-1">
            <RButton
              variant="ghost"
              icon="i-jannchie-corner-left-up"
              label="Up one level"
              :disabled="root === ''"
              @click="zoom(parentOf(root))"
            />
            <RButton
              variant="ghost"
              icon="i-jannchie-chevrons-up-down"
              label="Expand all"
              @click="expandAll"
            />
            <RButton
              variant="ghost"
              icon="i-jannchie-chevrons-down-up"
              label="Collapse all"
              @click="collapseAll"
            />
          </div>
        </div>
      </div>

      <div class="page-body min-h-0 scroll-pb-20 overflow-y-auto pb-20 pt-0">
        <RTable
          ref="tree"
          v-model:sort="sort"
          v-model:expanded="expanded"
          v-model:current="current"
          v-model:selected="selectedKeys"
          :columns="columns"
          :rows="nodes"
          label="Memories"
          selectable
          sticky
          :expand-all="filtered"
          :insert-at="insertAt"
          @activate="onActivate"
          @menu="onMenu"
          @keydown="onTreeKey"
          @keydown.esc.capture="onTreeEscape"
        >
          <template #cell-name="{ row }">
            <span :class="!row.memory && 'font-medium'">{{ row.label }}</span>
            <span v-if="row.lines" class="num ml-1.5 text-xs text-text-3">+{{ row.lines }}</span>
          </template>
          <template #cell-id="{ row }">
            <span class="font-mono text-xs">{{ row.id }}</span>
          </template>
          <template #actions="{ row }">
            <!-- Both are in the menu too, so a narrow window leaves the room to the name. -->
            <template v-if="row.children">
              <RButton
                class="max-md:hidden"
                size="sm"
                variant="ghost"
                icon="i-jannchie-plus"
                label="New memory here"
                @click="startAdding(row.path)"
              />
              <RButton
                class="max-md:hidden"
                size="sm"
                variant="ghost"
                icon="i-jannchie-focus"
                label="Show only this path"
                @click="zoom(row.path)"
              />
            </template>
            <RButton
              size="sm"
              variant="ghost"
              icon="i-jannchie-dots"
              label="More"
              @click="openFromAnchor($event.currentTarget as HTMLElement, menuItems(row))"
            />
          </template>
          <template #insert>
            <form class="flex min-w-0 flex-1 items-center gap-2" @submit.prevent="add">
              <input
                ref="draft"
                v-model="draft"
                class="input input--sm min-w-0 flex-1"
                :placeholder="`New memory at ${adding}`"
                aria-label="New memory"
              />
              <RButton size="sm" variant="primary" type="submit" :disabled="draft.trim() === ''">Add</RButton>
              <RButton size="sm" variant="ghost" icon="ri ri-x" label="Cancel" @click="stopAdding" />
            </form>
          </template>
        </RTable>

        <div v-if="nodes.length === 0 && adding === undefined" class="empty-state">
          <span class="empty-icon"><span class="i-jannchie-brain" aria-hidden="true" /></span>
          <p class="empty-title">No memories</p>
        </div>
      </div>

      <!-- Over the foot of the table, so the rows stay where they are while they are selected. One memory
           alone has its menu and keys. -->
      <div
        v-if="selected.length > 1"
        class="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-[var(--page-pad)]"
      >
        <div
          class="popover pointer-events-auto flex flex-wrap items-center gap-2 py-2 pl-4 pr-2"
          role="group"
          aria-label="Selected memories"
        >
          <span class="num mr-2">{{ selected.length }} selected</span>
          <RButton size="sm" @click="startBulk('move')">Move</RButton>
          <RButton size="sm" @click="startBulk('merge')">Merge</RButton>
          <RButton size="sm" @click="forget(selected)">Forget</RButton>
          <RButton size="sm" variant="danger" @click="purge(selected)">Delete</RButton>
          <RButton size="sm" variant="ghost" @click="selectedKeys = []">Clear</RButton>
        </div>
      </div>
    </section>

    <template v-if="open">
      <RResizeHandle
        v-if="!narrow"
        v-model="detailWidth"
        label="Detail width"
        side="end"
        :min="320"
        :max="720"
        :default-width="440"
        :snap="16"
        storage-key="mmem:detail"
      />
      <MemoryDetail
        :id="open"
        :paths="pathOptions"
        :has-prev="neighbour(-1) !== undefined"
        :has-next="neighbour(1) !== undefined"
        :can-back="depth > 0"
        :can-forward="depth < furthest"
        :narrow="narrow"
        :style="narrow ? undefined : { width: `${detailWidth}px` }"
        @close="closeDetail"
        @open="openMemory($event)"
        @step="stepTo"
        @reveal="reveal($event)"
        @zoom="zoom"
        @back="goBack"
        @forward="goForward"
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
      :title="
        bulk.kind === 'merge'
          ? `Merge ${counted(bulk.ids.length)} into one`
          : `Move ${counted(bulk.ids.length)}`
      "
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

    <!-- Keys -->
    <RDialog v-model:open="keysOpen" title="Keyboard shortcuts" close-label="Close">
      <section v-for="group in shortcuts" :key="group.title" class="section">
        <h3 class="group-label">{{ group.title }}</h3>
        <dl class="shortcuts">
          <div v-for="row in group.rows" :key="row.name" class="shortcuts__row">
            <dt>{{ row.name }}</dt>
            <dd>
              <kbd v-for="cap in row.keys" :key="cap" class="kbd">{{ cap }}</kbd>
              <template v-if="row.alt">
                <span>/</span>
                <kbd v-for="cap in row.alt" :key="cap" class="kbd">{{ cap }}</kbd>
              </template>
            </dd>
          </div>
        </dl>
      </section>
    </RDialog>
  </div>
</template>
