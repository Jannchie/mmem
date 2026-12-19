<script setup lang="ts">
import {
  type ComboboxOption,
  RButton,
  RCombobox,
  RDialog,
  useAutosize,
  useConfirm,
  useToast,
  vTooltip,
} from "@roku-ui/vue"
import { computed, ref, useTemplateRef, watch } from "vue"

import { ago, api, type EventKind, type MemoryDetail, rev, titleOf } from "./api"

const props = defineProps<{
  id: string
  /** The paths there are, offered where the memory's path is edited. */
  paths: ComboboxOption[]
  /** Whether the tree has a memory before or after this one. */
  hasPrev?: boolean
  hasNext?: boolean
  /** Whether Back and Forward lead anywhere. */
  canBack?: boolean
  canForward?: boolean
  /** Nothing fits beside the tree: the detail is a drawer over it. */
  narrow?: boolean
}>()
const emit = defineEmits<{
  close: []
  open: [id: string]
  /** The memory before (-1) or after (1) in the tree. */
  step: [step: 1 | -1]
  /** Show this row in the tree. */
  reveal: [key: string]
  /** Show only this path in the tree. */
  zoom: [path: string]
  back: []
  forward: []
}>()

/** The memory's path, a part at a time. */
const crumbs = computed(() => {
  const parts = (detail.value?.memory.path ?? "").split("/")
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }))
})

const detail = ref<MemoryDetail>()
const text = ref("")
const path = ref("")
// The text area is as tall as the memory, up to a share of the window.
useAutosize(useTemplateRef<HTMLTextAreaElement>("area"), text)

const { confirm } = useConfirm()
const toast = useToast()

async function load() {
  detail.value = await api.memory(props.id)
  text.value = detail.value.memory.text
  path.value = detail.value.memory.path
}
watch([() => props.id, rev], () => void load(), { immediate: true })

const dirty = () =>
  detail.value !== undefined &&
  (text.value.trim() !== detail.value.memory.text || path.value.trim() !== detail.value.memory.path)

async function save() {
  const next = await api.supersede([props.id], path.value, text.value)
  toast.show("Saved as a new version")
  emit("open", next.id)
}
async function forget() {
  await api.forget([props.id])
  toast.show("Forgotten")
}
async function restore() {
  await api.restore(props.id)
  toast.show("Restored")
}
async function purge() {
  const sure = await confirm({
    title: "Delete this memory for good?",
    message: "Its text and history cannot be recovered.",
    confirmLabel: "Delete",
    danger: true,
  })
  if (!sure) return
  await api.purge([props.id])
  toast.show("Deleted")
  emit("close")
}

const KIND: Record<EventKind, string> = {
  shown: "listed",
  recalled: "found by a search",
  opened: "opened",
  similar: "shown as similar",
  notified: "shown in an update",
  written: "written",
  replaced: "replaced",
  forgotten: "forgotten",
}
</script>

