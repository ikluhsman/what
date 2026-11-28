// The sign-in cookie records whether a person could add and remove people at
// the moment they signed in. Someone else can change that afterwards, so
// report the current value whenever the app asks who is signed in. (The API
// itself never trusts the cookie for this: requireAdmin reads the database.)
export default defineNitroPlugin(() => {
  sessionHooks.hook('fetch', async (session) => {
    const su = session.user
    const row = su ? findUserById(su.id) : undefined
    if (su && row && row.session_version === su.v) su.isAdmin = !!row.is_admin
  })
})
