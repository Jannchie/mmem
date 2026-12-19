<script setup lang="ts">
import {
  RButton,
  RDialog,
  RResizeHandle,
  RTable,
  type TableColumn,
  type TableRow,
  useHotkey,
  useMediaQuery,
  useSidebar,
} from "@roku-ui/vue"
import { computed, ref, watch } from "vue"

import { ago, api, rev, type SessionEvent, type SessionRow } from "./api"
import SessionEvents from "./SessionEvents.vue"

const sessions = ref<SessionRow[]>([])
/** The open session. */
const open = ref<string>()
/**
 * The table's current row. Not the open session itself: closing the drawer gives the row its focus back,
 * which makes it current again, and that must not open it again.
 */
const current = ref<string>()
// With the detail open, it follows the arrow keys.
watch(current, (key) => {
  if (open.value !== undefined && key !== undefined) open.value = key
})
/** A press on a row opens it; the table has made it current by then. */
function onPress(event: MouseEvent) {
  if ((event.target as Element).closest(".table__row") !== null) open.value = current.value
}
const events = ref<SessionEvent[]>([])
const detailWidth = ref(460)
const sidebar = useSidebar()
// Nothing fits beside the table on a phone: the detail is a drawer over it.
const narrow = useMediaQuery("(max-width: 767px)")

async function load() {
  sessions.value = await api.sessions()
  if (open.value !== undefined) events.value = await api.session(open.value)
}
watch(rev, () => void load(), { immediate: true })
watch(open, () => void load())

useHotkey("escape", () => (open.value = undefined), { when: () => open.value !== undefined })

type Row = TableRow & SessionRow & { seen: string }
const rows = computed<Row[]>(() =>
  sessions.value.map((session) => ({
    ...session,
    key: session.id,
    label: session.id,
    seen: ago(session.seenAt),
  })),
)
const columns: TableColumn[] = [
  { key: "name", title: "Session" },
  { key: "seen", title: "Last seen", width: "8rem", hideBelow: "sm" },
  { key: "shown", title: "Shown", width: "5.5rem", numeric: true },
  { key: "recalled", title: "Recalled", width: "5.5rem", numeric: true },
  { key: "written", title: "Wrote", width: "5.5rem", numeric: true, hideBelow: "md" },
  { key: "ended", title: "Ended", width: "5.5rem", numeric: true, hideBelow: "md" },
  { key: "notified", title: "Updates", width: "5.5rem", numeric: true, hideBelow: "lg" },
]
</script>

<template>
  <div class="flex">
    <section class="page h-full min-w-0 flex-1">
      <header class="page-header">
        <div class="page-header__title">
          <RButton class="shell__menu" icon="i-jannchie-menu" label="Menu" size="sm" @click="sidebar.show" />
          <h1 class="page-title">Sessions</h1>
          <span class="page-header__meta num">{{ sessions.length }}</span>
        </div>
      </header>

      <div class="page-body min-h-0 overflow-y-auto pt-0">
        <RTable
          v-model:current="current"
          :columns="columns"
          :rows="rows"
          label="Sessions"
          sticky
          @activate="open = $event.key"
          @click="onPress"
        >
          <template #cell-name="{ row }">
            <span class="font-mono text-xs">{{ row.label }}</span>
          </template>
          <template #cell-seen="{ row }">
            <span class="num text-text-3">{{ row.seen }}</span>
          </template>
        </RTable>
        <div v-if="sessions.length === 0" class="empty-state">
          <span class="empty-icon"><span class="i-jannchie-history" aria-hidden="true" /></span>
          <p class="empty-title">No sessions yet</p>
        </div>
      </div>
    </section>

    <template v-if="open && !narrow">
      <RResizeHandle
        v-model="detailWidth"
        label="Detail width"
        side="end"
        :min="320"
        :max="720"
        :default-width="460"
        :snap="16"
        storage-key="mmem:session"
      />
      <aside class="side-pane" :style="{ width: `${detailWidth}px` }" :aria-label="open">
        <div class="side-pane__head">
          <h2 class="side-pane__title font-mono text-xs">{{ open }}</h2>
          <RButton :copy="open" label="Copy id" copied-label="Copied" size="sm" />
          <RButton icon="ri ri-x" label="Close" @click="open = undefined" />
        </div>
        <div class="side-pane__body">
          <SessionEvents :events="events" />
        </div>
      </aside>
    </template>

    <RDialog
      :open="open !== undefined && narrow"
      :title="open ?? ''"
      placement="right"
      close-label="Close"
      @update:open="(next) => !next && (open = undefined)"
    >
      <template #header>
        <RButton v-if="open" :copy="open" label="Copy id" copied-label="Copied" size="sm" />
      </template>
      <SessionEvents :events="events" />
    </RDialog>
  </div>
</template>
