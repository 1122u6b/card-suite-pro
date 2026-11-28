<template>
  <div class="home-page min-h-screen bg-background text-foreground">
    <section v-if="showHeroSection" class="relative z-10 pt-24">
      <div class="container mx-auto grid gap-4 px-4 lg:grid-cols-12">
        <div v-if="bannerLoading" class="theme-skeleton" :class="[bannerSizeClass, showNewsPanel ? 'lg:col-span-8' : 'lg:col-span-12']"></div>
        <div
          v-else
          class="foil-pass-surface relative isolate flex flex-col justify-end overflow-hidden p-6 md:p-9"
          :class="[bannerSizeClass, showNewsPanel ? 'lg:col-span-8' : 'lg:col-span-12']"
          @touchstart="onBannerTouchStart"
          @touchend="onBannerTouchEnd"
        >
          <Transition name="banner-fade" mode="out-in">
            <img v-if="heroImage" :src="heroImage" :key="heroImage" alt="" class="absolute inset-0 -z-10 h-full w-full object-cover" />
          </Transition>
          <div class="absolute inset-0 -z-10 bg-gradient-to-tr from-black/55 via-black/15 to-transparent"></div>

          <div class="relative z-10 mb-auto flex items-center justify-between">
            <span class="suite-gold-chip"></span>
            <span class="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 font-mono text-[11px] font-bold tracking-wider text-white whitespace-nowrap">
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-300"></span>
              24H INSTANT DELIVERY
            </span>
          </div>

          <h1 class="hero-title relative z-10 line-clamp-2 max-w-[18em] text-2xl font-bold text-white md:text-[38px]">{{ heroTitle }}</h1>
          <p class="relative z-10 mt-2 hidden max-w-xl truncate text-[15px] text-white/85 md:block">{{ heroSubtitle }}</p>
          <div class="relative z-10 mt-4 flex items-center gap-2.5 md:mt-5">
            <button
              type="button"
              class="h-9 w-fit rounded-full bg-white px-4 text-sm font-semibold text-neutral-900 transition-colors hover:bg-neutral-200 whitespace-nowrap md:h-10 md:px-5"
              @click="goToHeroLink"
            >
              {{ heroPrimaryButtonText }}
            </button>
            <a v-if="redeemUrl" :href="redeemUrl" target="_blank" rel="noopener noreferrer"
              class="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/30 bg-white/15 px-4 text-sm font-semibold text-white backdrop-blur-md transition-colors hover:bg-white/25 whitespace-nowrap md:h-10">
              <Zap class="h-4 w-4" />
              <span>已购卡密去兑换</span>
            </a>
          </div>

          <div v-if="bannerCount > 1" class="absolute bottom-2 right-5 z-10 flex items-center gap-1.5 md:bottom-5 md:right-7">
            <button
              v-for="(_, index) in banners"
              :key="`hero-dot-${index}`"
              type="button"
              class="group/dot py-2"
              :aria-label="t('common.switchBanner', { n: index + 1 })"
              :aria-current="index === currentBannerIndex"
              @click="selectHeroBanner(index)"
            >
              <span
                class="block h-1.5 overflow-hidden rounded-full transition-all"
                :class="index === currentBannerIndex ? 'w-8 bg-neutral-50/35' : 'w-1.5 bg-neutral-50/50 group-hover/dot:bg-neutral-50/80'"
              >
                <span v-if="index === currentBannerIndex" :key="currentBannerIndex" class="hero-progress block h-full rounded-full bg-neutral-50"></span>
              </span>
            </button>
          </div>
        </div>

        <aside v-if="showNewsPanel && leadPost" class="theme-float hidden flex-col overflow-hidden rounded-[28px] bg-card p-5 pb-3 lg:col-span-4 lg:flex lg:h-80">
          <h2 class="flex items-center justify-between gap-3 px-1 text-[17px] font-bold whitespace-nowrap">
            {{ t('home.latest.title') }}
            <span class="flex gap-1.5">
              <router-link v-if="blogEnabled" to="/blog" class="theme-pill-link"><Newspaper class="mr-1 h-3.5 w-3.5" aria-hidden="true" />{{ t('nav.blog') }}<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" /></router-link>
              <router-link v-if="noticeEnabled" to="/notice" class="theme-pill-link"><Bell class="mr-1 h-3.5 w-3.5" aria-hidden="true" />{{ t('nav.notice') }}<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" /></router-link>
            </span>
          </h2>

          <router-link
            :to="`/blog/${leadPost.slug}`"
            class="group mt-4 flex min-h-0 flex-1 items-start gap-3 px-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="secondary"><component :is="postTypeIcon(leadPost)" class="h-3 w-3" aria-hidden="true" />{{ postTypeLabel(leadPost) }}</Badge>
                <time class="tabular-nums">{{ formatDate(leadPost.published_at) }}</time>
              </div>
              <h3 class="mt-2 line-clamp-2 text-xl font-bold leading-snug transition-colors group-hover:text-primary">{{ getLocalizedText(leadPost.title) }}</h3>
              <p v-if="getLocalizedText(leadPost.summary)" class="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{{ getLocalizedText(leadPost.summary) }}</p>
            </div>
            <img v-if="leadPost.thumbnail" :src="getImageUrl(leadPost.thumbnail)" alt="" class="h-16 w-16 shrink-0 rounded-xl object-cover" />
          </router-link>

          <ol v-if="posts.length > 1" class="mx-1 divide-y border-t">
            <li v-for="post in posts.slice(1)" :key="post.id">
              <router-link
                :to="`/blog/${post.slug}`"
                class="flex h-9 items-center gap-2.5 text-sm transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"
              >
                <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground" :title="postTypeLabel(post)">
                  <component :is="postTypeIcon(post)" class="h-3.5 w-3.5" aria-hidden="true" />
                  <span class="sr-only">{{ postTypeLabel(post) }}</span>
                </span>
                <span class="min-w-0 flex-1 truncate font-medium">{{ getLocalizedText(post.title) }}</span>
                <time class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ formatDate(post.published_at) }}</time>
              </router-link>
            </li>
          </ol>
        </aside>
      </div>
    </section>

    <ProductCatalog
      class="pb-14"
      :class="showHeroSection ? 'pt-5 lg:pt-6' : 'pt-24'"
      :layout="isListMode ? 'list' : 'grid'"
      @category-name="seoCategoryName = $event"
    />

    <div v-if="latestSectionVisible" :class="showNewsPanel && 'lg:hidden'">
      <hr class="theme-section-divider mx-4 md:mx-auto md:max-w-6xl" />
      <section class="relative z-10 py-12">
        <div class="container mx-auto px-4">
          <div class="mb-6 flex items-end justify-between gap-4">
            <div>
              <h2 class="theme-section-heading text-[1.7rem]">{{ t('home.latest.title') }}</h2>
              <p class="mt-1 text-sm text-muted-foreground">{{ t('home.latest.description') }}</p>
            </div>
            <div class="flex items-center gap-1.5">
              <router-link v-if="blogEnabled" to="/blog" class="theme-pill-link"><Newspaper class="mr-1 h-3.5 w-3.5" aria-hidden="true" />{{ t('nav.blog') }}<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" /></router-link>
              <router-link v-if="noticeEnabled" to="/notice" class="theme-pill-link"><Bell class="mr-1 h-3.5 w-3.5" aria-hidden="true" />{{ t('nav.notice') }}<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" /></router-link>
            </div>
          </div>

          <div v-if="posts.length > 0" class="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
            <article
              v-for="post in posts"
              :key="post.id"
              class="theme-float group flex cursor-pointer flex-col rounded-[22px] bg-card p-5"
              @click="goToPost(post.slug)"
            >
              <div class="mb-2 text-xs text-muted-foreground">{{ formatDate(post.published_at) }}</div>
              <h3 class="line-clamp-2 text-base font-semibold">{{ getLocalizedText(post.title) }}</h3>
              <p class="mt-2 line-clamp-2 text-sm text-muted-foreground">{{ getLocalizedText(post.summary) }}</p>
              <div class="mt-auto pt-4"><span class="theme-pill-link group-hover:bg-foreground group-hover:text-background">{{ t('blog.readMore') }}<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" /></span></div>
            </article>
          </div>
          <div v-else class="rounded-2xl border border-dashed py-12 text-center text-muted-foreground">
            {{ t('blog.empty') }}
          </div>
        </div>
      </section>
    </div>

    <AnnouncementModal
      v-if="activeAnnouncement"
      :announcement="activeAnnouncement"
      :visible="announcementVisible"
      @update:visible="announcementVisible = $event"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Bell, ChevronRight, Newspaper, Zap } from 'lucide-vue-next'
