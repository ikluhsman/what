<script setup lang="ts">
interface AdminUser { id: number, username: string, isAdmin: boolean, createdAt: number }

const toast = useToast()
const { user: me } = useUserSession()
const users = ref<AdminUser[]>([])
const form = reactive({ username: '', password: '', isAdmin: false, busy: false })
const resetFor = ref<AdminUser | null>(null)
const resetPassword = ref('')
const deleteFor = ref<AdminUser | null>(null)

async function load() {
  try { users.value = await $fetch('/api/admin/users') }
  catch (err) { toast.add({ title: apiErrorMessage(err, 'Could not load people.'), color: 'error' }) }
}

async function addUser() {
  form.busy = true
  try {
    await $fetch('/api/admin/users', { method: 'POST', body: { username: form.username, password: form.password, isAdmin: form.isAdmin } })
    toast.add({ title: `Added ${form.username.trim().toLowerCase()}.` })
    form.username = form.password = ''
    form.isAdmin = false
    await load()
  }
  catch (err) { toast.add({ title: apiErrorMessage(err, 'Could not add that person.'), color: 'error' }) }
  finally { form.busy = false }
}

async function doReset() {
  if (!resetFor.value) return
  try {
    await $fetch(`/api/admin/users/${resetFor.value.id}/password`, { method: 'POST', body: { password: resetPassword.value } })
    toast.add({ title: `Password reset for ${resetFor.value.username}.` })
    resetFor.value = null
    resetPassword.value = ''
  }
  catch (err) { toast.add({ title: apiErrorMessage(err, 'Could not reset the password.'), color: 'error' }) }
}

async function doDelete() {
  if (!deleteFor.value) return
  try {
    await $fetch(`/api/admin/users/${deleteFor.value.id}`, { method: 'DELETE' })
    toast.add({ title: `Deleted ${deleteFor.value.username}.` })
    deleteFor.value = null
    await load()
  }
  catch (err) { toast.add({ title: apiErrorMessage(err, 'Could not delete.'), color: 'error' }) }
}

onMounted(load)
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div class="mx-auto max-w-2xl space-y-8 p-4">
      <section class="space-y-3">
        <h2 class="text-lg font-semibold">People</h2>
        <p class="text-sm text-muted">Each person signs in with their own account and sees only their own conversations. You cannot read anyone else's history from here.</p>
        <ul class="divide-y divide-default rounded-lg border border-default">
          <li v-for="u in users" :key="u.id" class="flex items-center gap-2 p-3">
            <span class="text-lg">{{ u.username }}</span>
            <UBadge v-if="u.isAdmin" label="Admin" variant="subtle" />
            <UBadge v-if="u.id === me?.id" label="You" color="neutral" variant="subtle" />
            <span class="ml-auto" />
            <UButton label="Reset password" color="neutral" variant="ghost" @click="resetFor = u" />
            <UButton v-if="u.id !== me?.id" icon="i-lucide-trash-2" color="error" variant="ghost" :aria-label="`Delete ${u.username}`" @click="deleteFor = u" />
          </li>
        </ul>
      </section>

      <section class="space-y-3">
        <h2 class="text-lg font-semibold">Add a person</h2>
        <form class="space-y-3" @submit.prevent="addUser">
          <UFormField label="Username">
            <UInput v-model="form.username" size="lg" class="w-full" autocapitalize="none" autocomplete="off" required />
          </UFormField>
          <UFormField label="Password" help="At least 10 characters. They can change it in Settings.">
            <UInput v-model="form.password" type="password" size="lg" class="w-full" autocomplete="new-password" minlength="10" required />
          </UFormField>
          <UCheckbox v-model="form.isAdmin" label="Can add and remove people" />
          <UButton type="submit" label="Add person" size="lg" :loading="form.busy" />
        </form>
      </section>
    </div>

    <UModal :open="!!resetFor" :title="`Reset password for ${resetFor?.username}`" description="They will be signed out on every device." @update:open="(v: boolean) => { if (!v) resetFor = null }">
      <template #body>
        <UInput v-model="resetPassword" type="password" size="lg" class="w-full" placeholder="New password (10+ characters)" autocomplete="new-password" />
      </template>
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" @click="resetFor = null" />
        <UButton label="Reset password" :disabled="resetPassword.length < 10" @click="doReset" />
      </template>
    </UModal>

    <UModal :open="!!deleteFor" :title="`Delete ${deleteFor?.username}?`" description="Their account and all of their saved conversations will be removed. This cannot be undone." @update:open="(v: boolean) => { if (!v) deleteFor = null }">
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" @click="deleteFor = null" />
        <UButton label="Delete" color="error" @click="doDelete" />
      </template>
    </UModal>
  </div>
</template>
