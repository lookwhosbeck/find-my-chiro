import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient, type EmailOtpType, type SupabaseClient } from '@supabase/supabase-js';
import { type NextRequest, NextResponse } from 'next/server';

import { sendChiropractorWelcomeEmailIfNeeded } from '@/app/lib/chiropractor-welcome-email.server';
import { renderConfirmInterstitial, renderConfirmRecovery } from '@/app/lib/auth-confirm-page';
import { verifyEmailConfirmTicket } from '@/app/lib/email-confirm-ticket';
import { applyStoredPendingSignup } from '@/app/lib/signup-pending.server';
import { safeNextPath } from '@/app/lib/signup-pending';
import { otpTypesToTry } from '@/app/lib/supabase-auth-verify-url';

const OTP_TYPES = new Set<string>([
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
]);

export const dynamic = 'force-dynamic';

function html(body: string, status = 200) {
  return new NextResponse(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function readConfirmFields(source: URLSearchParams | FormData): {
  tokenHash: string;
  typeRaw: string;
  next: string;
  ticket: string;
} {
  const get = (key: string) => {
    const value = source.get(key);
    return typeof value === 'string' ? value : '';
  };
  return {
    tokenHash: get('token_hash'),
    typeRaw: get('type'),
    next: safeNextPath(get('next')),
    ticket: get('ticket'),
  };
}

/**
 * GET does not consume the one-time token. Mail apps prefetch links; verifying
 * on GET left invited users unconfirmed and stuck on the sign-in error.
 * The page posts back to this route, which confirms the email.
 */
export async function GET(request: NextRequest) {
  const fields = readConfirmFields(new URL(request.url).searchParams);
  if (!fields.tokenHash || !fields.typeRaw || !OTP_TYPES.has(fields.typeRaw)) {
    return html(
      renderConfirmRecovery('That confirmation link is incomplete. Request a new one with the email you used to sign up.'),
      400,
    );
  }
  return html(
    renderConfirmInterstitial({
      tokenHash: fields.tokenHash,
      type: fields.typeRaw,
      nextPath: fields.next,
      ticket: fields.ticket,
    }),
  );
}

export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  if (!form) {
    return html(renderConfirmRecovery('The confirmation form was empty. Open the link from your email again.'), 400);
  }
  const fields = readConfirmFields(form);
  if (!fields.tokenHash || !fields.typeRaw || !OTP_TYPES.has(fields.typeRaw)) {
    return html(
      renderConfirmRecovery('That confirmation link is incomplete. Request a new one with the email you used to sign up.'),
      400,
    );
  }

  const redirectResponse = NextResponse.redirect(`${request.nextUrl.origin}${fields.next}`);
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value, options }) => {
            redirectResponse.cookies.set(name, value, options);
          });
        },
      },
    },
  );

  const ticketUserId = fields.ticket ? verifyEmailConfirmTicket(fields.ticket, fields.tokenHash) : null;
  if (ticketUserId) {
    await copyPendingProfile(ticketUserId);
  }

  const verified = await verifyWithTypeFallback(supabase, fields.tokenHash, fields.typeRaw);
  if (verified.ok === false) {
    if (ticketUserId) {
      const confirmed = await confirmEmailForTicket(ticketUserId);
      const renewed = confirmed ? await signInWithFreshLink(supabase, ticketUserId) : false;
      if (renewed) {
        await afterConfirmedSession(supabase);
        return redirectResponse;
      }
      if (confirmed) {
        return NextResponse.redirect(`${request.nextUrl.origin}/signin?notice=email_confirmed`);
      }
    }
    console.error('auth confirm verifyOtp:', verified.message);
    return html(
      renderConfirmRecovery(
        'This confirmation link was already used or has expired. Send a new one and open it within 7 days. Tap Verify my email on that page — do not rely on the mail app opening it for you.',
      ),
    );
  }

  await afterConfirmedSession(supabase);
  return redirectResponse;
}

async function verifyWithTypeFallback(
  supabase: SupabaseClient,
  tokenHash: string,
  typeRaw: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let message = 'Token has expired or is invalid';
  for (const type of otpTypesToTry(typeRaw)) {
    if (!OTP_TYPES.has(type)) continue;
    const { error } = await supabase.auth.verifyOtp({ type: type as EmailOtpType, token_hash: tokenHash });
    if (!error) return { ok: true };
    message = error.message;
  }
  return { ok: false, message };
}

async function serviceAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function copyPendingProfile(userId: string): Promise<void> {
  const admin = await serviceAdmin();
  if (!admin) return;
  try {
    await applyStoredPendingSignup(admin, userId);
  } catch (e) {
    console.error('auth confirm pending profile:', e);
  }
}

async function confirmEmailForTicket(userId: string): Promise<boolean> {
  const admin = await serviceAdmin();
  if (!admin) return false;
  const { error } = await admin.auth.admin.updateUserById(userId, { email_confirm: true });
  if (error) {
    console.error('auth confirm email_confirm:', error.message);
    return false;
  }
  return true;
}

async function afterConfirmedSession(supabase: SupabaseClient): Promise<void> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user?.id) {
    await copyPendingProfile(user.id);
  }
  const meta = user?.user_metadata as { role?: string; first_name?: string; last_name?: string } | undefined;
  if (user?.id && user.email && user.email_confirmed_at && meta?.role === 'chiropractor') {
    void sendChiropractorWelcomeEmailIfNeeded({
      userId: user.id,
      email: user.email,
      firstName: meta.first_name ?? null,
      lastName: meta.last_name ?? null,
      emailConfirmedAt: user.email_confirmed_at,
    });
  }
}

/**
 * Supabase's own OTP window is shorter than 7 days. A signed ticket on the
 * email link lets us mint a fresh session for that same user until the ticket expires.
 */
async function signInWithFreshLink(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const admin = await serviceAdmin();
  if (!admin) return false;

  const { data: userData, error: userError } = await admin.auth.admin.getUserById(userId);
  const email = userData.user?.email;
  if (userError || !email) {
    console.error('auth confirm ticket user:', userError?.message ?? 'missing email');
    return false;
  }

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
  });
  const hashedToken = link?.properties?.hashed_token;
  if (linkError || !hashedToken) {
    console.error('auth confirm ticket link:', linkError?.message ?? 'missing token');
    return false;
  }

  const { error } = await supabase.auth.verifyOtp({
    type: 'magiclink',
    token_hash: hashedToken,
  });
  if (error) {
    console.error('auth confirm ticket verify:', error.message);
    return false;
  }
  return true;
}
