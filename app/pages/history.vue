<script setup lang="ts">
import type { ConversationSummary, Segment } from '#shared/types'

const toast = useToast()
const query = ref('')
const items = ref<ConversationSummary[]>([])
const loading = ref(true)
const openId = ref<number | null>(null)
const openSegments = ref<Segment[]>([])
const confirmAll = ref(false)

async function load() {
  loading.value = true
  try {
    items.value = await $fetch('/api/conversations', { query: { q: query.value } })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not load history.'), color: 'error' })
  }
  finally {
    loading.value = false
  }
}

let debounce: ReturnType<typeof setTimeout>
watch(query, () => {
  clearTimeout(debounce)
  debounce = setTimeout(load, 300)
})

const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

const groups = computed(() => {
  const out: { day: string, items: ConversationSummary[] }[] = []
  for (const item of items.value) {
    const day = fmtDay.format(item.startedAt)
    const last = out[out.length - 1]
    if (last?.day === day) last.items.push(item)
    else out.push({ day, items: [item] })
  }
  return out
})

async function toggle(id: number) {
  if (openId.value === id) { openId.value = null; return }
  try {
    const conv = await $fetch<{ segments: Segment[] }>(`/api/conversations/${id}`)
    openSegments.value = conv.segments
    openId.value = id
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not open that conversation.'), color: 'error' })
  }
}

async function remove(id: number) {
  try {
    await $fetch(`/api/conversations/${id}`, { method: 'DELETE' })
    items.value = items.value.filter(i => i.id !== id)
    if (openId.value === id) openId.value = null
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not delete.'), color: 'error' })
  }
}

async function removeAll() {
  try {
    await $fetch('/api/conversations', { method: 'DELETE' })
    items.value = []
    openId.value = null
    confirmAll.value = false
    toast.add({ title: 'History deleted.' })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not delete.'), color: 'error' })
  }
}

// Sounds (a doorbell, laughter) are saved as their description in square brackets.
const isSound = (text: string) => text.startsWith('[') && text.endsWith(']')

const multiSpeaker = computed(() => new Set(openSegments.value.filter(s => hasSpeaker(s)).map(s => speakerKey(s))).size > 1 || openSegments.value.some(s => s.speakerName))

onMounted(load)
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div class="mx-auto max-w-3xl space-y-5 p-4">
      <div class="flex items-center gap-2">
        <UInput v-model="query" icon="i-lucide-search" placeholder="Search what was said" size="xl" class="flex-1" />
        <UButton v-if="items.length" icon="i-lucide-trash-2" color="error" variant="soft" size="xl" aria-label="Delete all history" @click="confirmAll = true" />
      </div>

      <p v-if="loading" class="text-muted">Loading…</p>
      <div v-else-if="!items.length" class="py-16 text-center text-muted">
        <UIcon name="i-lucide-history" class="mx-auto mb-3 size-12" />
        <p class="text-lg">{{ query ? 'Nothing matches that search.' : 'No saved conversations yet.' }}</p>
      </div>

      <section v-for="group in groups" :key="group.day" class="space-y-2">
        <h2 class="text-sm font-semibold uppercase tracking-wide text-muted">{{ group.day }}</h2>
        <div v-for="item in group.items" :key="item.id" class="rounded-lg border border-default">
          <div class="flex items-start gap-2 p-3">
            <button class="min-w-0 flex-1 text-left" @click="toggle(item.id)">
              <div class="text-sm text-muted">
                {{ fmtTime.format(item.startedAt) }} – {{ fmtTime.format(item.lastAt) }}
              </div>
              <div class="truncate text-lg">{{ item.preview }}</div>
            </button>
            <UButton :icon="openId === item.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" color="neutral" variant="ghost" :aria-label="openId === item.id ? 'Close' : 'Open'" @click="toggle(item.id)" />
            <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" aria-label="Delete conversation" @click="remove(item.id)" />
          </div>
          <div v-if="openId === item.id" class="space-y-3 border-t border-default p-3 text-xl leading-snug">
            <p v-for="seg in openSegments" :key="seg.id">
              <span class="mr-2 text-sm text-muted">
                {{ fmtTime.format(seg.at) }}<template v-if="multiSpeaker && hasSpeaker(seg)"> · {{ speakerLabel(seg) }}</template>
              </span>
              <span :class="{ 'italic text-muted': isSound(seg.text) }">{{ seg.text }}</span>
            </p>
          </div>
        </div>
      </section>
    </div>

    <UModal v-model:open="confirmAll" title="Delete all history?" description="Every saved conversation in your account will be removed. This cannot be undone.">
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" @click="confirmAll = false" />
        <UButton label="Delete everything" color="error" @click="removeAll" />
      </template>
    </UModal>
  </div>
</template>
