import type { Pence } from './contribution.ts';
import { toPence } from './shopifyOrder.ts';

// What AliExpress charged the store for one order, from the dropshipping
// order API. Two published response shapes are accepted (the method was
// renamed); amounts come as strings, sometimes with stray whitespace.

export type AliExpressOrderCost =
  | {
      ok: true;
      orderId: string;
      status: string | null;
      currency: string;
      // The order total as charged: items plus shipping (and VAT where
      // AliExpress collects it, to be confirmed against a card statement).
      totalPence: Pence;
      itemsPence: Pence;
      // What's left of the total after the items: shipping and any fees.
      otherChargesPence: Pence;
      products: { productId: string; count: number; unitPence: Pence }[];
      tracking: { number: string; service: string | null }[];
    }
  | { ok: false; message: string };

function list<T>(value: any, inner: string): T[] {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value[inner])) return value[inner];
  return [];
}

export function parseAliExpressOrder(body: any, orderId: string): AliExpressOrderCost {
  if (body?.error_response) {
    const e = body.error_response;
    return { ok: false, message: `AliExpress API error: ${String(e.sub_msg || e.msg || e.code || 'unknown').slice(0, 200)}` };
  }
  const wrapper = body?.aliexpress_trade_ds_order_get_response ?? body?.aliexpress_ds_trade_order_get_response;
  const result = wrapper?.result;
  if (!result) {
    const msg = wrapper?.rsp_msg ? `: ${String(wrapper.rsp_msg).slice(0, 150)}` : '';
    return { ok: false, message: `AliExpress did not return order ${orderId}${msg}` };
  }

  const currency = String(result.order_amount?.currency_code ?? '').trim().toUpperCase();
  const totalPence = toPence(String(result.order_amount?.amount ?? ''));
  if (!/^[A-Z]{3}$/.test(currency) || totalPence <= 0) {
    return { ok: false, message: `AliExpress order ${orderId} came back without a total` };
  }

  const products = list<any>(result.child_order_list, 'ae_child_order_info').map((c) => ({
    productId: String(c.product_id ?? '').trim(),
    count: Number(c.product_count ?? 0),
    unitPence: toPence(String(c.product_price?.amount ?? '')),
  }));
  const itemsPence = products.reduce((a, p) => a + p.unitPence * p.count, 0);

  return {
    ok: true,
    orderId,
    status: result.order_status ? String(result.order_status).trim() : null,
    currency,
    totalPence,
    itemsPence,
    otherChargesPence: Math.max(0, totalPence - itemsPence),
    products,
    tracking: list<any>(result.logistics_info_list, 'ae_order_logistics_info')
      .filter((l) => l?.logistics_no)
      .map((l) => ({
        number: String(l.logistics_no).trim(),
        service: l.logistics_service ? String(l.logistics_service).trim() : null,
      })),
  };
}

// Spread one supplier order's cost over the Shopify lines it fulfilled, by
// their share of revenue, keeping the pennies exact (the last line takes any
// rounding remainder).
export function splitByRevenue(totalPence: Pence, revenues: Pence[]): Pence[] {
  const sum = revenues.reduce((a, b) => a + b, 0);
  if (revenues.length === 0) return [];
  const shares = revenues.map((r) => (sum > 0 ? Math.round((totalPence * r) / sum) : Math.round(totalPence / revenues.length)));
  shares[shares.length - 1] += totalPence - shares.reduce((a, b) => a + b, 0);
  return shares;
}
