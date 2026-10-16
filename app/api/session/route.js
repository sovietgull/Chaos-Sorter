import { NextResponse } from 'next/server';
import { readRole } from '@/lib/auth';

export async function GET() {
  return NextResponse.json({ role: readRole() });
}
