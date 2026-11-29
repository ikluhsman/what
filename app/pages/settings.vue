<script setup lang="ts">
import { RETENTION_OPTIONS } from '#shared/retention'

const toast = useToast()
const { user, clear } = useUserSession()
const cap = useCaptions()

const retention = ref(168)
const savedRetention = ref(168)
const pendingRetention = ref<number | null>(null)
const keyterms = ref('')
const usage = ref<{ dailyMinutes: number | null, usedMinutesToday: number }>({ dailyMinutes: null, usedMinutesToday: 0 })
const pw = reactive({ current: '', next: '', busy: false })
const localSpeech = ref(false)
const voiceLabels = ref(true)
const soundLabels = ref(true)
const voice = ref({ available: false, enrolled: false, shared: false, createdAt: null as number | null, requiredSeconds: 15, targetSeconds: 25 })
const wizardOpen = ref(false)
const confirmForget = ref(false)
const fmtDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

const retentionItems = RETENTION_OPTIONS.map(o => ({ label: o.label, value: o.hours }))
const labelFor = (hours: number | null) => RETENTION_OPTIONS.find(o => o.hours === hours)?.label ?? ''

onMounted(async () => {
  try {
    const s = await $fetch('/api/settings')
    retention.value = savedRetention.value = s.retentionHours
    keyterms.value = s.keyterms
    usage.value = s
    localSpeech.value = s.localSpeech
    voiceLabels.value = s.voiceLabels
    soundLabels.value = s.soundLabels
    if (s.localSpeech) voice.value = await $fetch('/api/voice')
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not load settings.'), color: 'error' })
  }
})

