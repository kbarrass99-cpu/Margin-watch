import type { OrderInput, Pence } from './contribution.ts';

// The fields MarginCanary reads from a Shopify Admin GraphQL order. The query
// that fetches them is SHOPIFY_ORDER_FIELDS below; keep the two in step.
//
// Revenue is taken from the order as placed, and refunds are subtracted as
// refunds: Shopify's "current" totals already drop refunded items, so mixing
// the two would count a refund twice.

type Money = { shopMoney: { amount: string } };

export type ShopifyOrder = {
  id: string;
  name: string;
  createdAt: string;
  test: boolean;
  cancelledAt: string | null;
  subtotalPriceSet: Money; // after all discounts, before shipping
  totalShippingPriceSet: Money;
  totalTaxSet: Money; // VAT as placed
  currentTotalTaxSet: Money; // VAT after refunds
  totalRefundedSet: Money;
  lineItems: {
    nodes: {
      title: string;
      quantity: number;
      discountedTotalSet: Money;
      product: { id: string } | null;
      variant: { inventoryItem: { unitCost: { amount: string } | null } | null } | null;
    }[];
  };
  transactions: {
    kind: string;
    status: string;
    fees: { amount: { amount: string } }[];
  }[];
};

export const SHOPIFY_ORDER_FIELDS = `
  id name createdAt test cancelledAt
  subtotalPriceSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  totalTaxSet { shopMoney { amount } }
  currentTotalTaxSet { shopMoney { amount } }
  totalRefundedSet { shopMoney { amount } }
  lineItems(first: 50) { nodes { title quantity discountedTotalSet { shopMoney { amount } }
    product { id } variant { inventoryItem { unitCost { amount } } } } }
  transactions(first: 20) { kind status fees { amount { amount } } }
`;

// Money strings like "44.99" to whole pence, without floating-point drift.
export function toPence(amount: string | null | undefined): Pence {
  if (!amount) return 0;
  const trimmed = amount.trim();
  const negative = trimmed.startsWith('-');
  const [whole, frac = ''] = trimmed.replace(/^[-+]/, '').split('.');
  const pence = parseInt(whole || '0', 10) * 100 + parseInt((frac + '00').slice(0, 2), 10);
  return negative ? -pence : pence;
}

// Shopify order → engine input. Supplier costs come from Shopify's "cost per
// item" here; once the supplier order is matched, the caller replaces them
// with what the supplier actually charged.
export function fromShopifyOrder(o: ShopifyOrder): OrderInput {
  const lines = o.lineItems.nodes
    .filter((l) => l.quantity > 0)
    .map((l) => {
      const unitCost = l.variant?.inventoryItem?.unitCost?.amount;
      return {
        productId: l.product?.id ?? 'unknown',
        title: l.title,
        quantity: l.quantity,
        revenuePence: toPence(l.discountedTotalSet.shopMoney.amount),
        supplier: unitCost
          ? {
              source: 'shopify_cost' as const,
              itemPence: toPence(unitCost) * l.quantity,
              shippingPence: 0,
              importChargesPence: 0,
              shippingKnown: false,
            }
          : undefined,
      };
    });
  const linesTotal = lines.reduce((a, l) => a + l.revenuePence, 0);
  // Order-level discounts are the gap between the lines and Shopify's subtotal.
  const orderDiscountPence = Math.max(0, linesTotal - toPence(o.subtotalPriceSet.shopMoney.amount));

  // Fees Shopify Payments actually took, from the successful charges.
  const paymentFees = o.transactions
    .filter((t) => t.status === 'SUCCESS' && (t.kind === 'SALE' || t.kind === 'CAPTURE'))
    .flatMap((t) => t.fees.map((f) => ({ amountPence: toPence(f.amount.amount), estimated: false })));

  const vatPlaced = toPence(o.totalTaxSet.shopMoney.amount);
  const vatNow = toPence(o.currentTotalTaxSet.shopMoney.amount);
  const refunded = toPence(o.totalRefundedSet.shopMoney.amount);
  return {
    id: o.id,
    name: o.name,
    placedAt: o.createdAt,
    test: o.test,
    cancelled: Boolean(o.cancelledAt),
    lines,
    shippingChargedPence: toPence(o.totalShippingPriceSet.shopMoney.amount),
    orderDiscountPence,
    vatCollectedPence: vatPlaced,
    vatRefundedPence: vatPlaced - vatNow,
    paymentFees,
    refunds: refunded > 0 ? [{ amountPence: refunded }] : [],
    chargebacks: [],
  };
}
