// Offers to install What? to the home screen.
// Chrome and Edge (Android, desktop) fire `beforeinstallprompt` when a page can
// be installed and let the page show the system dialog later, on a tap.
// Safari on iPhone and iPad has no such dialog: the person must use
// Share → Add to Home Screen, so there we can only show how.
interface InstallEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const DISMISS_KEY = 'what:install-dismissed'
const DISMISS_DAYS = 30

const deferred = shallowRef<InstallEvent | null>(null)
const installed = ref(false)
const dismissed = ref(false)
const isIosSafari = ref(false)
let wired = false

/** Called once from a client plugin, early enough to catch the browser's event. */
export function wireInstallPrompt() {
  if (wired) return
  wired = true
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true
  installed.value = standalone
  try { dismissed.value = Date.now() - Number(localStorage.getItem(DISMISS_KEY) || 0) < DISMISS_DAYS * 86400000 }
  catch { /* private mode: ask again next visit */ }

  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  // Other iOS browsers cannot add to the home screen with their own icon the same way.
  isIosSafari.value = ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua)

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // keep it for our own button instead of the browser's mini bar
    deferred.value = e as InstallEvent
  })
  window.addEventListener('appinstalled', () => {
    installed.value = true
    deferred.value = null
  })
}

export function useInstallPrompt() {
  const canPrompt = computed(() => !!deferred.value)
  const show = computed(() => !installed.value && !dismissed.value && (canPrompt.value || isIosSafari.value))

  async function install() {
    const e = deferred.value
    if (!e) return
    deferred.value = null // the event can only be used once
    await e.prompt()
    const choice = await e.userChoice.catch(() => null)
    if (choice?.outcome === 'accepted') installed.value = true
    else dismiss()
  }

  function dismiss() {
    dismissed.value = true
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())) }
    catch { /* private mode */ }
  }

  return { show, canPrompt, isIosSafari: readonly(isIosSafari), install, dismiss }
}
