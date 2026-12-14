<script setup lang="ts">
import { ref, watch } from "vue"

import { ago, api, type EventKind, rev, type SessionEvent, type SessionRow, titleOf } from "./api"

const sessions = ref<SessionRow[]>([])
const open = ref<string>()
const events = ref<SessionEvent[]>([])

async function load() {
  sessions.value = await api.sessions()
  if (open.value !== undefined) events.value = await api.session(open.value)
}
watch(rev, () => void load(), { immediate: true })
watch(open, () => void load())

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
    <section class="flex-1 min-w-0 overflow-y-auto">
      <table class="w-full text-sm border-collapse">
        <thead class="sticky top-0 bg-stone-50 dark:bg-stone-950 text-left muted text-xs">
          <tr class="border-b hairline">
            <th class="pl-4 py-2 font-normal">Session</th>
            <th class="font-normal">Last seen</th>
            <th class="font-normal text-right">Shown</th>
            <th class="font-normal text-right">Recalled</th>
            <th class="font-normal text-right">Wrote</th>
            <th class="font-normal text-right">Ended</th>
            <th class="pr-4 font-normal text-right">Updates</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="session in sessions"
            :key="session.id"
            class="border-b hairline cursor-pointer hover:bg-white dark:hover:bg-stone-900"
            :class="open === session.id && 'bg-white dark:bg-stone-900'"
            @click="open = session.id"
          >
            <td class="pl-4 py-2 font-mono text-xs">{{ session.id }}</td>
            <td class="muted tabular-nums">{{ ago(session.seenAt) }}</td>
            <td class="text-right tabular-nums">{{ session.shown }}</td>
            <td class="text-right tabular-nums">{{ session.recalled }}</td>
            <td class="text-right tabular-nums">{{ session.written }}</td>
            <td class="text-right tabular-nums">{{ session.ended }}</td>
            <td class="pr-4 text-right tabular-nums">{{ session.notified }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="sessions.length === 0" class="text-center muted text-sm py-16">No sessions yet.</p>
    </section>

    <aside
      v-if="open"
      class="w-[460px] shrink-0 border-l hairline bg-white dark:bg-stone-900 flex flex-col min-h-0"
    >
      <div class="flex items-center h-11 px-4 border-b hairline">
        <span class="font-mono text-xs truncate">{{ open }}</span>
        <button class="ml-auto muted cursor-pointer" @click="open = undefined">Close</button>
      </div>
      <ol class="flex-1 overflow-y-auto list-none m-0 p-4 flex flex-col gap-2 text-sm">
        <li v-for="(event, index) in events" :key="index" class="flex gap-3">
          <span class="w-16 shrink-0 muted">{{ KIND[event.kind] }}</span>
          <div class="min-w-0">
            <div :class="event.endedAt && 'line-through muted'">
              {{ event.text == null ? "(deleted)" : titleOf(event.text) }}
            </div>
            <div class="font-mono text-xs muted">{{ event.memoryId }} · {{ event.path }}</div>
          </div>
        </li>
      </ol>
    </aside>
  </div>
</template>
