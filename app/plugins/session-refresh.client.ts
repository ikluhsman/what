// Whether the People screen is offered depends on a permission that someone
// else can change while this device stays signed in. Ask again whenever the
// app comes back to the front, so the change shows up without signing out.
export default defineNuxtPlugin(() => {
  const { session } = useUserSession()
  const router = useRouter()
  let busy = false

  document.addEventListener('visibilitychange', async () => {
    const current = session.value?.user
    if (document.visibilityState !== 'visible' || busy || !current) return
    busy = true
    try {
      const fresh = await $fetch<{ user?: { id: number, isAdmin: boolean } }>('/api/_auth/session', { headers: { accept: 'application/json' } })
      // Take over only a good answer for the same person. A failed request
      // (no signal, server restarting) must never sign anyone out.
      if (fresh?.user && fresh.user.id === current.id) {
        session.value = fresh as typeof session.value
        if (!fresh.user.isAdmin && router.currentRoute.value.path === '/admin') await navigateTo('/')
      }
    }
    catch { /* try again next time the app is opened */ }
    finally { busy = false }
  })
})
