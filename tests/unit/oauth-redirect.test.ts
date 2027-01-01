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

  it('uses https://www.grovaitech.com/auth/callback in production and upgrades non-local http to https', () => {
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'https://www.grovaitech.com', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ browserOrigin: 'http://www.grovaitech.com', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
    expect(
      resolveOAuthRedirectUrl({ nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
  })

  it('respects NEXT_PUBLIC_SITE_URL when browserOrigin is absent', () => {
    expect(
      resolveOAuthRedirectUrl({ siteUrl: 'https://www.grovaitech.com/', nodeEnv: 'production' })
    ).toBe('https://www.grovaitech.com/auth/callback')
  })

  it('resolves callback origin safely for localhost vs production', () => {
    expect(
      resolveCallbackOrigin(new URL('http://localhost:3000/auth/callback'))
    ).toBe('http://localhost:3000')
    expect(
      resolveCallbackOrigin(new URL('http://www.grovaitech.com/auth/callback'))
    ).toBe('https://www.grovaitech.com')
    expect(
      resolveCallbackOrigin(
        new URL('http://localhost:3000/auth/callback'),
        new Headers({ 'x-forwarded-host': 'www.grovaitech.com', 'x-forwarded-proto': 'http' })
      )
    ).toBe('https://www.grovaitech.com')
  })

  it('uses x-forwarded-host with https in production callback when behind proxy', async () => {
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
