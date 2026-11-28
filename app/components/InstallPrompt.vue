<script setup lang="ts">
const { show, canPrompt, install, dismiss } = useInstallPrompt()
</script>

<template>
  <div v-if="show" class="shrink-0 border-b border-default bg-elevated px-3 py-3" role="region" aria-label="Install What?">
    <div class="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2">
      <AppLogo class="h-10 w-auto shrink-0" />
      <div class="min-w-48 flex-1">
        <p class="text-lg font-semibold">Put What? on your home screen</p>
        <p v-if="canPrompt" class="text-muted">It opens like an app, full screen, with one tap.</p>
        <p v-else class="text-muted">
          Tap the <strong>Share</strong> button in Safari, then <strong>Add to Home Screen</strong>.
        </p>
      </div>
      <div class="ml-auto flex gap-2">
        <UButton :label="canPrompt ? 'Not now' : 'Got it'" color="neutral" variant="ghost" size="lg" @click="dismiss" />
        <UButton v-if="canPrompt" label="Install" icon="i-lucide-download" size="lg" @click="install" />
      </div>
    </div>
  </div>
</template>
