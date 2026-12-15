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

/**
 * 编译期固化的厂商默认 Ed25519 SPKI DER 公钥（Base64）
 * - 生产构建下默认锁定使用此公钥（或构建期注入的 VITE_SUITE_VENDOR_PUBKEY_B64）
 * - 仅在显式 dev / test 编译模式下才允许通过 suite-skin.js 的 publicKeyDerB64 临时覆盖调试
 */
export const DEFAULT_VENDOR_PUBKEY_DER_B64: string =
  ((import.meta as any).env?.VITE_SUITE_VENDOR_PUBKEY_B64 as string | undefined) ||
  'MCowBQYDK2VwAyEAG+gWLjhk/eVJ+1OEMC8PAI3fFWR1XsPlxj85OsVgXxQ='

function isExplicitDevOrTestMode(): boolean {
  const env = (import.meta as any).env
  return !!(env && (env.DEV === true || env.MODE === 'development' || env.MODE === 'test'))
}

export function getSuiteConfig(): SuiteRuntimeConfig {
  if (typeof window === 'undefined') return { edition: 'emerald', forceClassic: true, requireLicense: true }
  return window.__SUITE_CONFIG__ || { edition: 'emerald', forceClassic: true, requireLicense: true }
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
  const clean = String(b64 || '').trim()
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error('Malformed base64')
  }
  const bin = atob(clean)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

function normalizeHost(raw: string): string {
  const s = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end > 0) return s.slice(1, end)
  }
  return s.replace(/:\d+$/, '')
}

function domainMatches(pattern: string, actual: string): boolean {
  const p = normalizeHost(pattern)
  const h = normalizeHost(actual)
  if (!p || !h || p === '*') return false
  if (p === h) return true
  if (p.startsWith('*.')) {
    const base = p.slice(2)
    if (!base || !base.includes('.')) return false
    return h === base || h.endsWith('.' + base)
  }
  return false
}

function isLoopback(host: string): boolean {
  const h = normalizeHost(host)
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

// 默认严格 fail-closed：在完成 Ed25519 验签前绝不挂载业务视图 (<RouterView />)
export const suiteLicenseState = ref<{ checked: boolean; valid: boolean; reason: string }>({
  checked: false,
  valid: false,
  reason: '',
})

export async function verifySuiteFrontendLicense(): Promise<void> {
  const cfg = getSuiteConfig()
  const ed = cfg.edition || 'emerald'
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-edition', ed)
  }

  const devOrTest = isExplicitDevOrTestMode()
  const mustVerify = devOrTest ? cfg.requireLicense !== false : true
  if (!mustVerify) {
    suiteLicenseState.value = { checked: true, valid: true, reason: '' }
    return
  }

  const lic = cfg.license
  const pubB64 = (devOrTest && cfg.publicKeyDerB64 && cfg.publicKeyDerB64.trim())
    ? cfg.publicKeyDerB64.trim()
    : String(DEFAULT_VENDOR_PUBKEY_DER_B64 || '').trim()

  if (!lic || !lic.payload || !lic.signature || !pubB64) {
    suiteLicenseState.value = { checked: true, valid: false, reason: '当前卡网主题缺少有效商业授权证书（suite-skin.js）' }
    return
  }

  const boundDomain = normalizeHost(lic.payload.shop_domain || '')
  if (!boundDomain || boundDomain === '*') {
    suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权证书未绑定有效的卡网域名（shop_domain）' }
    return
  }

  const host = typeof window !== 'undefined' ? normalizeHost(window.location.hostname) : ''
  const allowDevLoopback = devOrTest && isLoopback(host)
  if (!allowDevLoopback && (!host || !domainMatches(boundDomain, host))) {
    suiteLicenseState.value = {
      checked: true,
      valid: false,
      reason: `当前访问域名 ${host || '(未知)'} 未获商业授权（绑定域名：${boundDomain}）`,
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

  if (typeof crypto === 'undefined' || !crypto.subtle) {
    suiteLicenseState.value = {
      checked: true,
      valid: false,
      reason: '当前浏览器环境不支持 WebCrypto Ed25519 商业授权验签（请使用 HTTPS 访问）',
    }
    return
  }

  try {
    const keyBytes = b64ToBytes(pubB64)
    const sigBytes = b64ToBytes(lic.signature)
    if (sigBytes.byteLength !== 64) {
      suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权 Ed25519 数字签名长度不合法' }
      return
    }
    const msgBytes = new TextEncoder().encode(canonicalPayload(lic.payload))
    const pubKey = await crypto.subtle.importKey('spki', keyBytes.buffer as ArrayBuffer, { name: 'Ed25519' }, false, ['verify'])
    const ok = await crypto.subtle.verify({ name: 'Ed25519' }, pubKey, sigBytes.buffer as ArrayBuffer, msgBytes.buffer as ArrayBuffer)
    if (!ok) {
      suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权 Ed25519 数字签名校验失败（文件已被篡改或公钥不匹配）' }
      return
    }
    suiteLicenseState.value = { checked: true, valid: true, reason: '' }
  } catch {
    suiteLicenseState.value = { checked: true, valid: false, reason: '商业授权签名或公钥格式损坏，Ed25519 验签未通过' }
  }
}
