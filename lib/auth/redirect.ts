/**
 * Grovaitech AI Platform
 * lib/auth/redirect.ts
 *
 * Hardened, environment-aware OAuth redirect URL helpers.
 * - Production allows only explicitly trusted Grovaitech domains:
 *   www.grovaitech.com and grovaitech.com (HTTPS only).
 * - Local development (NODE_ENV !== 'production') preserves localhost / 127.0.0.1.
 * - Vercel preview domains are allowed only when VERCEL_ENV === 'preview' and
 *   match either VERCEL_URL or the strict grovaitech-*.vercel.app project pattern.
 * - Unknown or malformed forwarded hosts are rejected and fall back safely.
 */

const CANONICAL_PRODUCTION_ORIGIN = 'https://www.grovaitech.com'
const CANONICAL_LOCAL_ORIGIN = 'http://localhost:3000'

const TRUSTED_PRODUCTION_HOSTNAMES = new Set([
  'www.grovaitech.com',
  'grovaitech.com',
])

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

// Single-label Vercel preview hostname owned by Grovaitech (e.g. grovaitech-git-fix-team.vercel.app)
const GROVAITECH_VERCEL_PREVIEW_REGEX = /^grovaitech(?:-[a-z0-9-]+)*\.vercel\.app$/

// Strict host[:port] syntax (no userinfo, path, query, whitespace, or scheme)
const STRICT_HOST_HEADER_REGEX = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/

export interface RedirectPolicyContext {
  nodeEnv?: string
  vercelEnv?: string
  vercelUrl?: string
}

export function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return LOCAL_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')
}

function stripPort(host: string): string {
  const trimmed = host.trim().toLowerCase()
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']')
    return endBracket !== -1 ? trimmed.slice(0, endBracket + 1) : trimmed
  }
  const colonIndex = trimmed.indexOf(':')
  return colonIndex !== -1 ? trimmed.slice(0, colonIndex) : trimmed
}

function isTrustedVercelPreviewHostname(
  hostname: string,
  context?: RedirectPolicyContext
): boolean {
  const vercelEnv = (context?.vercelEnv ?? process.env.VERCEL_ENV ?? '').trim().toLowerCase()
  if (vercelEnv !== 'preview') {
    return false
  }

  const normalized = hostname.trim().toLowerCase()
  if (!normalized.endsWith('.vercel.app')) {
    return false
  }

  const configuredVercelUrl = (context?.vercelUrl ?? process.env.VERCEL_URL ?? '').trim().toLowerCase()
  if (configuredVercelUrl) {
    const expectedHost = stripPort(configuredVercelUrl.replace(/^https?:\/\//, ''))
    if (expectedHost && normalized === expectedHost) {
      return true
    }
  }

  return GROVAITECH_VERCEL_PREVIEW_REGEX.test(normalized)
}

export function isTrustedHost(
  rawHost: string,
  context?: RedirectPolicyContext
): boolean {
  const trimmed = rawHost.trim()
  if (!trimmed || !STRICT_HOST_HEADER_REGEX.test(trimmed)) {
    return false
  }

  const hostname = stripPort(trimmed)
  const hasExplicitPort = trimmed.includes(':') && !trimmed.startsWith('[')

  if (TRUSTED_PRODUCTION_HOSTNAMES.has(hostname)) {
    // Reject non-standard ports on production domains
    return !hasExplicitPort
  }

  if (isTrustedVercelPreviewHostname(hostname, context)) {
    return !hasExplicitPort
  }

  const nodeEnv = (context?.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase()
  if (nodeEnv !== 'production' && isLocalHostname(hostname)) {
    return true
  }

  return false
}

function normalizeTrustedOrigin(
  rawOrigin: string,
  context?: RedirectPolicyContext
): string | null {
  const trimmed = rawOrigin.trim()
  if (!trimmed) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (parsed.username || parsed.password) {
      return null
    }
    if (!isTrustedHost(parsed.host, context)) {
      return null
    }
    if (!isLocalHostname(parsed.hostname)) {
      parsed.protocol = 'https:'
    }
    return parsed.origin
  } catch {
    return null
  }
}

function getSafeFallbackOrigin(context?: RedirectPolicyContext): string {
  const nodeEnv = (context?.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase()
  return nodeEnv === 'production' ? CANONICAL_PRODUCTION_ORIGIN : CANONICAL_LOCAL_ORIGIN
}

/**
 * Resolves the OAuth `redirectTo` URL passed to `supabase.auth.signInWithOAuth`.
 * Preserves trusted browser origins (so PKCE verifier cookies match the callback origin),
 * enforces HTTPS for non-local trusted origins, and rejects external/untrusted origins.
 */
export function resolveOAuthRedirectUrl(options?: {
  browserOrigin?: string
  siteUrl?: string
  appUrl?: string
  nodeEnv?: string
  vercelEnv?: string
  vercelUrl?: string
}): string {
  const context: RedirectPolicyContext = {
    nodeEnv: options?.nodeEnv,
    vercelEnv: options?.vercelEnv,
    vercelUrl: options?.vercelUrl,
  }

  const browserOrigin = options?.browserOrigin
    ? normalizeTrustedOrigin(options.browserOrigin, context)
    : null

  if (browserOrigin) {
    return `${browserOrigin}/auth/callback`
  }

  const configuredUrl =
    options?.siteUrl ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    options?.appUrl ??
    process.env.NEXT_PUBLIC_APP_URL

  if (configuredUrl) {
    const normalized = normalizeTrustedOrigin(configuredUrl, context)
    if (normalized) {
      return `${normalized}/auth/callback`
    }
  }

  return `${getSafeFallbackOrigin(context)}/auth/callback`
}

/**
 * Resolves the canonical origin for server-side redirects inside `/auth/callback`.
 * Accepts `x-forwarded-host` ONLY when it matches the trusted host policy
 * (explicit Grovaitech production domains, validated Vercel preview hosts, or
 * localhost in non-production). Unknown or malformed forwarded hosts are rejected
 * and fall back safely to the trusted `requestUrl` origin or canonical origin.
 */
export function resolveCallbackOrigin(
  requestUrl: URL,
  headers?: Pick<Headers, 'get'> | null,
  context?: RedirectPolicyContext
): string {
  const forwardedHostRaw = headers?.get('x-forwarded-host')?.split(',')[0]?.trim()
  const forwardedProtoRaw = headers?.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()

  if (forwardedHostRaw && isTrustedHost(forwardedHostRaw, context)) {
    const hostWithoutPort = stripPort(forwardedHostRaw)
    const isLocal = isLocalHostname(hostWithoutPort)
    const protocol = isLocal
      ? forwardedProtoRaw === 'https'
        ? 'https:'
        : 'http:'
      : 'https:'
    return `${protocol}//${forwardedHostRaw.toLowerCase()}`
  }

  const trustedRequestOrigin = normalizeTrustedOrigin(requestUrl.origin, context)
  if (trustedRequestOrigin) {
    return trustedRequestOrigin
  }

  return getSafeFallbackOrigin(context)
}
