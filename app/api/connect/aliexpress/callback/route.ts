import { timingSafeEqual } from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';
import * as Sentry from '@sentry/nextjs';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { ALIEXPRESS_CALLBACK_PATH, ALIEXPRESS_STATE_COOKIE, exchangeCode } from '@/lib/aliexpressDs';
import { saveAliExpressConnection } from '@/lib/supplierConnections';
import { SITE } from '@/lib/site';

function sameState(a: string | undefined, b: string | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// AliExpress sends the owner back here with a one-time code (valid about 3
// minutes), which is exchanged for tokens and stored encrypted.
export async function GET(request: NextRequest) {
  const done = (outcome: string) => {
    const res = NextResponse.redirect(`${SITE.url}/dashboard?aliexpress=${outcome}`);
    res.cookies.set(ALIEXPRESS_STATE_COOKIE, '', { path: ALIEXPRESS_CALLBACK_PATH, maxAge: 0 });
    return res;
  };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(`${SITE.url}/login?next=/dashboard`);

  const params = request.nextUrl.searchParams;
  if (!sameState(request.cookies.get(ALIEXPRESS_STATE_COOKIE)?.value, params.get('state'))) return done('expired');
  const code = params.get('code');
  if (!code) return done('declined');

  try {
    await saveAliExpressConnection(createAdminClient(), user.id, await exchangeCode(code));
    return done('connected');
  } catch (err) {
    Sentry.captureException(err);
    return done('failed');
  }
}
