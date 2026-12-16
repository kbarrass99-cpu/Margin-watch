// True contribution per order and per product, in whole pence so the maths
// reconciles exactly against Shopify payouts and supplier invoices.
//
//   contribution = net revenue
//                − payment fees (as charged, from the payment transactions)
//                − supplier item cost − supplier shipping
//                − import VAT / duty / carrier fees (when not reclaimable)
//                − refunds and chargebacks already made
//                − an allowance for refunds still possible (return window open)
//                − attributed ad spend
//
// Every figure records where it came from. Anything that isn't an actual
// charge (an estimated fee, a supplier price from a page check rather than
// the supplier's order) is listed in `estimates`, so the screen can say
// "estimated" instead of presenting a guess as fact.

export type Pence = number;

export type CostSource =
  | 'supplier_order' // what the supplier actually charged for this order
  | 'price_check' // latest supplier page price, before the supplier order exists
  | 'shopify_cost'; // the "cost per item" field in Shopify (often set once by an import app)

export type LineInput = {
  productId: string;
  title: string;
  quantity: number;
  // What the customer paid for this line after line discounts, VAT included
  // when the store's prices include it.
  revenuePence: Pence;
  supplier?: {
    source: CostSource;
    itemPence: Pence; // for the whole line, not per unit
    shippingPence: Pence;
    // VAT, duty and carrier fees charged to the store for this line.
    importChargesPence: Pence;
    // False when the source doesn't include shipping (Shopify's cost per
    // item never does), so the figure is flagged as incomplete.
    shippingKnown?: boolean;
  };
};

export type OrderInput = {
  id: string;
  name: string;
  placedAt: string; // ISO 8601
  test: boolean;
  cancelled: boolean;
  lines: LineInput[];
  shippingChargedPence: Pence;
  // Discounts not already taken off the lines (e.g. an order-level code).
  orderDiscountPence: Pence;
  // VAT included in the order total as placed, and the part of it refunded.
  vatCollectedPence: Pence;
  vatRefundedPence?: Pence;
  paymentFees: { amountPence: Pence; estimated: boolean }[];
  refunds: { amountPence: Pence }[];
  chargebacks: { amountPence: Pence; feePence: Pence }[];
  // When the customer received it, if known: the return window runs from here.
  deliveredAt?: string;
};

export type StoreSettings = {
  vatRegistered: boolean;
  // Share of revenue set aside for refunds and chargebacks while an order can
  // still be returned, e.g. 0.03. Released once the window closes.
  refundAllowanceRate: number;
  // UK distance selling: 14 days to cancel after delivery, plus 14 to send back.
  returnWindowDays: number;
  // Used to date the return window when delivery isn't known.
  assumedDeliveryDays: number;
};

export type OrderProfit = {
  orderId: string;
  name: string;
  netRevenuePence: Pence;
  paymentFeesPence: Pence;
  supplierItemPence: Pence;
  supplierShippingPence: Pence;
  importChargesPence: Pence;
  refundsPence: Pence;
  chargebackPence: Pence;
  refundAllowancePence: Pence;
  adSpendPence: Pence;
  contributionBeforeAdsPence: Pence;
  contributionPence: Pence;
  // Contribution as a share of net revenue; null when there is no revenue.
  margin: number | null;
  // Cost lines that are estimates rather than actual charges.
  estimates: string[];
  // Costs that couldn't be worked out at all (so the figure is incomplete).
  missing: string[];
};

const DAY_MS = 24 * 3600 * 1000;

function sum(values: Pence[]): Pence {
  return values.reduce((a, b) => a + b, 0);
}

export function returnWindowOpen(order: OrderInput, settings: StoreSettings, now: Date): boolean {
  const delivered = order.deliveredAt
    ? new Date(order.deliveredAt).getTime()
    : new Date(order.placedAt).getTime() + settings.assumedDeliveryDays * DAY_MS;
  return now.getTime() < delivered + settings.returnWindowDays * DAY_MS;
}

