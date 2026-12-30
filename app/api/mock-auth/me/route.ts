/**
 * Grovaitech AI Platform
 * app/api/mock-auth/me/route.ts
 *
 * Mock me endpoint. Retrieves current session user info.
 */

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';

export async function GET() {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'Not Found' }, { status: 404 });
  }

  try {
    const cookieStore = await cookies();
    const session = cookieStore.get('grovaitech_session')?.value;
    
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    
    return NextResponse.json({ user: JSON.parse(session) });
  } catch (error) {
    console.error('[Mock Auth Me Error]', error);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 });
  }
}
