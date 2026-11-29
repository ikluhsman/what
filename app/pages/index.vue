<script setup lang="ts">
const cap = useCaptions()
const scroller = ref<HTMLElement>()
const pinned = ref(true)

const listening = computed(() => cap.status.value !== 'idle')
// Show labels once a second voice appears, or as soon as someone is recognised by name.
const speakers = computed(() => new Set(cap.lines.value.filter(l => hasSpeaker(l)).map(l => speakerKey(l))))
const showSpeakers = computed(() => speakers.value.size > 1 || cap.lines.value.some(l => l.speakerName))

const watching = computed(() => cap.watching.value)
const statusLabel = computed(() => ({
  idle: 'Stopped',
  connecting: 'Starting…',
  listening: 'Listening',
  reconnecting: 'Reconnecting…',
  watching: watching.value?.live ? `Showing ${watching.value.username}'s captions` : `Waiting for ${watching.value?.username} to start`
}[cap.status.value]))

// --- live sharing: who can read my captions, and whose I can read ---
interface Person { id: number, username: string, iShareWith: boolean, sharesWithMe: boolean, live: boolean, watchingMe: boolean }
const toast = useToast()
const live = ref<{ available: boolean, knownVoices: number, people: Person[] }>({ available: false, knownVoices: 0, people: [] })
const sharedWithMe = computed(() => live.value.people.filter(p => p.sharesWithMe))
const liveNow = computed(() => sharedWithMe.value.filter(p => p.live))
// Captions shared with this person appear by themselves. The offer below is
// only for someone whose captions were stopped here while they were still going.
const liveOffers = computed(() => listening.value ? [] : liveNow.value.filter(p => cap.declinedLive.value.includes(p.id)))
const watchingMe = computed(() => live.value.people.filter(p => p.watchingMe).map(p => p.username))
let liveTimer: ReturnType<typeof setInterval> | undefined

// --- what to listen to: everyone, only voices What? knows, or the television ---
const LISTEN_MODES = [
  { value: 'everyone', label: 'Everyone', icon: 'i-lucide-users', hint: 'Captions for everything that is heard.' },
  { value: 'known', label: 'Known voices', icon: 'i-lucide-user-check', hint: 'Only people who have taught What? their voice. The TV, radio and strangers are left out.' },
  { value: 'tv', label: 'TV', icon: 'i-lucide-tv', hint: 'Captions for a programme. Nothing is saved to history.' }
] as const
const tvMode = computed(() => cap.listenMode.value === 'tv' && !watching.value)

function chooseListen(mode: typeof LISTEN_MODES[number]) {
  if (mode.value === 'known' && !live.value.knownVoices) {
    toast.add({ title: 'What? does not know any voices yet.', description: 'Go to Settings, then "Teach What? my voice". After that this will show only the people it knows.', color: 'warning' })
    return
  }
  cap.setListenMode(mode.value)
  toast.add({ title: mode.label, description: mode.hint })
}

async function loadLive() {
  if (document.visibilityState !== 'visible') return
  try { live.value = await $fetch('/api/live') }
  catch { return /* keep what we have; the next tick retries */ }
  cap.autoWatch(liveNow.value)
}

