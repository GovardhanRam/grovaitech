/**
 * Grovaitech AI Platform
 * app/api/rag-search/route.ts
 *
 * Tenant-scoped Grounded Business Knowledge Search API.
 * Retrieves verified enterprise knowledge strictly scoped and authorized to the client/tenant.
 * Rejects unauthorized cross-tenant requests and prevents IDOR/BOLA attacks.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { searchClientKnowledge } from '@/lib/knowledge'
import { requireTenantAccess, isPlatformAdmin, getActiveTenantMemberships } from '@/lib/auth'

interface AuthenticatedOperator {
  id: string
  email?: string
}

/**
 * Authenticates the caller operator session strictly via Supabase Auth SSR getUser().
 * Fails closed if no valid authenticated user is found.
 */
async function getAuthenticatedOperator(): Promise<AuthenticatedOperator | null> {
  try {
    const supabase = await createServerClient()
    if (supabase && typeof supabase.auth?.getUser === 'function') {
      const { data: { user }, error } = await supabase.auth.getUser()
      if (!error && user && user.id) {
        return {
          id: user.id,
          email: user.email,
        }
      }
    }
  } catch {
    // Fail closed
  }

  return null
}

export async function POST(request: NextRequest) {
  try {
    const operator = await getAuthenticatedOperator()
    if (!operator || !operator.id) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authenticated operator session required.', errorCode: 'UNAUTHENTICATED' },
        { status: 401 }
      )
    }

    const body = await request.json().catch(() => ({}))
    const { query, category, clientId } = body || {}
    if (!query || typeof query !== 'string' || !query.trim()) {
      return NextResponse.json({ error: 'Validation Error: Query is required.' }, { status: 400 })
    }

    // Strict Tenant Identity Authorization Check
    // An authenticated user can only query tenants they are active members of (or self/database-backed platform admin).
    let targetClientId = operator.id
    if (clientId && typeof clientId === 'string' && clientId.trim()) {
      const requestedTenant = clientId.trim()
      const isAdmin = await isPlatformAdmin(operator.id)
      const isSelf = requestedTenant === operator.id

      if (!isAdmin && !isSelf) {
        const access = await requireTenantAccess(requestedTenant)
        if (!access.success) {
          return NextResponse.json(
            {
              error: 'Forbidden: You are not authorized to query knowledge for another organization.',
              errorCode: 'FORBIDDEN_CROSS_TENANT',
            },
            { status: 403 }
          )
        }
      }
      targetClientId = requestedTenant
    } else {
      const memberships = await getActiveTenantMemberships(operator.id)
      if (memberships.length > 0) {
        targetClientId = memberships[0].tenant_id
      }
    }

    const searchResult = await searchClientKnowledge({
      clientId: targetClientId,
      query: query.trim(),
      category: typeof category === 'string' ? category : undefined,
    })

    return NextResponse.json({
      query: query.trim(),
      answer: searchResult.answer,
      items: searchResult.items,
      found: searchResult.found,
      referencedDocs: searchResult.referencedDocs,
    })

  } catch (error) {
    console.error('[RAG Search API Error]', error)
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 })
  }
}
