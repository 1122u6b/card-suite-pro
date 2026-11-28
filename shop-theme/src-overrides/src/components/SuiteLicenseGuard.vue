<template>
  <div v-if="suiteLicenseState.checked && !suiteLicenseState.valid"
    class="fixed inset-0 z-[999] flex items-center justify-center bg-background/95 p-6 backdrop-blur-xl">
    <div class="w-full max-w-md rounded-3xl border bg-card p-8 text-center shadow-2xl">
      <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-danger/15 text-danger">
        <ShieldAlert class="h-7 w-7" />
      </div>
      <h2 class="text-xl font-bold text-foreground">商业授权未激活或域名未绑定</h2>
      <p class="mt-3 text-sm leading-relaxed text-muted-foreground">{{ suiteLicenseState.reason }}</p>
      <div class="mt-6 rounded-2xl bg-secondary px-4 py-3 text-xs text-muted-foreground font-mono">
        HOST: {{ host }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ShieldAlert } from 'lucide-vue-next'
import { suiteLicenseState } from '../utils/suiteConfig'

const host = typeof window !== 'undefined' ? window.location.hostname : ''
</script>
