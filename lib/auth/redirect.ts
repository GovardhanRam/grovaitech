/**
 * Grovaitech AI Platform
 * lib/auth/redirect.ts
 *
 * Environment-aware OAuth redirect URL helpers.
 * - Production / non-local hosts always resolve to https://...
 * - Local development (localhost / 127.0.0.1) preserves http://localhost:...
 * - Rejects malformed hosts to prevent open-redirect or header-injection issues.
 */

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return LOCAL_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost')
}

function normalizeOrigin(rawOrigin: string, forceHttpsInNonLocal = true): string | null {
  const trimmed = rawOrigin.trim()
  if (!trimmed) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (forceHttpsInNonLocal && !isLocalHostname(parsed.hostname)) {
      parsed.protocol = 'https:'
    }
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Resolves the OAuth `redirectTo` URL passed to `supabase.auth.signInWithOAuth`.
 * Preserves the active browser origin (so PKCE verifier cookies match the callback origin),
 * enforces HTTPS for non-local origins, and supports NEXT_PUBLIC_SITE_URL / NEXT_PUBLIC_APP_URL
 * as fallbacks when `browserOrigin` is unavailable.
 */
export function resolveOAuthRedirectUrl(options?: {
  browserOrigin?: string
  siteUrl?: string
  appUrl?: string
  nodeEnv?: string
}): string {
  const browserOrigin = options?.browserOrigin
    ? normalizeOrigin(options.browserOrigin, true)
    : null

  if (browserOrigin) {
    return `${browserOrigin}/auth/callback`
  }

  const configuredUrl = options?.siteUrl ?? process.env.NEXT_PUBLIC_SITE_URL ?? options?.appUrl ?? process.env.NEXT_PUBLIC_APP_URL
  if (configuredUrl) {
    const normalized = normalizeOrigin(configuredUrl, true)
    if (normalized) {
      return `${normalized}/auth/callback`
    }
  }

  const env = options?.nodeEnv ?? process.env.NODE_ENV
  if (env === 'production') {
    return 'https://www.grovaitech.com/auth/callback'
  }

  return 'http://localhost:3000/auth/callback'
}

/**
 * Resolves the canonical origin for server-side redirects inside `/auth/callback`.
 * Uses `x-forwarded-host` when present and valid (e.g. behind Vercel's proxy),
 * enforces HTTPS for non-local origins, and falls back to `requestUrl.origin`.
 */
export function resolveCallbackOrigin(
  requestUrl: URL,
  headers?: Pick<Headers, 'get'> | null
): string {
  const forwardedHostRaw = headers?.get('x-forwarded-host')?.split(',')[0]?.trim()
  const forwardedProtoRaw = headers?.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()

  if (forwardedHostRaw && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(forwardedHostRaw)) {
    const hostWithoutPort = forwardedHostRaw.split(':')[0].toLowerCase()
    const isLocal = isLocalHostname(hostWithoutPort)
    const protocol = isLocal
      ? forwardedProtoRaw === 'https'
        ? 'https:'
        : 'http:'
      : 'https:'
    return `${protocol}//${forwardedHostRaw}`
  }

  if (!isLocalHostname(requestUrl.hostname) && requestUrl.protocol === 'http:') {
    return `https://${requestUrl.host}`
  }

  return requestUrl.origin
}
