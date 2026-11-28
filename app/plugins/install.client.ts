// Start listening for the browser's install offer as soon as the app loads.
export default defineNuxtPlugin(() => {
  wireInstallPrompt()
})