async function setShare(person: Person, on: boolean) {
  try {
    await $fetch('/api/live/share', { method: 'PUT', body: { userId: person.id, on } })
    toast.add({ title: on ? `${person.username} can now read your captions while you are captioning.` : `${person.username} can no longer read your captions.` })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
  await loadLive()
}

const micItems = computed(() => [
  { label: 'Default microphone', value: 'default' },
  ...cap.devices.value.map((d, i) => ({ label: d.label || `Microphone ${i + 1}`, value: d.deviceId }))
    .filter(d => d.value !== 'default')
])
const micValue = computed({
  get: () => cap.deviceId.value || 'default',
  set: (v: string) => { cap.changeDevice(v === 'default' ? '' : v) }
})


function onScroll() {
  const el = scroller.value
  if (el) pinned.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}
function toBottom() {
  const el = scroller.value
  if (el) el.scrollTop = el.scrollHeight
  pinned.value = true
}
watch([() => cap.lines.value.length, () => cap.lines.value.at(-1)?.text, cap.interim], () => {
  if (pinned.value) nextTick(toBottom)
})

onMounted(() => {
  cap.refreshDevices()
  nextTick(toBottom)
  loadLive()
  liveTimer = setInterval(loadLive, 6000)
})
onBeforeUnmount(() => clearInterval(liveTimer))
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="relative min-h-0 flex-1">
      <div
        ref="scroller"
        class="h-full overflow-y-auto px-4 py-4 sm:px-8"
        aria-live="polite"
        @scroll.passive="onScroll"
      >
        <div
          v-if="!cap.lines.value.length && !cap.interim.value"
          class="flex h-full flex-col items-center justify-center gap-3 text-center text-muted"
        >
          <UIcon name="i-lucide-captions" class="size-14" />
          <p class="max-w-md text-xl">
            <template v-if="watching">{{ watching.live ? `Showing ${watching.username}'s captions. Words will appear here as people speak.` : `Waiting for ${watching.username} to press Start on their device.` }}</template>
            <template v-else>{{ listening ? 'Listening. Words will appear here as people speak.' : 'Press Start and set the device near whoever is talking.' }}</template>
          </p>
        </div>

        <div class="mx-auto max-w-5xl space-y-4 font-medium leading-snug" :style="{ fontSize: `${cap.fontSize.value}px` }">
          <template v-for="line in cap.lines.value" :key="line.id">
            <SoundLine v-if="line.sound" :label="line.sound" :text="line.text" :alert="line.alert" />
            <p
              v-else
              class="border-l-4 pl-3"
              :class="showSpeakers ? speakerColor(line) : 'border-transparent'"
            >
              <span v-if="showSpeakers && hasSpeaker(line)" class="mb-1 block text-sm font-normal uppercase tracking-wide text-muted">
                {{ speakerLabel(line) }}
              </span>
              {{ line.text }}
              <span v-if="line.open && cap.interim.value" class="caption-interim">{{ cap.interim.value }}</span>
            </p>
          </template>
          <p v-if="cap.interim.value && !cap.lines.value.at(-1)?.open" class="caption-interim border-l-4 border-transparent pl-3">
            {{ cap.interim.value }}
          </p>
        </div>
      </div>

      <UButton
        v-if="!pinned"
        class="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-lg"
        icon="i-lucide-arrow-down"
        label="Latest"
        size="lg"
        @click="toBottom"
      />
    </div>

    <UAlert
      v-if="cap.notice.value"
      class="mx-3 mb-2"
      color="warning"
      variant="subtle"
      icon="i-lucide-info"
      :title="cap.notice.value"
      :close="true"
      @update:open="cap.notice.value = ''"
    />

    <UAlert
      v-for="person in liveOffers"
      :key="person.id"
      class="mx-3 mb-2"
      color="primary"
      variant="subtle"
      icon="i-lucide-cast"
      :title="`${person.username} is sharing captions with you.`"
      :actions="[{ label: 'Show them here', size: 'xl', onClick: () => { cap.watch(person) } }]"
    />

    <footer class="shrink-0 border-t border-default px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2">
        <UButton
          :icon="listening ? 'i-lucide-square' : 'i-lucide-mic'"
          :label="listening ? 'Stop' : 'Start'"
          :color="listening ? 'error' : 'primary'"
          :loading="cap.status.value === 'connecting'"
          size="xl"
          class="min-w-32 justify-center text-lg"
          @click="listening ? cap.stop() : cap.start()"
        />

        <div class="flex items-center gap-2 text-sm text-muted">
          <span
            class="inline-block size-2.5 rounded-full"
            :class="{
              'bg-success animate-pulse': cap.status.value === 'listening' || (cap.status.value === 'watching' && watching?.live),
              'bg-warning animate-pulse': cap.status.value === 'connecting' || cap.status.value === 'reconnecting' || (cap.status.value === 'watching' && !watching?.live),
              'bg-muted': cap.status.value === 'idle'
            }"
          />
          {{ statusLabel }}
          <UBadge v-if="cap.status.value === 'listening' && watchingMe.length" color="primary" variant="subtle" icon="i-lucide-cast" :label="`Also showing for ${watchingMe.join(', ')}`" />
        </div>

        <div v-if="live.available && !watching" class="flex rounded-lg border border-default p-0.5" role="radiogroup" aria-label="What to listen to">
          <UButton
            v-for="mode in LISTEN_MODES"
            :key="mode.value"
            :icon="mode.icon"
            :label="cap.listenMode.value === mode.value ? mode.label : undefined"
            :color="cap.listenMode.value === mode.value ? 'primary' : 'neutral'"
            :variant="cap.listenMode.value === mode.value ? 'soft' : 'ghost'"
            size="lg"
            role="radio"
            :aria-checked="cap.listenMode.value === mode.value"
            :aria-label="mode.label"
            :title="mode.hint"
            @click="chooseListen(mode)"
          />
        </div>

        <div class="ml-auto flex items-center gap-1">
          <USwitch v-if="!tvMode" v-model="cap.saveEnabled.value" label="Save" size="lg" class="mr-2" />
          <UBadge v-else color="warning" variant="subtle" icon="i-lucide-tv" label="TV is not saved" class="mr-2" />
          <UBadge v-if="!tvMode && !cap.saveEnabled.value" color="warning" variant="subtle" label="Not saving" class="mr-2 hidden sm:inline-flex" />

          <UButton icon="i-lucide-a-arrow-down" color="neutral" variant="ghost" size="lg" aria-label="Smaller text" :disabled="cap.fontSize.value <= 20" @click="cap.fontSize.value = Math.max(20, cap.fontSize.value - 4)" />
          <UButton icon="i-lucide-a-arrow-up" color="neutral" variant="ghost" size="lg" aria-label="Larger text" :disabled="cap.fontSize.value >= 72" @click="cap.fontSize.value = Math.min(72, cap.fontSize.value + 4)" />

          <UPopover>
            <UButton icon="i-lucide-mic-vocal" color="neutral" variant="ghost" size="lg" aria-label="Choose microphone" />
            <template #content>
              <div class="w-72 space-y-2 p-3">
                <p class="text-sm font-medium">Microphone</p>
                <USelect v-model="micValue" :items="micItems" class="w-full" size="lg" />
                <p v-if="!cap.devices.value.length" class="text-xs text-muted">
                  Microphone names appear after you press Start and allow access.
                </p>
              </div>
            </template>
          </UPopover>

          <UPopover v-if="live.available">
            <UButton icon="i-lucide-cast" :color="live.people.some(p => p.iShareWith) ? 'primary' : 'neutral'" variant="ghost" size="lg" aria-label="Share captions live" />
            <template #content>
              <div class="max-h-[70dvh] w-80 space-y-4 overflow-y-auto p-4">
                <div class="space-y-2">
                  <p class="font-medium">Show my captions on someone else's device</p>
                  <p class="text-sm text-muted">While you are captioning, the people you switch on here can read along on their own phone or tablet. Someone who joins late sees the last few lines. Nothing is shown to them when you are not captioning.</p>
                  <p v-if="!live.people.length" class="text-sm text-muted">There are no other people on this server yet.</p>
                  <USwitch
                    v-for="person in live.people"
                    :key="person.id"
                    :model-value="person.iShareWith"
                    size="lg"
                    :label="person.username"
                    :description="person.watchingMe ? 'Reading along now' : undefined"
                    @update:model-value="(on: boolean) => setShare(person, on)"
                  />
                </div>
                <div v-if="sharedWithMe.length" class="space-y-2 border-t border-default pt-3">
                  <p class="font-medium">Read someone else's captions here</p>
                  <UButton
                    v-for="person in sharedWithMe"
                    :key="person.id"
                    block
                    size="lg"
                    color="neutral"
                    variant="soft"
                    icon="i-lucide-cast"
                    :label="person.live ? `${person.username} (captioning now)` : person.username"
                    :disabled="watching?.id === person.id"
                    @click="cap.watch(person)"
                  />
                </div>
              </div>
            </template>
          </UPopover>

          <UButton icon="i-lucide-eraser" color="neutral" variant="ghost" size="lg" aria-label="Clear screen" :disabled="!cap.lines.value.length" @click="cap.clearScreen()" />
        </div>
      </div>
    </footer>
  </div>
</template>
