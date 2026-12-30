/**
 * Grovaitech AI Platform
 * app/api/deployments/[deploymentId]/messages/route.ts
 *
 * Inbound Deployment Runtime REST Ingress Boundary.
 * Accepts inbound customer messages for an activated Client Deployment,
 * validates deployment identity server-side, routes to the Live Deployment Runner,
 * and returns tenant-attributed agent responses and tool execution results.
 */

import { NextRequest, NextResponse } from 'next/server'
import { executeLiveDeploymentTurn, sanitizeErrorMessage } from '@/lib/deployment/live-executor'
import type { ConversationTurn } from '@/lib/ai/runtime'

export interface InboundDeploymentMessageBody {
  message: string
  history?: ConversationTurn[]
  customerContext?: {
    name?: string
    phone?: string
    email?: string
  }
}

/**
 * POST /api/deployments/[deploymentId]/messages
 * Handles inbound customer message turns targeting a specific client deployment.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ deploymentId: string }> | { deploymentId: string } }
) {
  try {
    // 1. Resolve Route Parameters
    const rawParams = await context.params
    const deploymentId = rawParams?.deploymentId?.trim()

    if (!deploymentId) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation Error: deploymentId path parameter is required.',
        },
        { status: 400 }
      )
    }

    // 2. Parse & Validate Request Body
    let body: InboundDeploymentMessageBody
    try {
      body = await request.json()
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation Error: Request body must be valid JSON.',
        },
        { status: 400 }
      )
    }

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation Error: Request body is missing or invalid.',
        },
        { status: 400 }
      )
    }

    const { message, history, customerContext } = body

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation Error: A non-empty "message" string is required.',
        },
        { status: 422 }
      )
    }

    // 3. Delegate to Live Deployment Runner (Server-Controlled Security Boundary)
    // Caller cannot supply employeeSlug, clientId, tools, or executionMode.
    const result = await executeLiveDeploymentTurn({
      deploymentId,
      message: message.trim(),
      history: Array.isArray(history) ? history : [],
      customerContext: {
        name: customerContext?.name?.trim() || null,
        phone: customerContext?.phone?.trim() || null,
        email: customerContext?.email?.trim() || null,
      },
      channel: 'api',
    })

    // 4. Return Structured Result
    if (!result.success) {
      const isAiUnavailable =
        result.errorCode === 'AI_PROVIDER_UNAVAILABLE' ||
        result.errorCode === 'SIMULATED_RESPONSE_BLOCKED'

      if (isAiUnavailable) {
        return NextResponse.json(
          {
            success: false,
            deploymentId: result.deploymentId,
            clientId: result.clientId,
            employeeSlug: result.employeeSlug,
            employeeName: result.employeeName,
            replyText: '',
            executedTools: [],
            errorCode: result.errorCode,
            error: 'AI service is temporarily unavailable. Please try again later.',
          },
          { status: 503 }
        )
      }

      if (result.error?.startsWith('Security / Lookup Error:')) {
        return NextResponse.json(result, { status: 404 })
      }

      if (result.error?.startsWith('Authorization Error:')) {
        return NextResponse.json(result, { status: 403 })
      }

      if (result.error?.startsWith('Validation Error:')) {
        return NextResponse.json(result, { status: 400 })
      }

      // Pre-runtime, configuration, or unexpected internal failures must never expose internal details
      console.error('[Deployment Inbound Messages API Failure]', {
        deploymentId,
        errorCode: result.errorCode,
        message: sanitizeErrorMessage(result.error),
      })
      return NextResponse.json(
        {
          success: false,
          deploymentId: result.deploymentId,
          clientId: result.clientId,
          employeeSlug: result.employeeSlug,
          employeeName: result.employeeName,
          replyText: '',
          executedTools: [],
          error: 'An unexpected internal error occurred.',
        },
        { status: 500 }
      )
    }

    return NextResponse.json(result, { status: 200 })
  } catch (err: any) {
    console.error('[Deployment Inbound Messages API Exception]', {
      errorName: err?.name || 'Error',
      status: err?.status,
      message: sanitizeErrorMessage(err?.message || String(err)),
    })
    return NextResponse.json(
      {
        success: false,
        error: 'An unexpected internal error occurred.',
      },
      { status: 500 }
    )
  }
}
