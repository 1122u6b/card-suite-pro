<template>
  <div id="app" class="min-h-screen bg-background text-foreground flex flex-col">
    <template v-if="suiteLicenseState.valid">
      <template v-if="shellReady">
        <VaultLayout v-if="activeTemplate === 'vault' && !isResellerConsole">
          <ErrorBoundary>
            <RouterView v-slot="{ Component }">
              <Transition name="page-fade" mode="out-in">
                <component :is="Component" />
              </Transition>
            </RouterView>
          </ErrorBoundary>
        </VaultLayout>

        <AtelierLayout v-else-if="activeTemplate === 'atelier' && !isResellerConsole">
          <ErrorBoundary>
            <RouterView v-slot="{ Component }">
              <Transition name="page-fade" mode="out-in">
                <component :is="Component" />
              </Transition>
            </RouterView>
          </ErrorBoundary>
        </AtelierLayout>

        <template v-else>
          <Navbar v-if="!isResellerConsole" />
          <main class="flex-1" :class="isResellerConsole ? '' : 'pb-14 lg:pb-0'">
            <ErrorBoundary>
              <RouterView v-slot="{ Component }">
                <Transition name="page-fade" mode="out-in">
                  <component :is="Component" />
                </Transition>
              </RouterView>
            </ErrorBoundary>
          </main>
          <Footer v-if="!isResellerConsole" />
          <BackToTop v-if="!isResellerConsole" />
          <MobileBottomNav v-if="!isResellerConsole" />
        </template>
      </template>

      <Loading :loading="appStore.loading" />
      <Toast />
      <ConfirmDialog />
    </template>

    <SuiteLicenseGuard v-else-if="suiteLicenseState.checked" />
    <Loading v-else :loading="true" />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from './stores/app'
import { getActiveTemplate, hasTemplateHint, rememberTemplate } from './templates/registry'
import { suiteLicenseState, verifySuiteFrontendLicense } from './utils/suiteConfig'
import SuiteLicenseGuard from './components/SuiteLicenseGuard.vue'
import Navbar from './components/Navbar.vue'
import Footer from './components/Footer.vue'
import Loading from './components/Loading.vue'
import Toast from './components/Toast.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import ErrorBoundary from './components/ErrorBoundary.vue'
import BackToTop from './components/BackToTop.vue'
import MobileBottomNav from './components/MobileBottomNav.vue'

const VaultLayout = defineAsyncComponent(() => import('./templates/vault/layout/VaultLayout.vue'))
const AtelierLayout = defineAsyncComponent(() => import('./templates/atelier/layout/AtelierLayout.vue'))

const appStore = useAppStore()
const route = useRoute()
const isResellerConsole = computed(() => route.meta.resellerConsole === true)
const activeTemplate = computed(() => getActiveTemplate())

const shellReady = ref(hasTemplateHint())
if (!shellReady.value) {
  watch(() => appStore.config, (config) => { if (config) shellReady.value = true }, { immediate: true })
  void useRouter().isReady().catch(() => {}).finally(() => { shellReady.value = true })
}
watch(() => appStore.config?.storefront_template, (value) => rememberTemplate(value), { immediate: true })

void verifySuiteFrontendLicense()
onMounted(() => {
  if (!suiteLicenseState.value.checked) {
    void verifySuiteFrontendLicense()
  }
})
</script>

<style>
.page-fade-enter-active,
.page-fade-leave-active {
  transition: opacity 200ms ease;
}

.page-fade-enter-from,
.page-fade-leave-to {
  opacity: 0;
}
</style>
