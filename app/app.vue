<template>
  <!-- Messages appear just below the header, over the oldest caption lines.
       At the bottom they covered Start and Stop on a phone for five seconds;
       at the very top they covered the way to History and Settings. -->
  <UApp :toaster="{ position: 'top-center', ui: { viewport: 'top-16' } }">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