import { postAPI } from '../api'
import { Badge } from '../components/ui/badge'
import { getImageUrl } from '../utils/image'
import { getSuiteConfig } from '../utils/suiteConfig'
import { useLocalized } from '../composables/useProduct'
import { useBannerCarousel } from '../composables/useBannerCarousel'
import { usePageSeo } from '../composables/usePageSeo'
import { useAppStore } from '../stores/app'
import ProductCatalog from '../components/ProductCatalog.vue'
import AnnouncementModal from '../components/AnnouncementModal.vue'
import { useAnnouncement, type HomeAnnouncement } from '../composables/useAnnouncement'

const router = useRouter()
const { t } = useI18n()
const { getLocalizedText } = useLocalized()
const appStore = useAppStore()

const redeemUrl = computed(() => {
  const raw = String(getSuiteConfig().redeemUrl || '').trim()
  return /^https?:\/\//i.test(raw) ? raw : ''
})

const templateMode = computed(() => appStore.config?.template_mode || 'card')
const navBuiltin = computed(() => (appStore.config?.nav_config as { builtin?: Record<string, boolean> } | undefined)?.builtin)
const blogEnabled = computed(() => navBuiltin.value?.blog !== false)
const noticeEnabled = computed(() => navBuiltin.value?.notice !== false)
const latestSectionVisible = computed(() => blogEnabled.value || noticeEnabled.value)
const isListMode = computed(() => templateMode.value === 'list')

