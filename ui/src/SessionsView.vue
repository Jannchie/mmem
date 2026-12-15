<script setup lang="ts">
import { hasOpenLayer, RButton, RResizeHandle } from "@roku-ui/vue"
import { onMounted, onUnmounted, ref, watch } from "vue"

import { ago, api, type EventKind, rev, type SessionEvent, type SessionRow, titleOf } from "./api"

const sessions = ref<SessionRow[]>([])
const open = ref<string>()
const events = ref<SessionEvent[]>([])
const detailWidth = ref(460)

async function load() {
  sessions.value = await api.sessions()
  if (open.value !== undefined) events.value = await api.session(open.value)
}
watch(rev, () => void load(), { immediate: true })
watch(open, () => void load())

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape" && !hasOpenLayer()) open.value = undefined
}
onMounted(() => window.addEventListener("keydown", onKey))
onUnmounted(() => window.removeEventListener("keydown", onKey))

const KIND: Record<EventKind, string> = {
  shown: "shown",
  recalled: "recalled",
  opened: "opened",
  similar: "similar",
  notified: "update",
  written: "wrote",
  replaced: "replaced",
  forgotten: "forgot",
}
</script>

<template>
  <div class="flex">
    <section class="page h-full min-w-0 flex-1">
      <header class="page-header">
        <div class="page-header__title">
          <h1 class="page-title">Sessions</h1>
          <span class="page-header__meta">{{ sessions.length }}</span>
        </div>
      </header>

      <div class="page-body min-h-0 overflow-y-auto pt-0">
        <table class="table sticky-head">
          <thead>
            <tr>
              <th>Session</th>
              <th>Last seen</th>
              <th class="table__num">Shown</th>
              <th class="table__num">Recalled</th>
              <th class="table__num">Wrote</th>
              <th class="table__num">Ended</th>
              <th class="table__num">Updates</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="session in sessions"
              :key="session.id"
              class="open-row"
              :class="open === session.id && 'open-row--open'"
              @click="open = session.id"
            >
              <td>
                <button type="button" class="text-left font-mono text-xs" @click.stop="open = session.id">
                  {{ session.id }}
                </button>
              </td>
              <td class="num whitespace-nowrap text-text-3">{{ ago(session.seenAt) }}</td>
              <td class="table__num">{{ session.shown }}</td>
              <td class="table__num">{{ session.recalled }}</td>
              <td class="table__num">{{ session.written }}</td>
              <td class="table__num">{{ session.ended }}</td>
              <td class="table__num">{{ session.notified }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="sessions.length === 0" class="empty-state">
          <p class="empty-title">No sessions yet</p>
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
        storage-key="mmem:session"
      />
      <aside class="side-pane" :style="{ width: `${detailWidth}px` }">
        <div class="side-pane__head">
          <span class="truncate font-mono text-xs">{{ open }}</span>
          <RButton :copy="open" label="Copy id" copied-label="Copied" size="sm" />
          <RButton class="ml-auto" icon="ri ri-x" label="Close" @click="open = undefined" />
        </div>
        <ol class="side-pane__body flex flex-col gap-2">
          <li v-for="(event, index) in events" :key="index" class="flex gap-3">
            <span class="w-16 shrink-0 text-text-3">{{ KIND[event.kind] }}</span>
            <div class="min-w-0">
              <div class="wrap-anywhere" :class="event.endedAt && 'text-text-3 line-through'">
                {{ event.text == null ? "(deleted)" : titleOf(event.text) }}
              </div>
              <div class="wrap-anywhere font-mono text-xs text-text-3">
                {{ event.memoryId }} · {{ event.path }}
              </div>
            </div>
          </li>
        </ol>
      </aside>
    </template>
  </div>
</template>
