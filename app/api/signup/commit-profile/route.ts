import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';

import { applyStoredPendingSignup } from '@/app/lib/signup-pending.server';

export const dynamic = 'force-dynamic';

/**
 * Copies the signup wizard off auth user metadata after signUp, when email
 * confirmation means the browser has no session and cannot write under RLS.
 * The commit token was stored in metadata by the same signUp call.
 */
export async function POST(req: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !service || url === 'https://placeholder.supabase.co') {
    return NextResponse.json({ error: 'not_configured' }, { status: 501 });
  }

  const body = (await req.json().catch(() => null)) as { userId?: string; commitToken?: string } | null;
  const userId = body?.userId?.trim() ?? '';
  const commitToken = body?.commitToken?.trim() ?? '';
  if (!userId || !commitToken) {
    return NextResponse.json({ error: 'Missing signup commit' }, { status: 400 });
  }

  const admin = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) {
    return NextResponse.json({ error: 'Unknown account' }, { status: 404 });
  }

  const meta = (data.user.user_metadata ?? {}) as { pending_signup?: unknown; signup_commit_token?: unknown };
  if (!meta.pending_signup) {
    return NextResponse.json({ ok: true, alreadyApplied: true });
  }
  if (typeof meta.signup_commit_token !== 'string' || meta.signup_commit_token !== commitToken) {
    return NextResponse.json({ error: 'Signup commit did not match this account' }, { status: 403 });
  }

  await applyStoredPendingSignup(admin, userId);
  return NextResponse.json({ ok: true });
}
