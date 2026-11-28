<template>
  <!-- 列表模式行 -->
  <article
    v-if="row"
    class="prow group relative cursor-pointer items-center gap-x-4 rounded-2xl bg-secondary/60 p-2 md:pr-3 focus-visible:outline-2 focus-visible:outline-primary max-md:flex max-md:gap-3 md:px-3"
    :class="[rowColsClass, soldOut && 'opacity-55']"
    role="link"
    tabindex="0"
    @click="$emit('click', product.slug)"
    @keydown.enter="$emit('click', product.slug)"
  >
    <div class="flex min-w-0 items-center gap-3 max-md:flex-1">
      <div
        class="foil-pass-surface relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl md:h-16 md:w-16"
        :class="[soldOut && 'grayscale']"
      >
        <img v-if="hasImage" :src="displayImageSrc" :alt="title" loading="lazy" decoding="async"
          class="pcard-tile relative z-10 h-9 w-9 rounded-lg object-cover md:h-10 md:w-10" @error="handleImageError" />
        <span v-else aria-hidden="true" class="relative z-10 text-lg font-extrabold tracking-tight text-white">{{ monogram }}</span>
      </div>
      <div class="min-w-0">
        <h3 class="flex items-center gap-2 text-sm font-semibold leading-snug md:text-[15px]">
          <span class="truncate">{{ title }}</span>
          <span v-if="flag" class="pcard-flag shrink-0 max-md:hidden" :class="flag.class">{{ flag.label }}</span>
        </h3>
        <p v-if="description" class="mt-0.5 truncate text-[13px] text-muted-foreground max-md:hidden">{{ description }}</p>
      </div>
    </div>

    <span class="max-md:hidden">
      <span class="inline-flex h-6 items-center gap-1 rounded-full bg-card px-2.5 text-xs font-medium text-foreground whitespace-nowrap">
        <Zap v-if="product.fulfillment_type === 'auto'" class="h-3 w-3 shrink-0 fill-current text-info" aria-hidden="true" />
        <Clock v-else class="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
        {{ getFulfillmentTypeLabel(product.fulfillment_type) }}
      </span>
    </span>

    <span class="flex min-w-0 items-center gap-1.5 text-[13px] max-md:hidden whitespace-nowrap" :class="stock.text">
      <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="stock.dot" aria-hidden="true"></span>
      <span class="truncate">{{ getStockStatusLabel(product) }}</span>
    </span>

    <div class="flex shrink-0 flex-col items-end tabular-nums whitespace-nowrap">
      <span v-if="price.discounted" class="theme-price-original text-[11px] leading-tight">
        {{ formatPrice(product.price_amount, siteCurrency) }}
      </span>
      <span class="flex items-baseline gap-1 whitespace-nowrap" :class="price.class">
        <b class="text-[19px] font-bold leading-tight tracking-tight">{{ formatPrice(price.amount, '') }}</b>
        <span v-if="siteCurrency" class="text-[11px] font-semibold text-muted-foreground">{{ siteCurrency }}</span>
      </span>
    </div>

    <button
      type="button"
      class="prow-buy inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-foreground text-[13px] font-semibold text-background whitespace-nowrap disabled:pointer-events-none disabled:bg-secondary disabled:text-muted-foreground max-md:w-9"
      :disabled="soldOut"
      @click.stop="$emit('quickBuy', product)"
      @keydown.enter.stop
    >
      <ShoppingCart v-if="!soldOut" class="h-4 w-4 md:h-3.5 md:w-3.5" />
      <span class="max-md:hidden">{{ soldOut ? t('quickBuy.soldOut') : t('products.quickBuy') }}</span>
    </button>
  </article>

  <!-- 融合 Demo 金属防伪纹章卡面 (Guilloche Foil Pass Artwork) 的商品卡片 -->
  <article
    v-else
    class="pcard theme-float group relative flex h-full cursor-pointer flex-col rounded-[22px] bg-card p-1.5 text-card-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    :class="[lead && 'col-span-2 max-md:flex-row md:row-span-2 md:p-2', soldOut && 'opacity-60']"
    role="link"
    tabindex="0"
    @click="$emit('click', product.slug)"
    @keydown.enter="$emit('click', product.slug)"
  >
    <div
      class="foil-pass-surface relative flex shrink-0 flex-col justify-between overflow-hidden rounded-2xl p-3.5 text-white"
      :class="[
        lead ? 'max-md:aspect-square max-md:w-[42%] md:min-h-44 md:flex-1 md:p-5' : 'aspect-[16/10]',
        soldOut && 'grayscale',
      ]"
    >
      <div class="relative z-10 flex items-center justify-between gap-2">
        <span class="suite-gold-chip"></span>
        <span v-if="flag" class="pcard-flag rounded-full px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap" :class="flag.class">{{ flag.label }}</span>
        <span v-else class="rounded-full border border-white/25 bg-white/15 px-2.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-white/95 whitespace-nowrap">
          {{ product.fulfillment_type === 'auto' ? 'INSTANT PASS' : 'VERIFIED' }}
        </span>
      </div>

      <!-- 若商品上传了实拍图标/封面则居中浮现，否则展示防伪纹章编号与品牌简写 -->
      <div v-if="hasImage" class="relative z-10 my-auto flex items-center justify-center py-1">
        <img :src="displayImageSrc" :alt="title" loading="lazy" decoding="async"
          class="pcard-tile max-h-16 w-auto max-w-[72%] rounded-xl object-contain shadow-lg"
          :class="lead && 'md:max-h-28 md:rounded-2xl'"
          @error="handleImageError" />
      </div>
      <div v-else class="relative z-10 mt-auto pt-2">
        <div class="font-mono text-[10px] tracking-[0.14em] text-white/70 uppercase">DIGITAL ENTITLEMENT</div>
        <div class="mt-0.5 font-extrabold tracking-tight text-white truncate" :class="lead ? 'text-xl md:text-3xl' : 'text-base'">
          {{ shortPassBadge }}
        </div>
      </div>

      <div class="relative z-10 mt-2 flex items-center justify-between border-t border-dashed border-white/25 pt-2 font-mono text-[10px] text-white/75 whitespace-nowrap">
        <span>NO. {{ String(product.id || 101).padStart(4, '0') }}</span>
        <span v-if="skuCount > 1">{{ skuCount }} 规格可选</span>
        <span v-else>{{ product.fulfillment_type === 'auto' ? '24H AUTO' : 'MANUAL' }}</span>
      </div>
    </div>

    <div class="flex min-w-0 flex-1 flex-col px-2.5 pb-2 pt-3" :class="lead && 'md:flex-none md:px-3.5 md:pb-3 md:pt-4'">
      <h3 class="truncate text-sm font-semibold leading-snug" :class="lead && 'max-md:text-base md:text-xl md:tracking-tight'" :title="title">
        {{ title }}
      </h3>
      <p v-if="lead && description" class="mt-1 hidden truncate text-[13px] text-muted-foreground md:block">
        {{ description }}
      </p>
      <div class="mt-1.5 flex items-center justify-between gap-x-2 text-xs text-muted-foreground whitespace-nowrap overflow-hidden">
        <span class="inline-flex min-w-0 items-center gap-1 overflow-hidden">
          <Zap v-if="product.fulfillment_type === 'auto'" class="h-3 w-3 shrink-0 fill-current text-info" aria-hidden="true" />
          <Clock v-else class="h-3 w-3 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
          <span class="shrink-0">{{ getFulfillmentTypeLabel(product.fulfillment_type) }}</span>
          <span v-for="(tag, tagIndex) in (product.tags ?? []).slice(0, 1)" :key="tagIndex"
            class="min-w-0 truncate rounded bg-secondary px-1.5 leading-5">
            {{ tag }}
          </span>
        </span>
        <span v-if="product.stock_status === 'low_stock'" class="shrink-0 font-medium text-warning">
          {{ getStockStatusLabel(product) }}
        </span>
      </div>

      <div class="mt-auto flex items-end justify-between gap-2 pt-3 whitespace-nowrap">
        <div class="flex min-w-0 flex-col tabular-nums">
          <span v-if="price.discounted" class="theme-price-original truncate text-[11px] leading-tight">
            {{ formatPrice(product.price_amount, siteCurrency) }}
          </span>
          <span class="flex items-baseline gap-1 whitespace-nowrap" :class="price.class">
            <b class="text-[19px] font-bold leading-tight tracking-tight" :class="lead && 'md:text-[26px]'">{{ formatPrice(price.amount, '') }}</b>
            <span v-if="siteCurrency" class="text-[11px] font-semibold text-muted-foreground" :class="lead && 'md:text-[13px]'">{{ siteCurrency }}</span>
          </span>
        </div>
        <button
          v-if="lead"
          type="button"
          class="h-8 shrink-0 whitespace-nowrap rounded-full bg-foreground px-3.5 text-[13px] font-semibold text-background transition-opacity hover:opacity-85 disabled:opacity-40 md:h-10 md:px-5 md:text-sm"
          :disabled="soldOut"
          @click.stop="$emit('quickBuy', product)"
          @keydown.enter.stop
        >
          {{ t('quickBuy.buyNow') }}
        </button>
        <button
          v-else
          type="button"
          class="pcard-cart grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-secondary text-foreground transition-colors hover:bg-foreground hover:text-background disabled:pointer-events-none"
          :disabled="soldOut"
          @click.stop="$emit('quickBuy', product)"
          @keydown.enter.stop
        >
          <ShoppingCart class="h-4 w-4" />
        </button>
      </div>
    </div>
  </article>
