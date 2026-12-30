/**
 * Grovaitech AI Platform
 * app/api/integrations/credentials/route.ts
 *
 * REST API Endpoint for Provider Credential Onboarding, Rotation, Revocation, and Status.
 * Strictly gated behind authenticated operator session.
 * Rejects cross-tenant and unauthenticated access with 401/403.
 * Never outputs raw tokens, decrypted secrets, encrypted envelopes, or masked token fragments.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getAuthenticatedUser, requireTenantAccess } from '@/lib/auth'
import {
  onboardCredential,
  rotateCredential,
  revokeCredential,
  getSafeCredentialStatus,
} from '@/lib/integrations/onboarding'
import type { IntegrationProvider } from '@/lib/integrations/types'

function canManageTenantCredentials(access: { isPlatformAdmin: boolean; role: string }): boolean {
  return access.isPlatformAdmin || access.role === 'owner' || access.role === 'admin'
}

/**
 * POST /api/integrations/credentials
 * Actions:
 *   - onboard (default): Configure new credentials (rejects if active credential exists)
 *   - rotate: Rotate credentials for provider (resets certification_status to CONFIGURED)
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser()
    if (!user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authenticated operator session required.', errorCode: 'UNAUTHENTICATED' },
        { status: 401 }
      )
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON payload in request body.' },
        { status: 400 }
      )
    }

    const {
      action = 'onboard',
      clientId,
      deploymentId,
      provider,
      credentials,
      metadata,
    } = body || {}

    const cleanClientId = typeof clientId === 'string' ? clientId.trim() : ''
    const cleanDeploymentId = typeof deploymentId === 'string' ? deploymentId.trim() : ''
    const cleanProvider = typeof provider === 'string' ? provider.trim() : ''

    if (!cleanClientId || !cleanDeploymentId || !cleanProvider) {
      return NextResponse.json(
        { error: 'Missing required parameters: clientId, deploymentId, and provider are required.' },
        { status: 400 }
      )
    }

    const access = await requireTenantAccess(cleanClientId)
    if (!access.success) {
      return NextResponse.json(
        {
          error: access.status === 401
            ? 'Unauthorized: Valid authenticated operator session required.'
            : 'Forbidden: You do not have permission to access this workspace.',
          errorCode: access.status === 401 ? 'UNAUTHENTICATED' : 'UNAUTHORIZED',
        },
        { status: access.status }
      )
    }

    if (!canManageTenantCredentials(access)) {
      return NextResponse.json(
        {
          error: 'Forbidden: Workspace owner, admin, or platform admin role required to manage credentials.',
          errorCode: 'UNAUTHORIZED',
        },
        { status: 403 }
      )
    }

    if (action === 'rotate') {
      const result = await rotateCredential({
        clientId: access.tenantId,
        deploymentId: cleanDeploymentId,
        provider: cleanProvider as IntegrationProvider,
        credentials: credentials || {},
        metadata,
      })

      if (!result.success) {
        const statusCode =
          result.errorCode === 'UNAUTHORIZED' ? 403 :
          result.errorCode === 'DEPLOYMENT_NOT_FOUND' || result.errorCode === 'CREDENTIAL_NOT_FOUND' ? 404 :
          result.errorCode === 'VALIDATION_FAILED' ? 400 : 409
        return NextResponse.json({ error: result.error, errorCode: result.errorCode }, { status: statusCode })
      }

      return NextResponse.json({ success: true, data: result.data }, { status: 200 })
    }

    // Default: onboard
    const result = await onboardCredential({
      clientId: access.tenantId,
      deploymentId: cleanDeploymentId,
      provider: cleanProvider as IntegrationProvider,
      credentials: credentials || {},
      metadata,
    })

    if (!result.success) {
      const statusCode =
        result.errorCode === 'UNAUTHORIZED' ? 403 :
        result.errorCode === 'DEPLOYMENT_NOT_FOUND' ? 404 :
        result.errorCode === 'CREDENTIAL_CONFLICT' ? 409 :
        result.errorCode === 'VALIDATION_FAILED' ? 400 : 422
      return NextResponse.json({ error: result.error, errorCode: result.errorCode }, { status: statusCode })
    }

    return NextResponse.json({ success: true, data: result.data }, { status: 201 })
  } catch (err) {
    console.error('[Credentials API POST Error]', err)
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 })
  }
}

/**
 * GET /api/integrations/credentials?clientId=...&deploymentId=...&provider=...
 * Retrieves safe credential status. Never returns secret tokens or masked fragments.
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser()
    if (!user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authenticated operator session required.', errorCode: 'UNAUTHENTICATED' },
        { status: 401 }
      )
    }

    const { searchParams } = new URL(request.url)
    const cleanClientId = (searchParams.get('clientId') || '').trim()
    const cleanDeploymentId = (searchParams.get('deploymentId') || '').trim()
    const cleanProvider = (searchParams.get('provider') || '').trim()

    if (!cleanClientId || !cleanDeploymentId || !cleanProvider) {
      return NextResponse.json(
        { error: 'Missing query parameters: clientId, deploymentId, and provider are required.' },
        { status: 400 }
      )
    }

    const access = await requireTenantAccess(cleanClientId)
    if (!access.success) {
      return NextResponse.json(
        {
          error: access.status === 401
            ? 'Unauthorized: Valid authenticated operator session required.'
            : 'Forbidden: You do not have permission to access this workspace.',
          errorCode: access.status === 401 ? 'UNAUTHENTICATED' : 'UNAUTHORIZED',
        },
        { status: access.status }
      )
    }

    const status = await getSafeCredentialStatus({
      clientId: access.tenantId,
      deploymentId: cleanDeploymentId,
      provider: cleanProvider as IntegrationProvider,
    })

    return NextResponse.json({ success: true, data: status }, { status: 200 })
  } catch (err) {
    console.error('[Credentials API GET Error]', err)
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 })
  }
}

/**
 * DELETE /api/integrations/credentials
 * Revokes provider credential.
 */