export function orderProfit(
  order: OrderInput,
  settings: StoreSettings,
  opts: { now: Date; adSpendPence?: Pence }
): OrderProfit {
  const estimates: string[] = [];
  const missing: string[] = [];

  const grossRevenue =
    sum(order.lines.map((l) => l.revenuePence)) + order.shippingChargedPence - order.orderDiscountPence;
  // VAT collected belongs to HMRC when the store is VAT-registered.
  const netRevenuePence = grossRevenue - (settings.vatRegistered ? order.vatCollectedPence : 0);

  const paymentFeesPence = sum(order.paymentFees.map((f) => f.amountPence));
  if (order.paymentFees.some((f) => f.estimated)) estimates.push('payment fees');
  if (order.paymentFees.length === 0 && grossRevenue > 0) missing.push('payment fees');

  let supplierItemPence = 0;
  let supplierShippingPence = 0;
  let importChargesPence = 0;
  for (const line of order.lines) {
    if (!line.supplier) {
      missing.push(`supplier cost for ${line.title}`);
      continue;
    }
    supplierItemPence += line.supplier.itemPence;
    if (line.supplier.shippingKnown === false) missing.push(`supplier shipping for ${line.title}`);
    supplierShippingPence += line.supplier.shippingPence;
    // A VAT-registered store reclaims import VAT, so it isn't a cost; duty
    // and carrier fees still are, but they're rare under £135 and arrive as
    // separate charges, so only VAT-free stores treat the whole amount as cost.
    if (!settings.vatRegistered) importChargesPence += line.supplier.importChargesPence;
    if (line.supplier.source !== 'supplier_order') {
      estimates.push(
        `${line.title}: ${line.supplier.source === 'price_check' ? 'supplier price from the latest page check' : 'Shopify cost per item'}`
      );
    }
  }

  // For a VAT-registered store the VAT part of a refund comes off the VAT
  // owed to HMRC, so only the rest is a cost.
  const refundsPence =
    sum(order.refunds.map((r) => r.amountPence)) - (settings.vatRegistered ? order.vatRefundedPence ?? 0 : 0);
  const chargebackPence = sum(order.chargebacks.map((c) => c.amountPence + c.feePence));

  // Set aside for refunds only while the order can still come back, and only
  // on the part of the revenue not already refunded.
  const refundable = Math.max(0, grossRevenue - refundsPence);
  const refundAllowancePence =
    !order.cancelled && returnWindowOpen(order, settings, opts.now)
      ? Math.round(refundable * settings.refundAllowanceRate)
      : 0;
  if (refundAllowancePence > 0) estimates.push('refund allowance (return window still open)');

  const contributionBeforeAdsPence =
    netRevenuePence -
    paymentFeesPence -
    supplierItemPence -
    supplierShippingPence -
    importChargesPence -
    refundsPence -
    chargebackPence -
    refundAllowancePence;
  const adSpendPence = opts.adSpendPence ?? 0;
  const contributionPence = contributionBeforeAdsPence - adSpendPence;

  return {
    orderId: order.id,
    name: order.name,
    netRevenuePence,
    paymentFeesPence,
    supplierItemPence,
    supplierShippingPence,
    importChargesPence,
    refundsPence,
    chargebackPence,
    refundAllowancePence,
    adSpendPence,
    contributionBeforeAdsPence,
    contributionPence,
    margin: netRevenuePence > 0 ? contributionPence / netRevenuePence : null,
    estimates,
    missing,
  };
}

// Shopify Payments' fee for one charge: a percentage plus a fixed fee, the
// percentage rounded to the nearest penny. Only for estimating before the
// transaction exists: real orders use the fee Shopify recorded.
export function estimatePaymentFee(amountPence: Pence, rate: number, fixedPence: Pence): Pence {
  return Math.round(amountPence * rate) + fixedPence;
}

export type ProductPnl = {
  productId: string;
  orders: number;
  units: number;
  netRevenuePence: Pence;
  contributionBeforeAdsPence: Pence;
  adSpendPence: Pence;
  contributionPence: Pence;
  // Contribution before ads per order: the most an order can cost in ads
  // before it loses money.
  breakevenCpaPence: Pence | null;
  // Revenue ÷ ad spend needed to break even (revenue per £1 of ads).
  breakevenRoas: number | null;
};

// Product P&L for a period. Ad spend is a period cost of the product: spend on
// a day with no orders still counts, which a per-order split would hide.
export function productPnl(
  productId: string,
  profits: { order: OrderInput; profit: OrderProfit }[],
  adSpendPence: Pence
): ProductPnl {
  let orders = 0;
  let units = 0;
  let netRevenuePence = 0;
  let contributionBeforeAdsPence = 0;
  for (const { order, profit } of profits) {
    const lines = order.lines.filter((l) => l.productId === productId);
    if (lines.length === 0) continue;
    const orderRevenue = sum(order.lines.map((l) => l.revenuePence));
    const lineRevenue = sum(lines.map((l) => l.revenuePence));
    // Order-level figures (fees, shipping, refunds) are shared across the
    // order's products by their share of the order's line revenue.
    const share = orderRevenue > 0 ? lineRevenue / orderRevenue : 1 / order.lines.length;
    orders += 1;
    units += sum(lines.map((l) => l.quantity));
    netRevenuePence += Math.round(profit.netRevenuePence * share);
    contributionBeforeAdsPence += Math.round(profit.contributionBeforeAdsPence * share);
  }
  const perOrder = orders > 0 ? Math.round(contributionBeforeAdsPence / orders) : null;
  const revenuePerOrder = orders > 0 ? netRevenuePence / orders : null;
  return {
    productId,
    orders,
    units,
    netRevenuePence,
    contributionBeforeAdsPence,
    adSpendPence,
    contributionPence: contributionBeforeAdsPence - adSpendPence,
    breakevenCpaPence: perOrder,
    breakevenRoas:
      perOrder != null && perOrder > 0 && revenuePerOrder != null ? revenuePerOrder / perOrder : null,
  };
}

// The rung-1 judge: MarginCanary's figure against a manual reconciliation.
export function reconciles(computedPence: Pence, manualPence: Pence, tolerancePence: Pence = 50): boolean {
  return Math.abs(computedPence - manualPence) <= tolerancePence;
}

// Real orders only: test orders never reach a payout.
export function countsForProfit(order: OrderInput): boolean {
  return !order.test;
}