</template>

<script lang="ts">
export const rowColsClass = 'md:grid md:grid-cols-[minmax(0,1fr)_6.5rem_8.5rem_8rem_5.25rem]'
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, ref, watch } from 'vue'
import { Clock, ShoppingCart, Zap } from 'lucide-vue-next'
import { getFirstImageUrl, getImageUrl } from '../utils/image'
import { useLocalized, useProductLabels } from '../composables/useProduct'

const props = withDefaults(defineProps<{
  product: any
  maxTags?: number
  lead?: boolean
  row?: boolean
}>(), {
  maxTags: 2,
  lead: false,
  row: false,
})

defineEmits<{
  click: [slug: string]
  quickBuy: [product: any]
}>()

const { t } = useI18n()
const { getLocalizedText, siteCurrency, formatPrice } = useLocalized()
const { getFulfillmentTypeLabel, getStockStatusLabel, isSoldOut, hasPromotionPrice, getPromotionPriceAmount, hasPromotionRules, hasWholesalePrices, getCardExclusivePrice } = useProductLabels()
const exclusivePrice = computed(() => getCardExclusivePrice(props.product))

const title = computed(() => getLocalizedText(props.product.title))
const soldOut = computed(() => isSoldOut(props.product))
const description = computed(() => getLocalizedText(props.product.description))
const skuCount = computed(() => Array.isArray(props.product?.skus) ? props.product.skus.filter((s: any) => s?.is_active !== false).length : 0)

