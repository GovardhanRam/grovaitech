/**
 * Grovaitech AI Platform
 * app/api/mock-db/route.ts
 *
 * Mock database API endpoints.
 * Handles client-side query delegation when Supabase credentials are not present.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getMockDb, saveMockDb } from '@/lib/supabase/mockDbHelper';

const ALLOWED_MOCK_TABLES = new Set([
  'users',
  'chats',
  'messages',
  'documents',
  'clients',
  'clinic_bookings',
  'real_estate_leads',
  'workflow_executions',
  'client_deployments',
  'client_knowledge_items',
]);

function isMockDisabledInProduction() {
  return process.env.NODE_ENV === 'production';
}

export async function GET(request: NextRequest) {
  if (isMockDisabledInProduction()) {
    return NextResponse.json({ error: 'Not Found' }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const table = searchParams.get('table');
  const filterField = searchParams.get('filterField');
  const filterVal = searchParams.get('filterVal');
  const orderField = searchParams.get('orderField');
  const orderAsc = searchParams.get('orderAsc') === 'true';
  const limit = searchParams.get('limit');
  const single = searchParams.get('single') === 'true';

  if (!table) {
    return NextResponse.json({ error: 'Table is required' }, { status: 400 });
  }

  if (!ALLOWED_MOCK_TABLES.has(table)) {
    return NextResponse.json({ error: 'Invalid table' }, { status: 400 });
  }

  try {
    const db = getMockDb();
    const dbRecord = db as unknown as Record<string, unknown>;
    const rawRecords = dbRecord[table];
    const records = Array.isArray(rawRecords) ? rawRecords : [];

    let result = [...records];
    if (filterField && filterVal !== null && filterVal !== undefined) {
      result = result.filter((r) => String(r[filterField]) === String(filterVal));
    }

    if (orderField) {
      result.sort((a, b) => {
        const valA = a[orderField];
        const valB = b[orderField];
        if (valA < valB) return orderAsc ? -1 : 1;
        if (valA > valB) return orderAsc ? 1 : -1;
        return 0;
      });
    }

    if (limit) {
      result = result.slice(0, parseInt(limit));
    }

    if (single) {
      return NextResponse.json({ data: result[0] || null });
    }

    return NextResponse.json({ data: result });
  } catch (error) {
    console.error('[Mock DB GET Error]', error);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (isMockDisabledInProduction()) {
    return NextResponse.json({ error: 'Not Found' }, { status: 404 });
  }

  try {
    const { action, table, data, filterField, filterVal } = await request.json();

    if (!table) {
      return NextResponse.json({ error: 'Table is required' }, { status: 400 });
    }

    if (!ALLOWED_MOCK_TABLES.has(table)) {
      return NextResponse.json({ error: 'Invalid table' }, { status: 400 });
    }

    const db = getMockDb();
    const dbRecord = db as unknown as Record<string, unknown>;
    const rawRecords = dbRecord[table];
    const records = Array.isArray(rawRecords) ? rawRecords : [];

    if (action === 'insert') {
      const newRecords = Array.isArray(data) ? data : [data];
      const inserted = newRecords.map((r: any) => ({
        id: r.id || `mock-${table}-${Math.random().toString(36).substring(2, 9)}`,
        created_at: r.created_at || new Date().toISOString(),
        ...r
      }));
      records.push(...inserted);
      dbRecord[table] = records;
      saveMockDb(db);
      return NextResponse.json({ data: Array.isArray(data) ? inserted : inserted[0] });
    }

    if (action === 'update') {
      const updated: any[] = [];
      const updatedRecords = records.map((r: any) => {
        if (filterField && String(r[filterField]) === String(filterVal)) {
          const up = { ...r, ...data };
          updated.push(up);
          return up;
        }
        return r;
      });
      dbRecord[table] = updatedRecords;
      saveMockDb(db);
      return NextResponse.json({ data: updated });
    }

    if (action === 'delete') {
      const remaining = records.filter((r: any) => !filterField || String(r[filterField]) !== String(filterVal));
      const deleted = records.filter((r: any) => filterField && String(r[filterField]) === String(filterVal));
      dbRecord[table] = remaining;
      saveMockDb(db);
      return NextResponse.json({ data: deleted });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('[Mock DB POST Error]', error);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 });
  }
}
