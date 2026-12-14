<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue"

import { api, error, hasToken } from "./api"
import MemoriesView from "./MemoriesView.vue"
import SessionsView from "./SessionsView.vue"
import StatsView from "./StatsView.vue"

const views = ["Memories", "Sessions", "Stats"] as const
const view = ref<(typeof views)[number]>("Memories")
const file = ref("")
const release = ref<{ version: string; newer?: string }>()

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
  <div class="h-full flex flex-col bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100">
    <header class="h-12 shrink-0 flex items-center gap-6 px-4 border-b hairline bg-white dark:bg-stone-900">
      <span class="font-semibold tracking-tight">mmem</span>
      <nav class="flex gap-1">
        <button
          v-for="name in views"
          :key="name"
          class="h-8 px-3 rounded-md text-sm cursor-pointer"
          :class="
            view === name
              ? 'bg-stone-200 dark:bg-stone-800 font-medium'
              : 'muted hover:bg-stone-100 dark:hover:bg-stone-800'
          "
          @click="view = name"
        >
          {{ name }}
        </button>
      </nav>
      <span
        v-if="release?.newer"
        class="ml-auto text-xs rounded-md px-2 py-1 bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300"
        :title="`This is ${release.version}`"
      >
        mmem {{ release.newer }} is out. Run <code class="font-mono">mmem update</code>
      </span>
      <span class="font-mono text-xs muted truncate" :class="{ 'ml-auto': !release?.newer }" :title="file">{{
        file
      }}</span>
    </header>

    <div
      v-if="error"
      class="px-4 py-2 text-sm bg-red-50 text-red-800 border-b border-red-200 dark:bg-red-950 dark:text-red-300 dark:border-red-900 flex"
    >
      <span class="flex-1">{{ error }}</span>
      <button class="cursor-pointer" @click="error = undefined">Dismiss</button>
    </div>

    <main v-if="!hasToken" class="flex-1 grid place-items-center muted text-sm">
      Open the link that <code class="font-mono mx-1">mmem ui</code> printed: it carries the access token.
    </main>
    <MemoriesView v-else-if="view === 'Memories'" class="flex-1 min-h-0" />
    <SessionsView v-else-if="view === 'Sessions'" class="flex-1 min-h-0" />
    <StatsView v-else class="flex-1 min-h-0" />
  </div>
</template>
