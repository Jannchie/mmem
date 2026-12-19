<script setup lang="ts">
import { type EventKind, type SessionEvent, titleOf } from "./api"

defineProps<{ events: SessionEvent[] }>()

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
  <!-- What a session was shown and did, newest first. -->
  <ol class="flex flex-col gap-2">
    <li v-for="(event, index) in events" :key="index" class="flex gap-3">
      <span class="w-16 shrink-0 text-text-3">{{ KIND[event.kind] }}</span>
      <div class="min-w-0">
        <div class="wrap-anywhere" :class="event.endedAt && 'text-text-3 line-through'">
          {{ event.text == null ? "(deleted)" : titleOf(event.text) }}
        </div>
        <div class="wrap-anywhere font-mono text-xs text-text-3">{{ event.memoryId }} · {{ event.path }}</div>
      </div>
    </li>
  </ol>
</template>
