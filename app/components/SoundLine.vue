<script setup lang="ts">
// A sound that is not speech, shown between the captions the way television
// captions show [music] or [door slams].
const props = defineProps<{ label: string, text: string, alert: boolean }>()

// Written out in full here so that the icon bundler finds each one.
const ICONS: Record<string, string> = {
  'smoke-alarm': 'i-lucide-alarm-smoke',
  'alarm': 'i-lucide-siren',
  'siren': 'i-lucide-siren',
  'doorbell': 'i-lucide-bell-ring',
  'knock': 'i-lucide-door-closed',
  'phone': 'i-lucide-phone-call',
  'crying': 'i-lucide-baby',
  'breaking': 'i-lucide-triangle-alert',
  'car-horn': 'i-lucide-car',
  'dog': 'i-lucide-dog',
  'cat': 'i-lucide-cat',
  'bird': 'i-lucide-bird',
  'laughter': 'i-lucide-laugh',
  'applause': 'i-lucide-hand',
  'music': 'i-lucide-music',
  'whistling': 'i-lucide-wind',
  'thunder': 'i-lucide-cloud-lightning'
}
const FALLBACK = 'i-lucide-audio-lines'
const icon = computed(() => ICONS[props.label] ?? FALLBACK)
</script>

<template>
  <p
    class="flex items-center gap-[0.45em] border-l-4 border-transparent pl-3 text-[0.62em]"
    :class="alert ? 'font-semibold text-warning' : 'font-normal italic text-muted'"
    :role="alert ? 'alert' : undefined"
    data-sound
  >
    <UIcon :name="icon" class="size-[1.25em] shrink-0" />
    <span>{{ text }}</span>
  </p>
</template>