<template>
  <component
    :is="narrow ? RDialog : 'aside'"
    v-bind="
      narrow
        ? {
            open: true,
            title: detail ? titleOf(detail.memory.text) : id,
            placement: 'right',
            closeLabel: 'Close',
          }
        : { class: 'side-pane', 'aria-label': 'Memory' }
    "
    @update:open="emit('close')"
  >
    <div class="side-pane__head" :class="narrow && 'min-h-0 px-0 pb-2'">
      <RButton
        variant="ghost"
        size="sm"
        icon="i-jannchie-arrow-left"
        label="Back"
        :disabled="!canBack"
        @click="emit('back')"
      />
      <RButton
        variant="ghost"
        size="sm"
        icon="i-jannchie-arrow-right"
        label="Forward"
        :disabled="!canForward"
        @click="emit('forward')"
      />
      <span class="mx-1 h-4 w-px bg-line" aria-hidden="true" />
      <RButton
        variant="ghost"
        size="sm"
        icon="i-jannchie-chevron-up"
        label="Previous memory"
        :disabled="!hasPrev"
        @click="emit('step', -1)"
      />
      <RButton
        variant="ghost"
        size="sm"
        icon="i-jannchie-chevron-down"
        label="Next memory"
        :disabled="!hasNext"
        @click="emit('step', 1)"
      />
      <span class="ml-2 font-mono text-xs text-text-3 max-md:hidden">{{ id }}</span>
      <RButton :copy="id" label="Copy id" copied-label="Copied" size="sm" variant="ghost" />
      <span class="ml-auto" aria-hidden="true" />
      <!-- As a drawer the detail covers the tree, so there is nothing to show it in. -->
      <RButton
        v-if="!narrow"
        variant="ghost"
        size="sm"
        icon="i-jannchie-locate"
        label="Show in the tree"
        @click="emit('reveal', 'm:' + id)"
      />
      <RButton v-if="!narrow" variant="ghost" size="sm" icon="ri ri-x" label="Close" @click="emit('close')" />
    </div>

    <div
      v-if="detail"
      class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 pb-2"
      :class="!narrow && 'px-4'"
    >
      <nav class="breadcrumb breadcrumb--sm breadcrumb--wrap" aria-label="Path">
        <ol>
          <li v-for="crumb in crumbs" :key="crumb.path">
            <button
              v-tooltip="'Show in the tree'"
              type="button"
              class="breadcrumb__item"
              @click="emit('reveal', 'f:' + crumb.path)"
              @dblclick="emit('zoom', crumb.path)"
            >
              {{ crumb.name }}
            </button>
          </li>
        </ol>
      </nav>
      <span v-if="detail.memory.endedAt" class="chip chip--sm num">ended {{ detail.memory.endedAt }}</span>
    </div>

    <div v-if="detail" class="flex flex-col gap-6" :class="!narrow && 'side-pane__body'">
      <form class="flex flex-col gap-2" @submit.prevent="save">
        <textarea
          ref="area"
          v-model="text"
          rows="4"
          class="input max-h-[60vh] leading-relaxed"
          aria-label="Text"
          :disabled="!!detail.memory.endedAt"
        />
        <RCombobox
          v-model="path"
          :options="paths"
          label="Path"
          class="font-mono"
          spellcheck="false"
          :disabled="!!detail.memory.endedAt"
        />
        <div class="mt-1 flex flex-wrap gap-2">
          <template v-if="!detail.memory.endedAt">
            <RButton variant="primary" type="submit" :disabled="!dirty()">Save as new version</RButton>
            <RButton @click="forget">Forget</RButton>
          </template>
          <RButton v-else @click="restore">Restore</RButton>
          <RButton variant="danger" class="ml-auto" @click="purge">Delete</RButton>
        </div>
      </form>

      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt class="text-text-3">Written</dt>
        <dd class="num">{{ detail.memory.createdAt }} by {{ detail.memory.source ?? "unknown" }}</dd>
        <dt class="text-text-3">Shown</dt>
        <dd class="num">{{ detail.memory.shownCount }} times</dd>
        <dt class="text-text-3">Recalled</dt>
        <dd class="num">
          {{ detail.memory.recallCount }} times<template v-if="detail.memory.lastRecalledAt"
            >, last {{ ago(detail.memory.lastRecalledAt) }}</template
          >
        </dd>
      </dl>

      <section v-if="detail.replaces.length > 0 || detail.replacedBy || detail.memory.endedBy === 'forget'">
        <h3 class="group-label mb-1.5">History</h3>
        <p v-if="!detail.replacedBy && detail.memory.endedBy === 'forget'" class="mb-1.5 text-text-3">
          Forgotten, not replaced.
        </p>
        <div class="list">
          <button
            v-if="detail.replacedBy"
            type="button"
            class="list-row"
            @click="emit('open', detail.replacedBy.id)"
          >
            <span class="list-row__main">
              <span class="list-row__sub">
                Replaced by <span class="font-mono">{{ detail.replacedBy.id }}</span>
              </span>
              <span class="list-row__title">{{ titleOf(detail.replacedBy.text) }}</span>
            </span>
          </button>
          <button
            v-for="old in detail.replaces"
            :key="old.id"
            type="button"
            class="list-row"
            @click="emit('open', old.id)"
          >
            <span class="list-row__main">
              <span class="list-row__sub num">
                Replaces <span class="font-mono">{{ old.id }}</span> · {{ old.createdAt }}
              </span>
              <span class="list-row__title line-through">{{ titleOf(old.text) }}</span>
            </span>
          </button>
        </div>
      </section>

      <section>
        <h3 class="group-label mb-1.5">Seen by sessions</h3>
        <p v-if="detail.events.length === 0" class="text-text-3">No session has seen it yet.</p>
        <ol class="flex flex-col gap-1">
          <li v-for="(event, index) in detail.events" :key="index" class="flex gap-2">
            <span class="num w-20 shrink-0 text-text-3">{{ ago(event.at) }}</span>
            <span class="flex-1 text-text-2">{{ KIND[event.kind] }}</span>
            <span v-tooltip="event.session" class="max-w-28 truncate font-mono text-xs text-text-3">{{
              event.session.slice(0, 8)
            }}</span>
          </li>
        </ol>
      </section>
    </div>
  </component>
</template>
