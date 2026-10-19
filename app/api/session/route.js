import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';

export async function GET() {
  const s = await getSession();
  return NextResponse.json({
    role: s?.role || null,
    user: s?.user || null,
    owner: s?.owner || null,
    principal: !!s?.principal,
  });
}
