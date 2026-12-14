<script setup lang="ts">
import { ref, watch } from "vue"

import { ago, api, type EventKind, type MemoryDetail, rev, titleOf } from "./api"

const props = defineProps<{ id: string }>()
const emit = defineEmits<{ close: []; open: [id: string] }>()

const detail = ref<MemoryDetail>()
const text = ref("")
const path = ref("")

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
  emit("open", next.id)
}
async function forget() {
  await api.forget([props.id])
}
async function restore() {
  await api.restore(props.id)
}
async function purge() {
  if (!confirm("Delete this memory for good? Its text and history cannot be recovered.")) return
  await api.purge([props.id])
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
  <aside class="flex flex-col bg-white dark:bg-stone-900 min-h-0">
    <div class="flex items-center h-11 px-4 border-b hairline">
      <span class="font-mono text-sm">{{ id }}</span>
      <span
        v-if="detail?.memory.endedAt"
        class="ml-2 text-xs px-1.5 py-0.5 rounded bg-stone-200 dark:bg-stone-800"
      >
        ended {{ detail.memory.endedAt }}
      </span>
      <button class="ml-auto muted cursor-pointer" @click="emit('close')">Close</button>
    </div>

    <div v-if="detail" class="flex-1 overflow-y-auto p-4 flex flex-col gap-5 text-sm">
      <form class="flex flex-col gap-2" @submit.prevent="save">
        <textarea
          v-model="text"
          :rows="Math.min(24, Math.max(4, text.split('\n').length + 1))"
          class="field h-auto py-2 leading-relaxed"
          :disabled="!!detail.memory.endedAt"
        />
        <input v-model="path" class="field font-mono text-xs" :disabled="!!detail.memory.endedAt" />
        <div class="flex gap-2">
          <template v-if="!detail.memory.endedAt">
            <button class="btn-primary" :disabled="!dirty()">Save as new version</button>
            <button type="button" class="btn" @click="forget">Forget</button>
          </template>
          <button v-else type="button" class="btn" @click="restore">Restore</button>
          <button type="button" class="btn-danger ml-auto" @click="purge">Delete</button>
        </div>
      </form>

      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt class="muted">Written</dt>
        <dd class="m-0 tabular-nums">
          {{ detail.memory.createdAt }} by {{ detail.memory.source ?? "unknown" }}
        </dd>
        <dt class="muted">Shown</dt>
        <dd class="m-0 tabular-nums">{{ detail.memory.shownCount }} times</dd>
        <dt class="muted">Recalled</dt>
        <dd class="m-0 tabular-nums">
          {{ detail.memory.recallCount }} times<template v-if="detail.memory.lastRecalledAt"
            >, last {{ ago(detail.memory.lastRecalledAt) }}</template
          >
        </dd>
      </dl>

      <section v-if="detail.replaces.length > 0 || detail.replacedBy || detail.memory.endedBy === 'forget'">
        <h3 class="text-xs muted font-normal mb-1.5 mt-0">History</h3>
        <button
          v-if="detail.replacedBy"
          class="w-full text-left p-2 rounded-md border hairline mb-1.5 cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800"
          @click="emit('open', detail.replacedBy.id)"
        >
          <div class="text-xs muted">
            Replaced by <span class="font-mono">{{ detail.replacedBy.id }}</span>
          </div>
          <div>{{ titleOf(detail.replacedBy.text) }}</div>
        </button>
        <div v-else-if="detail.memory.endedBy === 'forget'" class="text-xs muted mb-1.5">
          Forgotten, not replaced.
        </div>
        <button
          v-for="old in detail.replaces"
          :key="old.id"
          class="w-full text-left p-2 rounded-md border hairline mb-1.5 cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800"
          @click="emit('open', old.id)"
        >
          <div class="text-xs muted">
            Replaces <span class="font-mono">{{ old.id }}</span> · {{ old.createdAt }}
          </div>
          <div class="line-through muted">{{ titleOf(old.text) }}</div>
        </button>
      </section>

      <section>
        <h3 class="text-xs muted font-normal mb-1.5 mt-0">Seen by sessions</h3>
        <p v-if="detail.events.length === 0" class="muted m-0">No session has seen it yet.</p>
        <ol class="list-none m-0 p-0 flex flex-col gap-1">
          <li v-for="(event, index) in detail.events" :key="index" class="flex gap-2">
            <span class="w-20 shrink-0 muted tabular-nums">{{ ago(event.at) }}</span>
            <span class="flex-1">{{ KIND[event.kind] }}</span>
            <span class="font-mono text-xs muted truncate max-w-28" :title="event.session">{{
              event.session.slice(0, 8)
            }}</span>
          </li>
        </ol>
      </section>
    </div>
  </aside>
</template>