const posts = ref<any[]>([])
const { shouldShow } = useAnnouncement()
const activeAnnouncement = ref<HomeAnnouncement | null>(null)
const announcementVisible = ref(false)

const {
  banners,
  bannerLoading,
  currentBannerIndex,
  bannerCount,
  showHeroSection,
  heroImage,
  heroTitle,
  heroSubtitle,
  heroPrimaryButtonText,
  loadBanners,
  selectHeroBanner,
  goToHeroLink,
  onBannerTouchStart,
  onBannerTouchEnd,
  stopHeroAutoPlay,
} = useBannerCarousel()

const showNewsPanel = computed(() => latestSectionVisible.value && posts.value.length > 0)
const leadPost = computed(() => posts.value[0])
const postTypeIcon = (post: { type?: string }) => (post.type === 'notice' ? Bell : Newspaper)
const postTypeLabel = (post: { type?: string }) => (post.type === 'notice' ? t('nav.notice') : t('nav.blog'))
const bannerSizeClass = 'h-52 rounded-[22px] md:h-64 md:rounded-[28px] lg:h-80'

const route = useRoute()
const seoCategoryName = ref('')
usePageSeo({
  canonicalPath: () => route.path,
  title: () => {
    if (route.name === 'category-products') return seoCategoryName.value || t('nav.products')
    if (route.name === 'products') return t('nav.products')
    return undefined
  },
})

const formatDate = (dateString: string) => {
  if (!dateString) return ''
  return new Date(dateString).toLocaleDateString()
}

const goToPost = (slug: string) => {
  router.push(`/blog/${slug}`)
}

const loadLatestPosts = async () => {
  if (!latestSectionVisible.value) return
  try {
    const params: Record<string, unknown> = { page: 1, page_size: 4 }
    if (blogEnabled.value && !noticeEnabled.value) params.type = 'blog'
    if (!blogEnabled.value && noticeEnabled.value) params.type = 'notice'
    const response = await postAPI.list(params)
    posts.value = response.data.data || []
  } catch (error) {
    console.error('Failed to load posts:', error)
  }
}

const showAnnouncementIfNeeded = () => {
  const announcement = appStore.config?.announcement as HomeAnnouncement | undefined
  if (announcement && shouldShow(announcement)) {
    activeAnnouncement.value = announcement
    announcementVisible.value = true
  }
}

onMounted(async () => {
  await appStore.loadConfig()
  await Promise.all([loadBanners(), loadLatestPosts()])
  showAnnouncementIfNeeded()
})

onUnmounted(() => {
  stopHeroAutoPlay()
})
</script>

<style scoped>
.banner-fade-enter-active,
.banner-fade-leave-active {
  transition: opacity 300ms ease;
}
.banner-fade-enter-from,
.banner-fade-leave-to {
  opacity: 0;
}
.hero-title {
  line-height: 1.1;
  letter-spacing: -0.03em;
  text-wrap: balance;
}
.hero-progress {
  transform-origin: left;
  animation: hero-progress 5s linear both;
}
@keyframes hero-progress {
  from { transform: scaleX(0); }
}
@media (prefers-reduced-motion: reduce) {
  .hero-progress { animation: none; }
}
</style>
