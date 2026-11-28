<script setup lang="ts">
const { loggedIn, user } = useUserSession()
const route = useRoute()

const links = computed(() => {
  const items = [
    { to: '/', label: 'Captions', icon: 'i-lucide-captions' },
    { to: '/history', label: 'History', icon: 'i-lucide-history' },
    { to: '/settings', label: 'Settings', icon: 'i-lucide-settings' }
  ]
  if (user.value?.isAdmin) items.push({ to: '/admin', label: 'People', icon: 'i-lucide-users' })
  return items
})
</script>

<template>
  <div class="flex h-dvh flex-col bg-default text-default">
    <header
      v-if="loggedIn && route.path !== '/login'"
      class="flex shrink-0 items-center gap-1 border-b border-default px-3 py-2"
    >
      <NuxtLink to="/" class="mr-auto flex items-center gap-2 text-xl font-bold tracking-tight">
        <AppLogo class="h-7 w-auto" />
        What?
      </NuxtLink>
      <UButton
        v-for="link in links"
        :key="link.to"
        :to="link.to"
        :icon="link.icon"
        :label="link.label"
        :color="route.path === link.to ? 'primary' : 'neutral'"
        :variant="route.path === link.to ? 'soft' : 'ghost'"
        size="lg"
        :ui="{ label: 'hidden sm:inline' }"
        :aria-label="link.label"
      />
    </header>
    <InstallPrompt />
    <main class="min-h-0 flex-1">
      <slot />
    </main>
  </div>
</template>
