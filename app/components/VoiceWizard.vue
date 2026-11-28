<script setup lang="ts">
// Teaches What? one person's voice: read aloud until enough clear speech has
// been heard, then say anything to confirm the voice is recognised.
const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ targetSeconds: number, requiredSeconds: number, shared: boolean }>()
const emit = defineEmits<{ saved: [] }>()

const PASSAGES = [
  'Good morning. I am reading this out loud so that the captions can learn the sound of my voice. I will speak the way I normally do, at my usual speed, without rushing.',
  'On most days I like to start with something warm to drink. After that I look at what needs doing, make a short list, and begin with whatever seems easiest.',
  'When the weather is fine I would rather be outside. A walk around the block, a chat with a neighbour, and then home again before it gets dark.',
  'Numbers and names matter too: one, two, three, four, five. Monday, Wednesday, Saturday. Thank you for listening, that should be nearly enough.'
]
const HINTS: Record<string, string> = {
  short: 'Keep reading in full sentences.',
  quiet: 'That was too quiet. Move closer to the microphone or speak up a little.',
  different: 'That sounded like a different voice. Only one person should speak, somewhere quiet.'
}

type Step = 'intro' | 'read' | 'saving' | 'check' | 'done'
const step = ref<Step>('intro')
const share = ref(props.shared)
const seconds = ref(0)
const hint = ref('')
const hearing = ref('')
const checkResult = ref<'waiting' | 'match' | 'nomatch'>('waiting')
const misses = ref(0)
const failure = ref('')

const cap = useCaptions()
const session = useVoiceSession((msg) => {
  if (msg.type === 'interim') hearing.value = msg.text || ''
  if (msg.type !== 'final') return
  hearing.value = ''
  if (msg.enroll && step.value === 'read') {
    seconds.value = msg.enroll.seconds
    hint.value = msg.enroll.accepted ? '' : HINTS[msg.enroll.reason || 'short'] || ''
    if (seconds.value >= props.targetSeconds) save()
  }
  if (msg.verify && step.value === 'check' && msg.verify.heard) {
    if (msg.verify.match) { checkResult.value = 'match'; session.stop(); step.value = 'done' }
    else { checkResult.value = 'nomatch'; misses.value++ }
  }
})

const passage = computed(() => PASSAGES[Math.min(PASSAGES.length - 1, Math.floor(seconds.value / (props.targetSeconds / PASSAGES.length)))])
const canFinishEarly = computed(() => seconds.value >= props.requiredSeconds)

watch(open, (isOpen) => {
  if (isOpen) {
    step.value = 'intro'
    share.value = props.shared
    seconds.value = 0
    hint.value = hearing.value = failure.value = ''
    checkResult.value = 'waiting'
    misses.value = 0
  }
  else {
    session.stop()
  }
})

async function begin() {
  await cap.stop() // one use of the microphone at a time
  seconds.value = 0
  hint.value = failure.value = ''
  step.value = 'read'
  await session.start('enroll')
}

async function save() {
  if (step.value !== 'read') return
  step.value = 'saving'
  session.stop()
  try {
    await $fetch('/api/voice', { method: 'POST', body: { shared: share.value } })
    emit('saved')
    checkResult.value = 'waiting'
    misses.value = 0
    step.value = 'check'
    await session.start('verify')
  }
  catch (err) {
    failure.value = apiErrorMessage(err, 'Could not save. Please try again.')
    step.value = 'intro'
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Teach What? my voice" :dismissible="step === 'intro' || step === 'done'">
    <template #body>
      <div class="space-y-4 text-lg">
        <template v-if="step === 'intro'">
          <p>You will read a few sentences out loud for about half a minute. After that, captions can show your name next to what you say.</p>
          <ul class="list-disc space-y-1 pl-6 text-muted">
            <li>Find a quiet spot. Only you should be speaking.</li>
            <li>Hold or place the device where it usually sits.</li>
            <li>Speak the way you normally do.</li>
          </ul>
          <USwitch v-model="share" size="lg" label="Recognise my voice on other people's devices" description="On: when someone else is using What? and you talk to them, their captions show your name. Off: you appear to them as Speaker 1, 2 and so on. You can change it later." />
          <p class="text-sm text-muted">What is kept is a set of numbers describing the sound of your voice, not a recording. It stays on this server and you can delete it at any time.</p>
          <UAlert v-if="failure || session.error.value" color="warning" variant="subtle" :title="failure || session.error.value" />
        </template>

        <template v-else-if="step === 'read' || step === 'saving'">
          <p class="text-sm font-semibold uppercase tracking-wide text-muted">Read this out loud</p>
          <p class="rounded-lg border border-default p-4 text-2xl leading-snug">{{ passage }}</p>
          <UProgress :model-value="Math.min(seconds, targetSeconds)" :max="targetSeconds" size="lg" />
          <p class="text-muted" aria-live="polite">
            <template v-if="step === 'saving'">Saving…</template>
            <template v-else-if="session.error.value">{{ session.error.value }}</template>
            <template v-else-if="hint">{{ hint }}</template>
            <template v-else-if="seconds">Good. Keep going: {{ Math.round(seconds) }} of {{ targetSeconds }} seconds.</template>
            <template v-else>Listening. Start reading when you are ready.</template>
          </p>
          <p v-if="hearing" class="truncate text-sm text-dimmed">{{ hearing }}</p>
        </template>

        <template v-else-if="step === 'check'">
          <p>Saved. Now a quick check: <strong>say anything</strong> for a few seconds, such as what you had for breakfast.</p>
          <div class="flex items-center gap-3 rounded-lg border border-default p-4" aria-live="polite">
            <UIcon :name="checkResult === 'nomatch' ? 'i-lucide-circle-help' : 'i-lucide-mic'" class="size-8 shrink-0" :class="checkResult === 'nomatch' ? 'text-warning' : 'text-primary'" />
            <span v-if="session.error.value">{{ session.error.value }}</span>
            <span v-else-if="checkResult === 'nomatch'">That was not recognised as you. Try one more full sentence.</span>
            <span v-else>Listening…</span>
          </div>
          <p v-if="misses >= 3" class="text-muted">Still not recognised. Reading the sentences again somewhere quieter usually fixes it.</p>
        </template>

        <template v-else>
          <div class="flex items-center gap-3 rounded-lg border border-default p-4">
            <UIcon name="i-lucide-circle-check" class="size-10 shrink-0 text-success" />
            <span>Recognised. Your name will now appear next to what you say.</span>
          </div>
        </template>
      </div>
    </template>

    <template #footer>
      <template v-if="step === 'intro'">
        <UButton label="Cancel" color="neutral" variant="ghost" size="lg" @click="open = false" />
        <UButton label="Begin" icon="i-lucide-mic" size="lg" @click="begin" />
      </template>
      <template v-else-if="step === 'read' || step === 'saving'">
        <UButton label="Cancel" color="neutral" variant="ghost" size="lg" :disabled="step === 'saving'" @click="open = false" />
        <UButton v-if="canFinishEarly" label="That is enough" size="lg" :loading="step === 'saving'" @click="save" />
      </template>
      <template v-else-if="step === 'check'">
        <UButton label="Read again" color="neutral" variant="ghost" size="lg" @click="begin" />
        <UButton label="Skip the check" color="neutral" variant="soft" size="lg" @click="open = false" />
      </template>
      <template v-else>
        <UButton label="Done" size="lg" @click="open = false" />
      </template>
    </template>
  </UModal>
</template>
