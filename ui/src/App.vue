<script setup lang="ts">
import {
  RButton,
  RConfirmHost,
  RResizeHandle,
  RSegmented,
  RToastHost,
  type SegmentedOption,
  useScheme,
  useToast,
  vTooltip,
} from "@roku-ui/vue"
import { onMounted, onUnmounted, ref, watch } from "vue"

import { api, error, hasToken } from "./api"
import MemoriesView from "./MemoriesView.vue"
import SessionsView from "./SessionsView.vue"
import StatsView from "./StatsView.vue"

// Light and dark follow the system.
useScheme()

type View = "Memories" | "Sessions" | "Stats"
const views: (SegmentedOption<View> & { icon: string })[] = [
  { value: "Memories", label: "Memories", icon: "i-jannchie-brain" },
  { value: "Sessions", label: "Sessions", icon: "i-jannchie-history" },
  { value: "Stats", label: "Stats", icon: "i-jannchie-chart-column" },
]
const view = ref<View | null>("Memories")
const sidebar = ref(248)
const file = ref("")
const release = ref<{ version: string; newer?: string }>()

// A call that failed says so in a toast, whichever view made it.
const toast = useToast()
watch(error, (message) => {
  if (message === undefined) return
  toast.show({ message, tone: "danger", icon: "i-jannchie-alert-circle", duration: 6000 })
  error.value = undefined
})

// Polling only moves the shared revision; views reload when it does. Hidden tabs do not poll.
let timer: ReturnType<typeof setInterval> | undefined
const poll = () => {
  if (document.visibilityState === "visible")
    void api.rev().then(
      (result) => (file.value = result.file),
      () => {},
    )
}
onMounted(() => {
  if (!hasToken) return
  poll()
  timer = setInterval(poll, 2000)
  // The server asks npm in the background; by a few seconds in it knows.
  setTimeout(
    () =>
      void api.version().then(
        (result) => (release.value = result),
        () => {},
      ),
    4000,
  )
  document.addEventListener("visibilitychange", poll)
})
onUnmounted(() => {
  clearInterval(timer)
  document.removeEventListener("visibilitychange", poll)
})
</script>

<template>
  <div class="shell" :style="{ '--sidebar-w': `${sidebar}px` }">
    <aside class="shell__side">
      <div class="h-9 px-3 flex shrink-0 items-center">
        <span class="text-[0.9375rem] font-medium">mmem</span>
      </div>

      <nav class="flex shrink-0 flex-col gap-px">
        <RButton
          v-for="item in views"
          :key="item.value"
          variant="ghost"
          :icon="item.icon"
          class="justify-start"
          :aria-current="view === item.value ? 'page' : undefined"
          @click="view = item.value"
        >
          {{ item.label }}
        </RButton>
      </nav>

      <!-- A view puts what it adds to the sidebar here: the paths of the memories. -->
      <div id="mmem-side" class="flex min-h-0 flex-1 flex-col" />

      <div class="flex shrink-0 flex-col gap-2 px-1 pb-1">
        <div v-if="release?.newer" v-tooltip="`This is ${release.version}`" class="callout callout--warning">
          <span class="i-jannchie-info" aria-hidden="true" />
          <div>
            mmem <span class="num">{{ release.newer }}</span> is out. Run
            <code class="font-mono">mmem update</code>
          </div>
        </div>
        <span v-if="file" v-tooltip="file" class="truncate px-2 font-mono text-xs text-text-3">{{
          file
        }}</span>
      </div>
    </aside>

    <RResizeHandle v-model="sidebar" label="Sidebar width" :min="184" :max="480" storage-key="mmem:sidebar" />

    <main class="shell__panel flex flex-col">
      <!-- Below 768px the sidebar is gone: the views are chosen here instead. -->
      <div class="shrink-0 px-[var(--page-pad)] pt-3 md:hidden">
        <RSegmented v-model="view" :options="views" label="View" wide />
      </div>

      <div v-if="!hasToken" class="empty-state flex-1">
        <span class="empty-icon"><span class="i-jannchie-key" aria-hidden="true" /></span>
        <p class="empty-title">No access token</p>
        <p class="empty-text">
          Open the link that <code class="font-mono">mmem ui</code> printed: it carries the access token.
        </p>
      </div>
      <MemoriesView v-else-if="view === 'Memories'" class="min-h-0 flex-1" />
      <SessionsView v-else-if="view === 'Sessions'" class="min-h-0 flex-1" />
      <StatsView v-else class="min-h-0 flex-1" />
    </main>
  </div>

  <RToastHost />
  <RConfirmHost confirm-label="Confirm" cancel-label="Cancel" />
</template>
