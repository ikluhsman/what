// Every page except the sign-in screen requires a session.
export default defineNuxtRouteMiddleware(async (to) => {
  const { loggedIn, user, fetch: refresh } = useUserSession()
  const loaded = useState('session-loaded', () => false)
  if (!loaded.value) {
    await refresh().catch(() => {})
    loaded.value = true
  }
  if (!loggedIn.value && to.path !== '/login') return navigateTo('/login')
  if (loggedIn.value && to.path === '/login') return navigateTo('/')
  if (to.path === '/admin' && !user.value?.isAdmin) return navigateTo('/')
})