async function applyRetention(hours: number) {
  try {
    await $fetch('/api/settings', { method: 'PUT', body: { retentionHours: hours } })
    retention.value = savedRetention.value = hours
    toast.add({ title: `History is now kept for ${labelFor(hours)}.` })
  }
  catch (err) {
    retention.value = savedRetention.value
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
  finally {
    pendingRetention.value = null
  }
}

// Shortening the period deletes older transcripts, so ask first.
function onRetentionChange(hours: number) {
  if (hours === savedRetention.value) return
  if (hours < savedRetention.value) pendingRetention.value = hours
  else applyRetention(hours)
}

function cancelRetention() {
  retention.value = savedRetention.value
  pendingRetention.value = null
}

async function saveKeyterms() {
  try {
    const s = await $fetch('/api/settings', { method: 'PUT', body: { keyterms: keyterms.value } })
    keyterms.value = s.keyterms
    toast.add({ title: 'Saved. New words apply the next time you press Start.' })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
}

async function loadVoice() {
  try { voice.value = await $fetch('/api/voice') }
  catch { /* shown as not learned; the next visit retries */ }
}

async function setVoiceLabels(on: boolean) {
  try {
    await $fetch('/api/settings', { method: 'PUT', body: { voiceLabels: on } })
    toast.add({ title: on ? 'Captions will show who is speaking the next time you press Start.' : 'Captions will no longer show who is speaking.' })
  }
  catch (err) {
    voiceLabels.value = !on
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
}

async function setSoundLabels(on: boolean) {
  try {
    await $fetch('/api/settings', { method: 'PUT', body: { soundLabels: on } })
    toast.add({ title: on ? 'Sounds will be shown the next time you press Start.' : 'Sounds will no longer be shown.' })
  }
  catch (err) {
    soundLabels.value = !on
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
}

async function setVoiceShared(on: boolean) {
  try { voice.value = { ...voice.value, ...await $fetch('/api/voice', { method: 'PUT', body: { shared: on } }) } }
  catch (err) {
    voice.value.shared = !on
    toast.add({ title: apiErrorMessage(err, 'Could not save.'), color: 'error' })
  }
}

async function forgetVoice() {
  try {
    voice.value = { ...voice.value, ...await $fetch('/api/voice', { method: 'DELETE' }) }
    toast.add({ title: 'Your voice has been forgotten.' })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not delete.'), color: 'error' })
  }
  finally {
    confirmForget.value = false
  }
}

async function changePassword() {
  pw.busy = true
  try {
    await $fetch('/api/auth/password', { method: 'POST', body: { current: pw.current, next: pw.next } })
    pw.current = pw.next = ''
    toast.add({ title: 'Password changed. Other devices have been signed out.' })
  }
  catch (err) {
    toast.add({ title: apiErrorMessage(err, 'Could not change password.'), color: 'error' })
  }
  finally {
    pw.busy = false
  }
}

async function signOut() {
  await cap.stop()
  cap.clearScreen()
  await $fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
  await clear()
  await navigateTo('/login')
}
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div class="mx-auto max-w-2xl space-y-8 p-4">
      <section class="space-y-3">
        <h2 class="text-lg font-semibold">History</h2>
        <UFormField label="Keep saved conversations for" help="Older transcripts are deleted automatically.">
          <div class="flex items-center gap-3">
            <UIcon name="i-lucide-history" class="size-7 shrink-0 text-muted" />
            <USelect
              v-model="retention"
              :items="retentionItems"
              size="xl"
              class="w-48"
              aria-label="History retention"
              @update:model-value="onRetentionChange"
            />
          </div>
        </UFormField>
      </section>

      <section v-if="localSpeech" class="space-y-4">
        <h2 class="text-lg font-semibold">Who is speaking</h2>
        <USwitch
          v-model="voiceLabels"
          size="xl"
          label="Show who is speaking"
          description="People who have taught What? their voice are shown by name. Everyone else is Speaker 1, Speaker 2 and so on, and nothing about their voice is kept."
          @update:model-value="setVoiceLabels"
        />
        <div class="space-y-3 rounded-lg border border-default p-4">
          <div class="flex items-center gap-3">
            <UIcon :name="voice.enrolled ? 'i-lucide-circle-check' : 'i-lucide-mic'" class="size-7 shrink-0" :class="voice.enrolled ? 'text-success' : 'text-muted'" />
            <p v-if="voice.enrolled">What? knows your voice (taught on {{ fmtDate.format(voice.createdAt!) }}).</p>
            <p v-else>What? does not know your voice yet. Teaching it takes about a minute.</p>
          </div>
          <USwitch
            v-if="voice.enrolled"
            v-model="voice.shared"
            size="lg"
            label="Recognise my voice on other people's devices"
            description="On: when someone else is using What? and you talk to them, their captions show your name. Off: you appear to them as Speaker 1, 2 and so on."
            @update:model-value="setVoiceShared"
          />
          <div class="flex flex-wrap gap-2">
            <UButton :label="voice.enrolled ? 'Teach it again' : 'Teach What? my voice'" icon="i-lucide-mic" size="lg" :color="voice.enrolled ? 'neutral' : 'primary'" :variant="voice.enrolled ? 'soft' : 'solid'" @click="wizardOpen = true" />
            <UButton v-if="voice.enrolled" label="Forget my voice" icon="i-lucide-trash-2" color="neutral" variant="ghost" size="lg" @click="confirmForget = true" />
          </div>
        </div>
      </section>

      <section v-if="localSpeech" class="space-y-4">
        <h2 class="text-lg font-semibold">Sounds</h2>
        <USwitch
          v-model="soundLabels"
          size="xl"
          label="Show sounds"
          description="A doorbell, knocking, a phone ringing, a smoke alarm, laughter, music, a dog barking and similar sounds are noted between the captions. For the doorbell, alarms and the like, a phone that can vibrate also buzzes. It is sometimes wrong, and it has to be running to hear anything."
          @update:model-value="setSoundLabels"
        />
      </section>

      <section v-if="!localSpeech" class="space-y-3">
        <h2 class="text-lg font-semibold">Names and words to get right</h2>
        <UFormField help="One per line: family names, places, medical terms. Up to 50.">
          <UTextarea v-model="keyterms" :rows="5" size="lg" class="w-full" placeholder="Example: a relative's name or the name of a doctor's office" />
        </UFormField>
        <UButton label="Save words" size="lg" @click="saveKeyterms" />
      </section>

      <section v-if="usage.dailyMinutes" class="space-y-1">
        <h2 class="text-lg font-semibold">Today's use</h2>
        <p class="text-muted">{{ usage.usedMinutesToday }} of {{ usage.dailyMinutes }} minutes of captioning used today.</p>
      </section>

      <section class="space-y-3">
        <h2 class="text-lg font-semibold">Password</h2>
        <form class="space-y-3" @submit.prevent="changePassword">
          <UFormField label="Current password">
            <UInput v-model="pw.current" type="password" size="lg" class="w-full" autocomplete="current-password" required />
          </UFormField>
          <UFormField label="New password" help="At least 10 characters.">
            <UInput v-model="pw.next" type="password" size="lg" class="w-full" autocomplete="new-password" minlength="10" required />
          </UFormField>
          <UButton type="submit" label="Change password" size="lg" :loading="pw.busy" />
        </form>
      </section>

      <section class="space-y-3 border-t border-default pt-6">
        <p class="text-muted">Signed in as <strong class="text-default">{{ user?.username }}</strong></p>
        <UButton label="Sign out" icon="i-lucide-log-out" color="neutral" variant="soft" size="lg" @click="signOut" />
      </section>
    </div>

    <VoiceWizard
      v-model:open="wizardOpen"
      :target-seconds="voice.targetSeconds"
      :required-seconds="voice.requiredSeconds"
      :shared="voice.shared"
      @saved="loadVoice"
    />

    <UModal v-model:open="confirmForget" title="Forget your voice?" description="Captions will stop showing your name. You can teach it again at any time.">
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" @click="confirmForget = false" />
        <UButton label="Forget my voice" color="error" @click="forgetVoice" />
      </template>
    </UModal>

    <UModal
      :open="pendingRetention !== null"
      :title="`Keep history for only ${labelFor(pendingRetention)}?`"
      description="Saved transcripts older than that will be deleted now. This cannot be undone."
      @update:open="(v: boolean) => { if (!v) cancelRetention() }"
    >
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" @click="cancelRetention" />
        <UButton label="Shorten and delete" color="error" @click="applyRetention(pendingRetention!)" />
      </template>
    </UModal>
  </div>
</template>
