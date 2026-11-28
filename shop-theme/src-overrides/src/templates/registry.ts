import { useAppStore } from '../stores/app'
import { getSuiteConfig } from '../utils/suiteConfig'

export type StorefrontTemplate = 'classic' | 'vault' | 'atelier'

export const STOREFRONT_TEMPLATES: StorefrontTemplate[] = ['classic', 'vault', 'atelier']
export const DEFAULT_TEMPLATE: StorefrontTemplate = 'classic'

const OVERRIDE_KEY = 'dj-storefront-template'
const REMEMBER_KEY = 'dj-storefront-template-last'

const isTemplate = (value: unknown): value is StorefrontTemplate =>
    typeof value === 'string' && (STOREFRONT_TEMPLATES as string[]).includes(value)

const readOverride = (): StorefrontTemplate | null => {
    try {
        const value = localStorage.getItem(OVERRIDE_KEY)
        return isTemplate(value) ? value : null
    } catch {
        return null
    }
}

const readRemembered = (): StorefrontTemplate | null => {
    try {
        const value = localStorage.getItem(REMEMBER_KEY)
        return isTemplate(value) ? value : null
    } catch {
        return null
    }
}

let rememberedTemplate = typeof window === 'undefined' ? null : readRemembered()

export const rememberTemplate = (value: unknown): void => {
    if (!isTemplate(value) || value === rememberedTemplate) return
    rememberedTemplate = value
    try {
        localStorage.setItem(REMEMBER_KEY, value)
    } catch { /* ignore */ }
}

export const hasTemplateHint = (): boolean => {
    if (getSuiteConfig().forceClassic !== false) return true
    return readOverride() !== null || rememberedTemplate !== null
}

export const initTemplateOverride = (): void => {
    if (typeof window === 'undefined') return
    try {
        const param = new URLSearchParams(window.location.search).get('template')
        if (param === 'reset') {
            localStorage.removeItem(OVERRIDE_KEY)
        } else if (isTemplate(param)) {
            localStorage.setItem(OVERRIDE_KEY, param)
        }
    } catch { /* ignore */ }
}

export const getActiveTemplate = (): StorefrontTemplate => {
    if (getSuiteConfig().forceClassic !== false) return 'classic'
    const override = readOverride()
    if (override) return override
    try {
        const appStore = useAppStore()
        const fromConfig = appStore.config?.storefront_template
        if (isTemplate(fromConfig)) return fromConfig
    } catch { /* ignore */ }
    return rememberedTemplate ?? DEFAULT_TEMPLATE
}

const vaultViews = import.meta.glob('./vault/**/*.vue')
const atelierViews = import.meta.glob('./atelier/**/*.vue')

type ViewLoader = () => Promise<unknown>

export const templateView = (name: string, classicLoader: ViewLoader): ViewLoader => {
    return () => {
        const active = getActiveTemplate()
        if (active === 'vault') {
            const loader = vaultViews[`./vault/${name}.vue`]
            if (loader) return loader()
        } else if (active === 'atelier') {
            const loader = atelierViews[`./atelier/${name}.vue`]
            if (loader) return loader()
        }
        return classicLoader()
    }
}
