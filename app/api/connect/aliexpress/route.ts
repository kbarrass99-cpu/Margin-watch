import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { ALIEXPRESS_CALLBACK_PATH, ALIEXPRESS_STATE_COOKIE, authorizeUrl, dsConfigured } from '@/lib/aliexpressDs';
import { SITE } from '@/lib/site';

// Starts "Connect AliExpress": sends the signed-in owner to AliExpress to
// authorise MarginCanary to read their orders. A one-time state value in a
// short-lived cookie ties the answer back to this browser.
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(`${SITE.url}/login?next=/dashboard`);
  if (!dsConfigured()) return NextResponse.redirect(`${SITE.url}/dashboard?aliexpress=unavailable`);

  const state = randomBytes(16).toString('hex');
  const res = NextResponse.redirect(authorizeUrl(`${SITE.url}${ALIEXPRESS_CALLBACK_PATH}`, state));
  res.cookies.set(ALIEXPRESS_STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: ALIEXPRESS_CALLBACK_PATH,
    maxAge: 600,
  });
  return res;
}
