<script setup lang="ts">
import { RButton, useSidebar, vTooltip } from "@roku-ui/vue"
import { computed, ref, watch } from "vue"

import { api, rev, type Stats, titleOf } from "./api"

const stats = ref<Stats>()
const sidebar = useSidebar()
watch(rev, async () => (stats.value = await api.stats()), { immediate: true })

const days = computed(() => [...(stats.value?.perDay ?? [])].reverse())
const peak = computed(() => Math.max(1, ...days.value.map((day) => day.written)))
const tiles = computed(() => [
  ["Live", stats.value?.totals.live ?? 0],
  ["Ended", stats.value?.totals.ended ?? 0],
  ["Never recalled", stats.value?.totals.neverRecalled ?? 0],
  ["Sessions", stats.value?.totals.sessions ?? 0],
])
</script>

<template>
  <div class="overflow-y-auto">
    <div class="page">
      <header class="page-header">
        <div class="page-header__title">
          <RButton class="shell__menu" icon="i-jannchie-menu" label="Menu" size="sm" @click="sidebar.show" />
          <h1 class="page-title">Stats</h1>
        </div>
      </header>

      <div v-if="stats" class="page-body max-w-4xl">
        <section class="section grid grid-cols-2 gap-3 md:grid-cols-4">
          <div v-for="[label, value] in tiles" :key="label" class="panel stat">
            <div class="stat__label">{{ label }}</div>
            <div class="stat__value">{{ value }}</div>
          </div>
        </section>

        <section class="section">
          <div class="section-head">
            <h2 class="section-title">Written per day</h2>
          </div>
          <template v-if="days.length > 0">
            <div class="bars">
              <div
                v-for="day in days"
                :key="day.day"
                v-tooltip="`${day.day}: ${day.written}`"
                class="bars__bar"
                :style="{ height: `${(day.written / peak) * 100}%` }"
              />
            </div>
            <div class="num mt-1 flex justify-between text-xs text-text-3">
              <span>{{ days[0]?.day }}</span>
              <span>{{ days.at(-1)?.day }}</span>
            </div>
          </template>
        </section>

        <div class="section grid gap-8 md:grid-cols-2">
          <section class="min-w-0">
            <div class="section-head">
              <h2 class="section-title">Written by</h2>
            </div>
            <table class="table">
              <tbody>
                <tr v-for="row in stats.sources" :key="row.source">
                  <td>{{ row.source }}</td>
                  <td class="table__num">{{ row.n }}</td>
                </tr>
              </tbody>
            </table>
          </section>
          <section class="min-w-0">
            <div class="section-head">
              <h2 class="section-title">Most recalled</h2>
            </div>
            <p v-if="stats.mostRecalled.length === 0" class="text-text-3">Nothing recalled yet.</p>
            <table v-else class="table table-fixed">
              <tbody>
                <tr v-for="row in stats.mostRecalled" :key="row.id">
                  <td v-tooltip="row.text" class="truncate">{{ titleOf(row.text) }}</td>
                  <td class="table__num w-16">{{ row.recallCount }}</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>
