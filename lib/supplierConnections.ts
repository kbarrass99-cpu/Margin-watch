import type { SupabaseClient } from '@supabase/supabase-js';
import { needsRefresh, refreshTokens, type DsTokens } from './aliexpressDs';
import { decryptToken, encryptToken } from './tokenCrypto';

// Server-side storage of a store owner's AliExpress (dropshipping API)
// connection. Pass the admin client: the table is closed to users.

export async function saveAliExpressConnection(admin: SupabaseClient, userId: string, t: DsTokens) {
  const { error } = await admin.from('supplier_connections').upsert(
    {
      user_id: userId,
      provider: 'aliexpress_ds',
      account: t.account,
      access_token: encryptToken(t.accessToken),
      refresh_token: t.refreshToken ? encryptToken(t.refreshToken) : null,
      expires_at: t.expiresAt.toISOString(),
      refresh_expires_at: t.refreshExpiresAt.toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,provider' }
  );
  if (error) throw new Error(`Saving the AliExpress connection failed: ${error.message}`);
}

// A usable access token, refreshed first when it is close to expiring.
// Null when the owner hasn't connected, or must sign in to AliExpress again.
export async function aliexpressAccessToken(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await admin
    .from('supplier_connections')
    .select('access_token, refresh_token, expires_at, refresh_expires_at')
    .eq('user_id', userId)
    .eq('provider', 'aliexpress_ds')
    .maybeSingle();
  if (!data) return null;

  const expiresAt = new Date(data.expires_at);
  if (!needsRefresh(expiresAt)) return decryptToken(data.access_token);

  const refreshUsable =
    data.refresh_token && (!data.refresh_expires_at || new Date(data.refresh_expires_at).getTime() > Date.now());
  if (!refreshUsable) return expiresAt.getTime() > Date.now() ? decryptToken(data.access_token) : null;

  try {
    const fresh = await refreshTokens(decryptToken(data.refresh_token!));
    await saveAliExpressConnection(admin, userId, fresh);
    return fresh.accessToken;
  } catch {
    // Keep using the current token while it still works.
    return expiresAt.getTime() > Date.now() ? decryptToken(data.access_token) : null;
  }
}