const shortPassBadge = computed(() => {
  const s = title.value.trim()
  if (/chatgpt|openai/i.test(s)) return 'GPT PASS'
  if (/claude|anthropic/i.test(s)) return 'CLAUDE PASS'
  if (/grok/i.test(s)) return 'GROK PASS'
  if (/gemini|google/i.test(s)) return 'GEMINI EDU'
  if (/codex/i.test(s)) return 'CODEX CREDITS'
  return s.slice(0, 12).toUpperCase() || 'VIP PASS'
})

const price = computed(() => {
  const p = props.product
  if (exclusivePrice.value !== null) {
    return { amount: exclusivePrice.value, discounted: true, class: 'text-amber-600 dark:text-amber-300', aria: undefined }
  }
  if (hasPromotionPrice(p)) {
    const amount = getPromotionPriceAmount(p)
    return { amount, discounted: true, class: 'theme-price-promotion', aria: t('products.promotionPriceAria', { price: formatPrice(amount, siteCurrency.value) }) }
  }
  return { amount: p.price_amount, discounted: false, class: soldOut.value ? 'text-muted-foreground' : '', aria: t('products.priceAria', { price: formatPrice(p.price_amount, siteCurrency.value) }) }
})

const deal = computed(() => {
  const p = props.product
  if (exclusivePrice.value !== null) return { label: t('products.memberPriceTag'), class: 'bg-amber-400 text-black' }
  if (hasPromotionPrice(p)) return { label: t('products.promotionTag'), class: 'bg-danger text-white' }
  if (hasWholesalePrices(p)) return { label: t('products.wholesaleTag'), class: 'bg-emerald-500 text-white' }
  if (hasPromotionRules(p)) return { label: t('products.promotionBadge'), class: 'bg-amber-500 text-white' }
  return null
})

const flag = computed(() => soldOut.value
  ? { label: t('products.stockStatus.outOfStock'), class: 'bg-black/75 text-white' }
  : deal.value)

const stock = computed(() => ({
  low_stock: { text: 'font-medium text-warning', dot: 'bg-warning' },
  out_of_stock: { text: 'text-muted-foreground', dot: 'bg-muted-foreground/50' },
} as Record<string, { text: string; dot: string }>)[props.product?.stock_status] ?? { text: 'text-muted-foreground', dot: 'bg-success' })

const monogram = computed(() => Array.from(title.value.trim())[0] ?? 'V')

const imageErrored = ref(false)
const attemptIdx = ref(0)

const imageCandidates = computed<string[]>(() => {
  const arr: string[] = []
  const primary = getFirstImageUrl(props.product?.images)
  if (primary) arr.push(primary)
  const categoryIcon = props.product?.category?.icon
  if (categoryIcon) {
    const resolved = getImageUrl(categoryIcon)
    if (resolved && resolved !== primary) arr.push(resolved)
  }
  return arr
})

const displayImageSrc = computed(() => imageCandidates.value[attemptIdx.value] ?? '')
const hasImage = computed(() => Boolean(displayImageSrc.value) && !imageErrored.value)

watch(imageCandidates, () => {
  attemptIdx.value = 0
  imageErrored.value = false
}, { deep: true })

const handleImageError = () => {
  if (attemptIdx.value < imageCandidates.value.length - 1) {
    attemptIdx.value++
  } else {
    imageErrored.value = true
  }
}
</script>

<style scoped>
.pcard {
  transition: transform 250ms var(--ui-ease-out), box-shadow 250ms;
}
.pcard-tile {
  transition: transform 350ms var(--ui-ease-out);
}
@media (hover: hover) {
  .pcard:hover {
    transform: translateY(-4px);
    box-shadow: 0 4px 10px rgba(0, 0, 0, 0.06), 0 24px 46px -18px rgba(0, 0, 0, 0.24);
  }
  .pcard:hover .pcard-tile {
    transform: scale(1.06) rotate(-2deg);
  }
  .pcard:hover .pcard-cart:not(:disabled) {
    background: var(--ui-accent);
    color: var(--ui-text-on-accent);
  }
}
</style>
