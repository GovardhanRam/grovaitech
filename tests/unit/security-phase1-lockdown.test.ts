/**
 * Grovaitech AI Platform
 * tests/unit/security-phase1-lockdown.test.ts
 *
 * Targeted Regression Tests for Phase 1A Critical Security Remediation:
 * 1. /api/integrations/credentials rejects unsigned grovaitech_session cookies,
 *    enforces tenant membership on GET/POST/DELETE, and enforces owner/admin/platform-admin
 *    roles on POST/DELETE.
 * 2. /api/rag-search rejects unsigned grovaitech_session cookies (including admin UUID
 *    and self-tenant spoofing) and hides raw internal error messages on 500.
 * 3. /api/mock-db and /api/mock-auth/* return 404 when NODE_ENV === 'production',
 *    and /api/mock-db rejects non-allowlisted tables in non-production.
 * 4. isPlatformAdmin() requires tenant.type === 'internal' even for platform roles.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const { mockServerAuth, mockTenantAuth, mockKnowledge } = vi.hoisted(() => ({
  mockServerAuth: {
    getUser: vi.fn(),
  },
  mockTenantAuth: {
    getAuthenticatedUser: vi.fn(),
    requireTenantAccess: vi.fn(),
    isPlatformAdmin: vi.fn(),
    getActiveTenantMemberships: vi.fn(),
  },
  mockKnowledge: {
    searchClientKnowledge: vi.fn(),
  },
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: vi.fn(async () => ({ auth: mockServerAuth })),
  createAdminClient: vi.fn(async () => ({ auth: mockServerAuth })),
}))

vi.mock('@/lib/auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth')>('@/lib/auth')
  return {
    ...actual,
    getAuthenticatedUser: mockTenantAuth.getAuthenticatedUser,
    requireTenantAccess: mockTenantAuth.requireTenantAccess,
    isPlatformAdmin: mockTenantAuth.isPlatformAdmin,
    getActiveTenantMemberships: mockTenantAuth.getActiveTenantMemberships,
  }
})

vi.mock('@/lib/knowledge', async () => {
  const actual = await vi.importActual<typeof import('@/lib/knowledge')>('@/lib/knowledge')
  return {
    ...actual,
    searchClientKnowledge: mockKnowledge.searchClientKnowledge,
  }
})

import {
  GET as credsGet,
  POST as credsPost,
  DELETE as credsDelete,
} from '@/app/api/integrations/credentials/route'
import { POST as ragSearchPost } from '@/app/api/rag-search/route'
import { GET as mockDbGet, POST as mockDbPost } from '@/app/api/mock-db/route'
import { POST as mockLoginPost } from '@/app/api/mock-auth/login/route'
import { POST as mockSignupPost } from '@/app/api/mock-auth/signup/route'
import { GET as mockMeGet } from '@/app/api/mock-auth/me/route'
import { POST as mockLogoutPost } from '@/app/api/mock-auth/logout/route'
import { MemoryCredentialStore, setCredentialStore } from '@/lib/integrations/credentials'
import { isPlatformAdmin as realIsPlatformAdmin } from '@/lib/auth/tenant'

const TEST_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

function forgedCookieHeader(payload: Record<string, unknown>) {
  return `grovaitech_session=${encodeURIComponent(JSON.stringify(payload))}`
}

function makeAuthSuccess(overrides: Partial<any> = {}) {
  return {
    success: true,
    user: { id: 'usr-a', email: 'owner@tenant-a.test' },
    tenant: { id: 'tenant-a', name: 'Tenant A', slug: 'tenant-a', type: 'customer', industry: 'Tech', status: 'active' },
    tenantId: 'tenant-a',
    membership: { role: 'owner', status: 'active' },
    role: 'owner',
    isPlatformAdmin: false,
    ...overrides,
  }
}

describe('Phase 1A Security Lockdown Regression Suite', () => {
  let memoryStore: MemoryCredentialStore
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.ENCRYPTION_MASTER_KEY = TEST_MASTER_KEY
    memoryStore = new MemoryCredentialStore()
    setCredentialStore(memoryStore)

    memoryStore.addDeployment({
      id: 'dep-a',
      client_id: 'tenant-a',
      status: 'active',
      runtime_config: { operating_parameters: { whatsapp_phone_number_id: '111222333' } },
    })
    memoryStore.addDeployment({
      id: 'dep-b',
      client_id: 'tenant-b',
      status: 'active',
      runtime_config: { operating_parameters: { whatsapp_phone_number_id: '444555666' } },
    })

    mockServerAuth.getUser.mockResolvedValue({ data: { user: null }, error: new Error('No session') })
    mockTenantAuth.getAuthenticatedUser.mockResolvedValue(null)
    mockTenantAuth.requireTenantAccess.mockResolvedValue({
      success: false,
      error: 'Authentication required.',
      status: 401,
      user: null,
    })
    mockTenantAuth.isPlatformAdmin.mockResolvedValue(false)
    mockTenantAuth.getActiveTenantMemberships.mockResolvedValue([])
    mockKnowledge.searchClientKnowledge.mockResolvedValue({
      found: true,
      answer: 'Tenant knowledge',
      items: [],
      referencedDocs: '',
    })
  })

  afterEach(() => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv
  })

  describe('1. /api/integrations/credentials', () => {
    const forgedAdmin = forgedCookieHeader({ id: 'op-admin', email: 'evil@test.com', role: 'admin' })

    it('rejects forged grovaitech_session cookie on POST, GET, and DELETE with 401', async () => {
      const postRes = await credsPost(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'POST',
          headers: { cookie: forgedAdmin },
          body: JSON.stringify({
            clientId: 'tenant-a',
            deploymentId: 'dep-a',
            provider: 'meta_whatsapp',
            credentials: { accessToken: 'EAAB_forged', phoneNumberId: '111222333' },
          }),
        })
      )
      expect(postRes.status).toBe(401)

      const getRes = await credsGet(
        new NextRequest(
          'http://localhost:3000/api/integrations/credentials?clientId=tenant-a&deploymentId=dep-a&provider=meta_whatsapp',
          { method: 'GET', headers: { cookie: forgedAdmin } }
        )
      )
      expect(getRes.status).toBe(401)

      const delRes = await credsDelete(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'DELETE',
          headers: { cookie: forgedAdmin },
          body: JSON.stringify({
            clientId: 'tenant-a',
            deploymentId: 'dep-a',
            provider: 'meta_whatsapp',
          }),
        })
      )
      expect(delRes.status).toBe(401)
    })

    it('rejects authenticated cross-tenant access on GET, POST, and DELETE with 403', async () => {
      mockTenantAuth.getAuthenticatedUser.mockResolvedValue({ id: 'usr-a', email: 'owner@tenant-a.test' })
      mockTenantAuth.requireTenantAccess.mockResolvedValue({
        success: false,
        error: 'Forbidden',
        status: 403,
        user: { id: 'usr-a' },
      })

      const getRes = await credsGet(
        new NextRequest(
          'http://localhost:3000/api/integrations/credentials?clientId=tenant-b&deploymentId=dep-b&provider=meta_whatsapp',
          { method: 'GET' }
        )
      )
      expect(getRes.status).toBe(403)

      const postRes = await credsPost(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'POST',
          body: JSON.stringify({
            clientId: 'tenant-b',
            deploymentId: 'dep-b',
            provider: 'meta_whatsapp',
            credentials: { accessToken: 'EAAB_cross', phoneNumberId: '444555666' },
          }),
        })
      )
      expect(postRes.status).toBe(403)

      const delRes = await credsDelete(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'DELETE',
          body: JSON.stringify({
            clientId: 'tenant-b',
            deploymentId: 'dep-b',
            provider: 'meta_whatsapp',
          }),
        })
      )
      expect(delRes.status).toBe(403)
    })

    it('rejects viewer/member mutations on POST and DELETE with 403 while permitting GET', async () => {
      mockTenantAuth.getAuthenticatedUser.mockResolvedValue({ id: 'usr-viewer', email: 'viewer@tenant-a.test' })
      mockTenantAuth.requireTenantAccess.mockResolvedValue(makeAuthSuccess({ role: 'viewer', isPlatformAdmin: false }))

      const getRes = await credsGet(
        new NextRequest(
          'http://localhost:3000/api/integrations/credentials?clientId=tenant-a&deploymentId=dep-a&provider=meta_whatsapp',
          { method: 'GET' }
        )
      )
      expect(getRes.status).toBe(200)

      const postRes = await credsPost(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'POST',
          body: JSON.stringify({
            clientId: 'tenant-a',
            deploymentId: 'dep-a',
            provider: 'meta_whatsapp',
            credentials: { accessToken: 'EAAB_viewer', phoneNumberId: '111222333' },
          }),
        })
      )
      expect(postRes.status).toBe(403)

      const delRes = await credsDelete(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'DELETE',
          body: JSON.stringify({
            clientId: 'tenant-a',
            deploymentId: 'dep-a',
            provider: 'meta_whatsapp',
          }),
        })
      )
      expect(delRes.status).toBe(403)
    })

    it('allows verified platform admin to onboard credentials for target tenant', async () => {
      mockTenantAuth.getAuthenticatedUser.mockResolvedValue({ id: 'usr-plat', email: 'ops@grovaitech.com' })
      mockTenantAuth.requireTenantAccess.mockResolvedValue(
        makeAuthSuccess({ tenantId: 'tenant-b', role: 'platform_super_admin', isPlatformAdmin: true })
      )

      const res = await credsPost(
        new NextRequest('http://localhost:3000/api/integrations/credentials', {
          method: 'POST',
          body: JSON.stringify({
            clientId: 'tenant-b',
            deploymentId: 'dep-b',
            provider: 'meta_whatsapp',
            credentials: { accessToken: 'EAAB_admin_ok', phoneNumberId: '444555666' },
          }),
        })
      )
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(body.success).toBe(true)
      expect(body.data?.clientId).toBe('tenant-b')
    })
  })

  describe('2. /api/rag-search', () => {
    it('rejects forged grovaitech_session cookie with platform-admin UUID (no admin DB lookup)', async () => {
      const req = new NextRequest('http://localhost:3000/api/rag-search', {
        method: 'POST',
        headers: { cookie: forgedCookieHeader({ id: 'real-admin-uuid', role: 'platform_super_admin' }) },
        body: JSON.stringify({ query: 'secret pricing', clientId: 'tenant-b' }),
      })

      const res = await ragSearchPost(req)
      expect(res.status).toBe(401)
      expect(mockTenantAuth.isPlatformAdmin).not.toHaveBeenCalled()
      expect(mockKnowledge.searchClientKnowledge).not.toHaveBeenCalled()
    })

    it('rejects forged grovaitech_session cookie with victim UUID and omitted clientId', async () => {
      const req = new NextRequest('http://localhost:3000/api/rag-search', {
        method: 'POST',
        headers: { cookie: forgedCookieHeader({ id: 'victim-uuid' }) },
        body: JSON.stringify({ query: 'hours' }),
      })

      const res = await ragSearchPost(req)
      expect(res.status).toBe(401)
      expect(mockTenantAuth.getActiveTenantMemberships).not.toHaveBeenCalled()
      expect(mockKnowledge.searchClientKnowledge).not.toHaveBeenCalled()
    })

    it('rejects forged grovaitech_session cookie with id equal to clientId', async () => {
      const req = new NextRequest('http://localhost:3000/api/rag-search', {
        method: 'POST',
        headers: { cookie: forgedCookieHeader({ id: 'tenant-b' }) },
        body: JSON.stringify({ query: 'fees', clientId: 'tenant-b' }),
      })

      const res = await ragSearchPost(req)
      expect(res.status).toBe(401)
      expect(mockKnowledge.searchClientKnowledge).not.toHaveBeenCalled()
    })

    it('sanitizes unexpected errors with generic 500 message', async () => {
      mockServerAuth.getUser.mockResolvedValue({
        data: { user: { id: 'usr-a', email: 'a@test.com' } },
        error: null,
      })
      mockKnowledge.searchClientKnowledge.mockRejectedValueOnce(new Error('SQL relation secret_internal_table failed'))

      const req = new NextRequest('http://localhost:3000/api/rag-search', {
        method: 'POST',
        body: JSON.stringify({ query: 'fees', clientId: 'usr-a' }),
      })

      const res = await ragSearchPost(req)
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toBe('Internal server error.')
      expect(JSON.stringify(body)).not.toContain('secret_internal_table')
    })
  })

  describe('3. /api/mock-db and /api/mock-auth/* production gating', () => {
    it('returns 404 for all mock endpoints when NODE_ENV === production', async () => {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'

      expect((await mockDbGet(new NextRequest('http://localhost:3000/api/mock-db?table=users'))).status).toBe(404)
      expect(
        (
          await mockDbPost(
            new NextRequest('http://localhost:3000/api/mock-db', {
              method: 'POST',
              body: JSON.stringify({ action: 'insert', table: 'users', data: { email: 'x@y.com' } }),
            })
          )
        ).status
      ).toBe(404)
      expect(
        (
          await mockLoginPost(
            new NextRequest('http://localhost:3000/api/mock-auth/login', {
              method: 'POST',
              body: JSON.stringify({ email: 'admin@grovaitech.com', password: 'wrong' }),
            })
          )
        ).status
      ).toBe(404)
      expect(
        (
          await mockSignupPost(
            new NextRequest('http://localhost:3000/api/mock-auth/signup', {
              method: 'POST',
              body: JSON.stringify({ email: 'new@test.com', password: 'pass' }),
            })
          )
        ).status
      ).toBe(404)
      expect((await mockMeGet()).status).toBe(404)
      expect((await mockLogoutPost()).status).toBe(404)
    })

    it('rejects non-allowlisted tables on /api/mock-db in non-production', async () => {
      const settingsRes = await mockDbGet(new NextRequest('http://localhost:3000/api/mock-db?table=settings'))
      expect(settingsRes.status).toBe(400)

      const protoRes = await mockDbGet(new NextRequest('http://localhost:3000/api/mock-db?table=__proto__'))
      expect(protoRes.status).toBe(400)
    })
  })

  describe('4. isPlatformAdmin() internal tenant enforcement', () => {
    it('returns false when platform_super_admin or platform_operator belongs to a customer tenant', async () => {
      expect(
        await realIsPlatformAdmin('u-1', [
          {
            id: 'm-1',
            tenant_id: 'cust-1',
            user_id: 'u-1',
            role: 'platform_super_admin',
            status: 'active',
            created_at: '',
            updated_at: '',
            tenant: { id: 'cust-1', name: 'Cust', slug: 'cust', type: 'customer', industry: 'Tech', status: 'active', created_at: '', updated_at: '' },
          },
        ])
      ).toBe(false)

      expect(
        await realIsPlatformAdmin('u-2', [
          {
            id: 'm-2',
            tenant_id: 'cust-2',
            user_id: 'u-2',
            role: 'platform_operator',
            status: 'active',
            created_at: '',
            updated_at: '',
            tenant: { id: 'cust-2', name: 'Cust 2', slug: 'cust-2', type: 'customer', industry: 'Tech', status: 'active', created_at: '', updated_at: '' },
          },
        ])
      ).toBe(false)
    })

    it('returns true for platform roles in an internal tenant', async () => {
      expect(
        await realIsPlatformAdmin('u-3', [
          {
            id: 'm-3',
            tenant_id: 'grovaitech-internal',
            user_id: 'u-3',
            role: 'platform_operator',
            status: 'active',
            created_at: '',
            updated_at: '',
            tenant: { id: 'grovaitech-internal', name: 'Internal', slug: 'grovaitech-internal', type: 'internal', industry: 'Tech', status: 'active', created_at: '', updated_at: '' },
          },
        ])
      ).toBe(true)
    })
  })
})
