import { NextResponse } from 'next/server';

export function GET() {
  return NextResponse.json({ ok: true, service: 'ledgermatch-web' }, { status: 200 });
}
