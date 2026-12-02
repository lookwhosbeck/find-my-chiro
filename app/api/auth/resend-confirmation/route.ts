import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';

import { canonicalAppOrigin } from '@/app/lib/app-origin.server';
import { renderResendResult } from '@/app/lib/auth-confirm-page';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const email = String(form?.get('email') ?? '').trim().toLowerCase();
  const origin = canonicalAppOrigin();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return new NextResponse(renderResendResult('Enter the email you used to sign up, then send the link again.'), {
      status: 400,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anon || url === 'https://placeholder.supabase.co') {
    return new NextResponse(renderResendResult('Email confirmation is not configured on this server.'), {
      status: 501,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  const supabase = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: `${origin}/auth/confirm` },
  });
  if (error) {
    console.error('resend confirmation:', error.message);
  }

  return new NextResponse(
    renderResendResult(
      'If that address is waiting on confirmation, a new Movyn link is on its way. Open it and tap Verify my email. Links stay usable for 7 days.',
    ),
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}
