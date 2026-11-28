<template>
  <div v-if="redeemHref" class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/10 px-4 py-3">
    <div class="min-w-0">
      <div class="text-sm font-bold text-foreground">已为您生成自助升级核销通行证</div>
      <div class="text-xs text-muted-foreground truncate">复制上方卡密或点击右侧按钮，直达自助充值站自动填充核销</div>
    </div>
    <a :href="redeemHref" target="_blank" rel="noopener noreferrer"
      class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 whitespace-nowrap">
      <Zap class="h-3.5 w-3.5" />
      <span>前往自助充值站一键兑换</span>
      <ExternalLink class="h-3.5 w-3.5" />
    </a>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ExternalLink, Zap } from 'lucide-vue-next'
import { getSuiteConfig } from '../utils/suiteConfig'

const props = defineProps<{
  payload?: string
  lines?: string[]
}>()

const firstCdk = computed(() => {
  const arr = props.lines && props.lines.length ? props.lines : String(props.payload || '').split(/\r?\n/)
  const first = (arr.map((s) => s.trim()).find(Boolean) || '').trim()
  const m = first.match(/CDK-[A-Z0-9-]+/i)
  return m ? m[0] : first
})

const redeemHref = computed(() => {
  const base = String(getSuiteConfig().redeemUrl || '').trim().replace(/\/+$/, '')
  if (!base || !/^https?:\/\//i.test(base)) return ''
  return firstCdk.value ? `${base}/?cdk=${encodeURIComponent(firstCdk.value)}` : base
})
</script>
