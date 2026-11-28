<script setup lang="ts">
const { fetch: refresh } = useUserSession()
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)

async function submit() {
  error.value = ''
  busy.value = true
  try {
    await $fetch('/api/auth/login', { method: 'POST', body: { username: username.value, password: password.value } })
    await refresh()
    await navigateTo('/')
  }
  catch (err: any) {
    error.value = err?.data?.statusMessage || 'Could not sign in.'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex h-full items-center justify-center p-4">
    <form class="w-full max-w-sm space-y-5" @submit.prevent="submit">
      <div>
        <AppLogo class="mb-4 h-20 w-auto" />
        <h1 class="text-4xl font-bold tracking-tight">What?</h1>
        <p class="mt-1 text-muted">Live captions for conversations.</p>
      </div>
      <UAlert v-if="error" color="error" variant="subtle" :title="error" icon="i-lucide-circle-alert" />
      <UFormField label="Username">
        <UInput v-model="username" size="xl" class="w-full" autocomplete="username" autocapitalize="none" required autofocus />
      </UFormField>
      <UFormField label="Password">
        <UInput v-model="password" type="password" size="xl" class="w-full" autocomplete="current-password" required />
      </UFormField>
      <UButton type="submit" size="xl" block :loading="busy" label="Sign in" />
    </form>
  </div>
</template>
