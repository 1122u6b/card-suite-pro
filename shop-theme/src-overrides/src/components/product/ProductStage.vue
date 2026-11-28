<template>
  <div>
    <!-- 融合 Demo 3D 视差倾角 + 多规格发牌翻转动画 (Card-Dealing Flip) 的金属防伪通行证展示台 -->
    <div
      ref="stageBox"
      class="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[22px] bg-secondary/50 p-6 md:rounded-[28px] md:p-10"
      style="perspective: 1200px"
      @mousemove="onMouseMove"
      @mouseleave="onMouseLeave"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
    >
      <div
        :key="dealKey"
        class="foil-pass-surface suite-deal-card relative flex w-full max-w-[460px] min-h-[250px] flex-col justify-between overflow-hidden rounded-3xl p-6 md:p-7 text-white shadow-2xl"
        :style="tiltStyle"
      >
        <div class="pointer-events-none absolute inset-[-40%]" :style="shineStyle"></div>

        <div class="relative z-10 flex items-center justify-between gap-3">
          <span class="suite-gold-chip"></span>
          <span class="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 font-mono text-[11px] font-bold tracking-wider text-white whitespace-nowrap">
            <span class="h-1.5 w-1.5 rounded-full bg-emerald-300"></span>
            AUTHENTIC ENTITLEMENT
          </span>
        </div>

        <div class="relative z-10 my-4 flex items-center justify-between gap-4">
          <div class="min-w-0 flex-1">
            <div class="font-mono text-[11px] tracking-[0.14em] text-white/70 uppercase">SELECTED SPECIFICATION</div>
            <div class="mt-1 text-xl md:text-2xl font-extrabold tracking-tight text-white truncate">
              {{ selectedSkuName || productTitle }}
            </div>
            <div v-if="selectedSkuName" class="mt-1 text-xs text-white/75 truncate">{{ productTitle }}</div>
          </div>
          <img v-if="shownImage" :src="currentImage" :alt="productTitle" @error="failedImage = currentImage"
            class="h-16 w-16 md:h-20 md:w-20 shrink-0 rounded-2xl object-cover border border-white/25 shadow-lg" />
        </div>

        <div class="relative z-10 flex items-center justify-between border-t border-dashed border-white/30 pt-3.5 font-mono text-xs text-white/85 whitespace-nowrap">
          <span>PASS #{{ String(productId || 101).padStart(4, '0') }}</span>
          <span class="text-sm font-bold text-white">{{ priceLabel || 'INSTANT DELIVERY' }}</span>
        </div>
      </div>
    </div>

    <div v-if="images.length > 1" class="mt-3 flex gap-2 overflow-x-auto p-1 scrollbar-hide">
      <button
        v-for="(image, index) in images"
        :key="index"
        type="button"
        class="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-muted transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        :class="currentImage === image ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : 'opacity-60 hover:opacity-100'"
        :aria-label="`${productTitle} ${index + 1}`"
        :aria-pressed="currentImage === image"
        @click="emit('update:currentImage', image)"
      >
        <img :src="image" alt="" loading="lazy" class="h-full w-full object-cover" />
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  images: string[]
  currentImage: string
  productTitle: string
  productId?: number | string
  selectedSkuName?: string
  priceLabel?: string
}>()

const emit = defineEmits<{
  'update:currentImage': [value: string]
}>()

const stageBox = ref<HTMLElement | null>(null)
const failedImage = ref('')
const shownImage = computed(() => (props.currentImage && props.currentImage !== failedImage.value ? props.currentImage : ''))

const dealKey = ref(0)
watch(() => props.selectedSkuName, () => {
  dealKey.value++
})

const rx = ref(5)
const ry = ref(-8)
const sx = ref(35)
const sy = ref(25)

const tiltStyle = computed(() => ({
  transform: `rotateX(${rx.value}deg) rotateY(${ry.value}deg)`,
  transition: 'transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1)',
}))

const shineStyle = computed(() => ({
  background: `radial-gradient(circle at ${sx.value}% ${sy.value}%, rgba(255, 250, 230, 0.24), transparent 42%)`,
}))

const onMouseMove = (e: MouseEvent) => {
  if (!stageBox.value) return
  const r = stageBox.value.getBoundingClientRect()
  const nx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2)))
  const ny = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2)))
  rx.value = Number((5 - ny * 7).toFixed(2))
  ry.value = Number((-8 + nx * 10).toFixed(2))
  sx.value = Math.round(50 + nx * 35)
  sy.value = Math.round(35 + ny * 28)
}

const onMouseLeave = () => {
  rx.value = 5
  ry.value = -8
  sx.value = 35
  sy.value = 25
}

let touchStartX = 0
const onTouchStart = (e: TouchEvent) => {
  touchStartX = e.touches[0]?.clientX ?? 0
}
const onTouchEnd = (e: TouchEvent) => {
  const diff = touchStartX - (e.changedTouches[0]?.clientX ?? 0)
  const count = props.images.length
  const index = props.images.indexOf(props.currentImage)
  if (Math.abs(diff) < 50 || count <= 1 || index === -1) return
  emit('update:currentImage', props.images[(index + (diff > 0 ? 1 : -1) + count) % count] ?? '')
}
</script>

<style scoped>
.suite-deal-card {
  animation: suiteDealIn 380ms cubic-bezier(0.2, 0.85, 0.25, 1) both;
}
@keyframes suiteDealIn {
  from {
    opacity: 0.35;
    transform: translateY(14px) rotateX(14deg) rotateY(-18deg) scale(0.96);
  }
  to {
    opacity: 1;
  }
}
</style>