export async function DELETE(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser()
    if (!user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authenticated operator session required.', errorCode: 'UNAUTHENTICATED' },
        { status: 401 }
      )
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      // If not JSON body, check search params
      const { searchParams } = new URL(request.url)
      body = {
        clientId: searchParams.get('clientId'),
        deploymentId: searchParams.get('deploymentId'),
        provider: searchParams.get('provider'),
      }
    }

    const { clientId, deploymentId, provider } = body || {}
    const cleanClientId = typeof clientId === 'string' ? clientId.trim() : ''
    const cleanDeploymentId = typeof deploymentId === 'string' ? deploymentId.trim() : ''
    const cleanProvider = typeof provider === 'string' ? provider.trim() : ''

    if (!cleanClientId || !cleanDeploymentId || !cleanProvider) {
      return NextResponse.json(
        { error: 'Missing required parameters: clientId, deploymentId, and provider are required.' },
        { status: 400 }
      )
    }

    const access = await requireTenantAccess(cleanClientId)
    if (!access.success) {
      return NextResponse.json(
        {
          error: access.status === 401
            ? 'Unauthorized: Valid authenticated operator session required.'
            : 'Forbidden: You do not have permission to access this workspace.',
          errorCode: access.status === 401 ? 'UNAUTHENTICATED' : 'UNAUTHORIZED',
        },
        { status: access.status }
      )
    }

    if (!canManageTenantCredentials(access)) {
      return NextResponse.json(
        {
          error: 'Forbidden: Workspace owner, admin, or platform admin role required to manage credentials.',
          errorCode: 'UNAUTHORIZED',
        },
        { status: 403 }
      )
    }

    const result = await revokeCredential({
      clientId: access.tenantId,
      deploymentId: cleanDeploymentId,
      provider: cleanProvider as IntegrationProvider,
    })

    if (!result.success) {
      const statusCode =
        result.errorCode === 'UNAUTHORIZED' ? 403 :
        result.errorCode === 'DEPLOYMENT_NOT_FOUND' || result.errorCode === 'CREDENTIAL_NOT_FOUND' ? 404 : 400
      return NextResponse.json({ error: result.error, errorCode: result.errorCode }, { status: statusCode })
    }

    return NextResponse.json({ success: true, data: result.data }, { status: 200 })
  } catch (err) {
    console.error('[Credentials API DELETE Error]', err)
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 })
  }
}
