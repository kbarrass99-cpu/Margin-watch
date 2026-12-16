import { createHmac } from 'crypto';
import { signParams } from './aliexpress';

// AliExpress dropshipping API (a separate "Drop Shipping" app on the
// AliExpress Open Platform, not the Affiliate app used for product prices).
// A store owner authorises it with their AliExpress buyer account; it can then
// read what AliExpress actually charged for their orders. Needs
// ALIEXPRESS_DS_APP_KEY and ALIEXPRESS_DS_APP_SECRET.

const GATEWAY = 'https://api-sg.aliexpress.com';
export const AUTHORIZE_URL = `${GATEWAY}/oauth/authorize`;

// "Connect AliExpress": where AliExpress sends the owner back (this exact URL
// is registered in the app's settings) and the cookie holding the one-time state.
export const ALIEXPRESS_CALLBACK_PATH = '/api/connect/aliexpress/callback';
export const ALIEXPRESS_STATE_COOKIE = 'mc_ae_state';

export function dsConfigured(): boolean {
  return Boolean(process.env.ALIEXPRESS_DS_APP_KEY && process.env.ALIEXPRESS_DS_APP_SECRET);
}

export function authorizeUrl(redirectUri: string, state: string): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('force_auth', 'true');
  url.searchParams.set('client_id', process.env.ALIEXPRESS_DS_APP_KEY!);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

// System interfaces (token create/refresh) sign the API path followed by the
// sorted parameters; business interfaces sign the parameters only.
export function signSystem(apiPath: string, params: Record<string, string>, secret: string): string {
  const base =
    apiPath +
    Object.keys(params)
      .sort()
      .filter((k) => params[k] !== '')
      .map((k) => `${k}${params[k]}`)
      .join('');
  return createHmac('sha256', secret).update(base, 'utf8').digest('hex').toUpperCase();
}

export type DsTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  refreshExpiresAt: Date;
  account: string | null;
};

function tokensFrom(body: any, now: number): DsTokens {
  if (!body?.access_token || (body?.code != null && String(body.code) !== '0')) {
    throw new Error(`AliExpress sign-in failed: ${String(body?.message || body?.code || 'no token returned').slice(0, 150)}`);
  }
  return {
    accessToken: String(body.access_token),
    refreshToken: String(body.refresh_token ?? ''),
    expiresAt: new Date(now + Number(body.expires_in ?? 0) * 1000),
    refreshExpiresAt: new Date(now + Number(body.refresh_expires_in ?? 0) * 1000),
    account: body.account ? String(body.account) : null,
  };
}

async function callSystem(apiPath: string, extra: Record<string, string>): Promise<any> {
  const params: Record<string, string> = {
    app_key: process.env.ALIEXPRESS_DS_APP_KEY!,
    timestamp: Date.now().toString(),
    sign_method: 'sha256',
    ...extra,
  };
  params.sign = signSystem(apiPath, params, process.env.ALIEXPRESS_DS_APP_SECRET!);
  const res = await fetch(`${GATEWAY}/rest${apiPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  return res.json();
}

export async function exchangeCode(code: string): Promise<DsTokens> {
  return tokensFrom(await callSystem('/auth/token/create', { code }), Date.now());
}

export async function refreshTokens(refreshToken: string): Promise<DsTokens> {
  return tokensFrom(await callSystem('/auth/token/refresh', { refresh_token: refreshToken }), Date.now());
}

// Refresh a little before expiry so a check never runs on a dead token.
export function needsRefresh(expiresAt: Date, now: Date = new Date()): boolean {
  return expiresAt.getTime() - now.getTime() < 24 * 3600 * 1000;
}

// One AliExpress order, as the buyer was charged. The method and its
// parameter have had two published forms; both are sent, as other
// integrations do, until the first live order confirms which one answers.
export async function fetchDsOrder(accessToken: string, aliexpressOrderId: string): Promise<any> {
  const params: Record<string, string> = {
    method: 'aliexpress.trade.ds.order.get',
    app_key: process.env.ALIEXPRESS_DS_APP_KEY!,
    session: accessToken,
    timestamp: Date.now().toString(),
    sign_method: 'sha256',
    format: 'json',
    v: '2.0',
    order_id: aliexpressOrderId,
    single_order_query: JSON.stringify({ order_id: aliexpressOrderId }),
  };
  params.sign = signParams(params, process.env.ALIEXPRESS_DS_APP_SECRET!);
  const res = await fetch(`${GATEWAY}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  return res.json();
}
