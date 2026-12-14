<script setup lang="ts">
import { computed, ref, watch } from "vue"

import { api } from "./api"

const props = defineProps<{ rev: number }>()
const stats = ref<any>()
watch(
  () => props.rev,
  async () => (stats.value = await api.stats()),
  { immediate: true },
)

const days = computed(() => [...(stats.value?.perDay ?? [])].reverse() as { day: string; written: number }[])
const peak = computed(() => Math.max(1, ...days.value.map((day) => day.written)))
const tiles = computed(() => [
  ["Live", stats.value?.totals.live ?? 0],
  ["Ended", stats.value?.totals.ended ?? 0],
  ["Never recalled", stats.value?.totals.neverRecalled ?? 0],
  ["Sessions", stats.value?.totals.sessions ?? 0],
])
</script>

<template>
  <div class="overflow-y-auto p-6">
    <div v-if="stats" class="max-w-4xl flex flex-col gap-8">
      <div class="grid grid-cols-4 gap-3">
        <div
          v-for="[label, value] in tiles"
          :key="label"
          class="rounded-lg border hairline bg-white dark:bg-stone-900 p-4"
        >
          <div class="text-xs muted">{{ label }}</div>
          <div class="text-2xl font-semibold tabular-nums mt-1">{{ value }}</div>
        </div>
      </div>

      <section>
        <h3 class="text-sm font-medium mt-0 mb-3">Written per day</h3>
        <div v-if="days.length > 0" class="flex items-end gap-1 h-32">
          <div
            v-for="day in days"
            :key="day.day"
            class="flex-1 min-w-1 bg-stone-400 dark:bg-stone-600 rounded-t-sm"
            :style="{ height: `${(day.written / peak) * 100}%` }"
            :title="`${day.day}: ${day.written}`"
          />
        </div>
        <div v-if="days.length > 0" class="flex justify-between text-xs muted tabular-nums mt-1">
          <span>{{ days[0]?.day }}</span>
          <span>{{ days.at(-1)?.day }}</span>
        </div>
      </section>

      <div class="grid grid-cols-2 gap-8">
        <section>
          <h3 class="text-sm font-medium mt-0 mb-3">Written by</h3>
          <div v-for="row in stats.sources" :key="row.source" class="flex text-sm py-1 border-b hairline">
            <span class="flex-1">{{ row.source }}</span>
            <span class="tabular-nums">{{ row.n }}</span>
          </div>
        </section>
        <section>
          <h3 class="text-sm font-medium mt-0 mb-3">Most recalled</h3>
          <p v-if="stats.mostRecalled.length === 0" class="text-sm muted m-0">Nothing recalled yet.</p>
          <div
            v-for="row in stats.mostRecalled"
            :key="row.id"
            class="flex gap-3 text-sm py-1 border-b hairline"
          >
            <span class="flex-1 min-w-0 truncate" :title="row.text">{{ row.text }}</span>
            <span class="tabular-nums">{{ row.recallCount }}</span>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
