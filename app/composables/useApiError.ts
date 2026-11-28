// Turn a failed $fetch into a sentence, and bounce to sign-in on a lost session.
export function apiErrorMessage(err: any, fallback = 'Something went wrong.'): string {
  if (err?.statusCode === 401 || err?.status === 401) {
    const { clear } = useUserSession()
    clear().finally(() => navigateTo('/login'))
    return 'Your session ended. Please sign in again.'
  }
  return err?.data?.statusMessage || err?.statusMessage || fallback
}
