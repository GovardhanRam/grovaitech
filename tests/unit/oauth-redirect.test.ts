import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/auth/callback/route'
import { createServerClient } from '@/lib/supabase/server'
import { resolveOAuthRedirectUrl, resolveCallbackOrigin } from '@/lib/auth/redirect'

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(),
  createAdminClient: vi.fn(),
}))

describe('OAuth Redirect URL & Callback Origin Resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
  })

  it('preserves http://localhost:3000/auth/callback for local development', () => {
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'http://localhost:3000', nodeEnv: 'development' })
    ).toBe('http://localhost:3000/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'http://127.0.0.1:3000', nodeEnv: 'development' })
    ).toBe('http://127.0.0.1:3000/auth/callback')
  })

  it('uses trusted Grovaitech production domains with HTTPS and upgrades non-local http to https', () => {
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'https://www.grovaitech.com', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'https://grovaitech.com', nodeEnv: 'production' })
    ).toBe('https://grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'http://www.grovaitech.com', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
  })

  it('rejects untrusted browserOrigin and siteUrl values in resolveOAuthRedirectUrl', () => {
    expect(
      resolveOAuthRedirectUrl({
        browserOrigin: 'https://evil.com',
        siteUrl: 'https://phishing.example.org',
        nodeEnv: 'production',
      })
    ).toBe('https://www.grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({
        browserOrigin: 'https://www.grovaitech.com.evil.com',
        nodeEnv: 'production',
      })
    ).toBe('https://www.grovaitech.com/auth/callback')
  })

  it('respects NEXT_PUBLIC_SITE_URL when browserOrigin is absent and domain is trusted', () => {
    expect(
      resolveOAuthRedirectUrl({ siteUrl: 'https://www.grovaitech.com/', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
  })

  it('resolves callback origin safely for localhost vs trusted production domains', () => {
    expect(
      resolveCallbackOrigin(
        new URL('http://localhost:3000/auth/callback'),
        undefined,
        { nodeEnv: 'development' }
      )
    ).toBe('http://localhost:3000')
    expect(
      resolveCallbackOrigin(
        new URL('http://www.grovaitech.com/auth/callback'),
        undefined,
        { nodeEnv: 'production' }
      )
    ).toBe('https://www.grovaitech.com')
    expect(
      resolveCallbackOrigin(
        new URL('http://localhost:3000/auth/callback'),
        new Headers({ 'x-forwarded-host': 'www.grovaitech.com', 'x-forwarded-proto': 'http' }),
        { nodeEnv: 'production' }
      )
    ).toBe('https://www.grovaitech.com')
    expect(
      resolveCallbackOrigin(
        new URL('http://internal-server:3000/auth/callback'),
        new Headers({ 'x-forwarded-host': 'grovaitech.com', 'x-forwarded-proto': 'https' }),
        { nodeEnv: 'production' }
      )
    ).toBe('https://grovaitech.com')
  })

  it('supports Vercel preview domains only under explicit VERCEL_ENV=preview policy', () => {
    expect(
      resolveCallbackOrigin(
        new URL('https://grovaitech-git-fix.vercel.app/auth/callback'),
        new Headers({ 'x-forwarded-host': 'grovaitech-git-fix.vercel.app' }),
        { nodeEnv: 'production', vercelEnv: 'preview', vercelUrl: 'grovaitech-git-fix.vercel.app' }
      )
    ).toBe('https://grovaitech-git-fix.vercel.app')

    // Rejects arbitrary third-party vercel.app domains even in preview
    expect(
      resolveCallbackOrigin(
        new URL('https://www.grovaitech.com/auth/callback'),
        new Headers({ 'x-forwarded-host': 'attacker-evil.vercel.app' }),
        { nodeEnv: 'production', vercelEnv: 'preview', vercelUrl: 'grovaitech-git-fix.vercel.app' }
      )
    ).toBe('https://www.grovaitech.com')

    // Rejects preview domains when VERCEL_ENV is production
    expect(
      resolveCallbackOrigin(
        new URL('https://www.grovaitech.com/auth/callback'),
        new Headers({ 'x-forwarded-host': 'grovaitech-git-fix.vercel.app' }),
        { nodeEnv: 'production', vercelEnv: 'production' }
      )
    ).toBe('https://www.grovaitech.com')
  })

  it('rejects malicious and untrusted x-forwarded-host values and falls back safely', async () => {
    const maliciousHosts = [
      'evil.com',
      'attacker.vercel.app',
      'www.grovaitech.com.evil.com',
      'evil-grovaitech.com',
      'www.grovaitech.com:8443',
      'www.grovaitech.com@evil.com',
      'www.grovaitech.com/evil',
      'localhost:3000',
    ]

    for (const badHost of maliciousHosts) {
      expect(
        resolveCallbackOrigin(
          new URL('https://www.grovaitech.com/auth/callback'),
          new Headers({ 'x-forwarded-host': badHost, 'x-forwarded-proto': 'https' }),
          { nodeEnv: 'production' }
        )
      ).toBe('https://www.grovaitech.com')
    }

    // Also verify end-to-end callback route ignores spoofed x-forwarded-host
    const mockSupabase = {
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'test-user-id' } },
          error: null,
        }),
      },
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue({
                data: [{ id: 'mem-1', tenant_id: 'tenant-1' }],
                error: null,
              }),
            }),
          }),
        }),
      }),
    }

    vi.mocked(createServerClient).mockResolvedValue(mockSupabase as any)

    const req = new NextRequest('https://www.grovaitech.com/auth/callback?code=valid-code', {
      headers: {
        'x-forwarded-host': 'evil.com',
        'x-forwarded-proto': 'https',
      },
    })
    const res = await GET(req)

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://www.grovaitech.com/dashboard')
  })

  it('uses x-forwarded-host with https in production callback when trusted', async () => {
    const mockSupabase = {
      auth: {
        exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'test-user-id' } },
          error: null,
        }),
      },
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              limit: vi.fn().mockResolvedValue({
                data: [{ id: 'mem-1', tenant_id: 'tenant-1' }],
                error: null,
              }),
            }),
          }),
        }),
      }),
    }

    vi.mocked(createServerClient).mockResolvedValue(mockSupabase as any)

    const req = new NextRequest('http://internal-server:3000/auth/callback?code=valid-code', {
      headers: {
        'x-forwarded-host': 'www.grovaitech.com',
        'x-forwarded-proto': 'https',
      },
    })
    const res = await GET(req)

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://www.grovaitech.com/dashboard')
  })
})
