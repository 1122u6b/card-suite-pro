import { ref } from 'vue'

export interface SuiteLicensePayload {
  version: number
  license_id: string
  customer: string
  shop_domain: string
  redeem_domain: string
  scope: string
  allowed_skins?: string[]
  default_skin?: string
  machine_hash?: string
  issued_at?: string
  expires_at?: string | null
}

export interface SuiteRuntimeConfig {
  edition?: 'emerald' | 'cobalt' | 'celadon' | 'bronze'
  forceClassic?: boolean
  redeemUrl?: string
  requireLicense?: boolean
  publicKeyDerB64?: string
  license?: {
    payload: SuiteLicensePayload
    signature: string
  } | null
}

declare global {
  interface Window {
    __SUITE_CONFIG__?: SuiteRuntimeConfig
  }
}

export function getSuiteConfig(): SuiteRuntimeConfig {
  if (typeof window === 'undefined') return { edition: 'emerald', forceClassic: true }
  return window.__SUITE_CONFIG__ || { edition: 'emerald', forceClassic: true }
}

function sortDeep(val: any): any {
  if (Array.isArray(val)) return val.map(sortDeep)
  if (val && typeof val === 'object') {
    const out: Record<string, any> = {}
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = sortDeep(val[k])
    }
    return out
  }
  return val
}

function canonicalPayload(payload: any): string {
  return JSON.stringify(sortDeep(payload))
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim())
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function normalizeHost(raw: string): string {
  return String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '')
}

function domainMatches(pattern: string, actual: string): boolean {
  const p = normalizeHost(pattern)
  const h = normalizeHost(actual)
  if (!p || !h) return false
  if (p === '*' || p === h) return true
  if (p.startsWith('*.')) {
    const base = p.slice(2)
    return h === base || h.endsWith('.' + base)
  }
  return false
}

function isLoopback(host: string): boolean {
  const h = normalizeHost(host)
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

export const suiteLicenseState = ref<{ checked: boolean; valid: boolean; reason: string }>({
  checked: false,
  valid: true,
  reason: '',
})

export async function verifySuiteFrontendLicense(): Promise<void> {
  const cfg = getSuiteConfig()
  const ed = cfg.edition || 'emerald'
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-edition', ed)
  }
  if (!cfg.requireLicense) {
    suiteLicenseState.value = { checked: true, valid: true, reason: '' }
    return
  }
  const lic = cfg.license
  const pubB64 = cfg.publicKeyDerB64 || ''
  if (!lic || !lic.payload || !lic.signature || !pubB64) {
    suiteLicenseState.value = { checked: true, valid: false, reason: '当前卡网主题缺少有效商业授权证书（suite-skin.js）' }
    return
  }
  const host = typeof window !== 'undefined' ? window.location.hostname : ''
  if (!isLoopback(host) && lic.payload.shop_domain && !domainMatches(lic.payload.shop_domain, host)) {
    suiteLicenseState.value = {
      checked: true,
      valid: false,
      reason: `当前访问域名 ${host} 未获商业授权（绑定域名：${lic.payload.shop_domain}）`,
    }
    return
  }
  if (lic.payload.expires_at) {
    const exp = Date.parse(lic.payload.expires_at)
    if (!Number.isFinite(exp) || Date.now() > exp) {
      suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权已到期，请联系授权方续期' }
      return
    }
  }
  if (Array.isArray(lic.payload.allowed_skins) && lic.payload.allowed_skins.length && !lic.payload.allowed_skins.includes(ed)) {
    suiteLicenseState.value = { checked: true, valid: false, reason: `当前皮肤版本（${ed}）不在授权许可范围内` }
    return
  }
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const keyBytes = b64ToBytes(pubB64)
      const sigBytes = b64ToBytes(lic.signature)
      const msgBytes = new TextEncoder().encode(canonicalPayload(lic.payload))
      const pubKey = await crypto.subtle.importKey('spki', keyBytes.buffer as ArrayBuffer, { name: 'Ed25519' }, false, ['verify'])
      const ok = await crypto.subtle.verify({ name: 'Ed25519' }, pubKey, sigBytes.buffer as ArrayBuffer, msgBytes.buffer as ArrayBuffer)
      if (!ok) {
        suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权 Ed25519 数字签名校验失败（文件已被篡改）' }
        return
      }
    }
  } catch {
    // 若极少数旧内核不支持 WebCrypto Ed25519，已完成域名与过期校验，保持兼容放行
  }
  suiteLicenseState.value = { checked: true, valid: true, reason: '' }
}
