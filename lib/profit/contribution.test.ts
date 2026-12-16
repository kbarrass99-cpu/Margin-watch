import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countsForProfit,
  estimatePaymentFee,
  orderProfit,
  productPnl,
  reconciles,
  type OrderInput,
  type StoreSettings,
} from './contribution.ts';
import { fromShopifyOrder, toPence, type ShopifyOrder } from './shopifyOrder.ts';

const UK_NOT_VAT_REGISTERED: StoreSettings = {
  vatRegistered: false,
  refundAllowanceRate: 0.03,
  returnWindowDays: 28,
  assumedDeliveryDays: 10,
};

// RollRight's real order #1001, exactly as Shopify's Admin API returned it.
const order1001 = JSON.parse(
  readFileSync(new URL('./fixtures/rollright-order-1001.json', import.meta.url), 'utf8')
) as ShopifyOrder;

test('money strings convert to whole pence without drift', () => {
  assert.equal(toPence('44.99'), 4499);
  assert.equal(toPence('0.0'), 0);
  assert.equal(toPence('1.5'), 150);
  assert.equal(toPence('18.16'), 1816);
  assert.equal(toPence('-3.20'), -320);
  assert.equal(toPence('0.29'), 29); // 0.29 * 100 is 28.999… in floating point
});

test('the Basic-plan fee formula reproduces the fee Shopify charged on #1001', () => {
  // Shopify recorded £1.15 on £44.99 (2% + 25p, UK card).
  assert.equal(estimatePaymentFee(4499, 0.02, 25), 115);
});

test('RollRight #1001 maps from Shopify with the real fee and cost', () => {
  const o = fromShopifyOrder(order1001);
  assert.equal(o.test, true);
  assert.equal(countsForProfit(o), false, 'test orders never reach a payout');
  assert.equal(o.lines[0].revenuePence, 4499);
  assert.deepEqual(o.paymentFees, [{ amountPence: 115, estimated: false }]);
  assert.equal(o.lines[0].supplier?.itemPence, 1816);
  assert.equal(o.orderDiscountPence, 0);

  const p = orderProfit(o, UK_NOT_VAT_REGISTERED, { now: new Date('2026-12-16T12:00:00Z') });
  // 4499 − 115 fee − 1816 cost − 135 refund allowance (3%, window still open)
  assert.equal(p.refundAllowancePence, 135);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 115 - 1816 - 135);
  // The cost is Shopify's cost per item and shipping isn't known: it must say so.
  assert.ok(p.estimates.some((e) => e.includes('Shopify cost per item')));
  assert.ok(p.missing.includes('supplier shipping for The RollRight Recovery Kit'));
});

test('the refund allowance is released once the return window has closed', () => {
  const o = fromShopifyOrder(order1001);
  const p = orderProfit(o, UK_NOT_VAT_REGISTERED, { now: new Date('2027-02-01T00:00:00Z') });
  assert.equal(p.refundAllowancePence, 0);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 115 - 1816);
});

function baseOrder(over: Partial<OrderInput> = {}): OrderInput {
  return {
    id: 'o1',
    name: '#2001',
    placedAt: '2026-12-01T10:00:00Z',
    test: false,
    cancelled: false,
    lines: [
      {
        productId: 'p1',
        title: 'Kit',
        quantity: 1,
        revenuePence: 4499,
        supplier: { source: 'supplier_order', itemPence: 1650, shippingPence: 320, importChargesPence: 330 },
      },
    ],
    shippingChargedPence: 0,
    orderDiscountPence: 0,
    vatCollectedPence: 0,
    paymentFees: [{ amountPence: 115, estimated: false }],
    refunds: [],
    chargebacks: [],
    ...over,
  };
}
const AFTER_WINDOW = { now: new Date('2027-03-01T00:00:00Z') };

test('a store that is not VAT-registered carries the import VAT the supplier charged', () => {
  const p = orderProfit(baseOrder(), UK_NOT_VAT_REGISTERED, AFTER_WINDOW);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 115 - 1650 - 320 - 330);
  assert.deepEqual(p.estimates, []);
  assert.deepEqual(p.missing, []);
});

test('a VAT-registered store excludes output VAT and reclaims import VAT', () => {
  const vat = { ...UK_NOT_VAT_REGISTERED, vatRegistered: true };
  // £44.99 including £7.50 VAT.
  const p = orderProfit(baseOrder({ vatCollectedPence: 750 }), vat, AFTER_WINDOW);
  assert.equal(p.netRevenuePence, 4499 - 750);
  assert.equal(p.importChargesPence, 0);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 750 - 115 - 1650 - 320);
});

test('a refund is a cost once, and its VAT part is not a cost for a VAT-registered store', () => {
  const vat = { ...UK_NOT_VAT_REGISTERED, vatRegistered: true };
  const o = baseOrder({ vatCollectedPence: 750, vatRefundedPence: 750, refunds: [{ amountPence: 4499 }] });
  const p = orderProfit(o, vat, AFTER_WINDOW);
  // Revenue net of VAT, minus the refund net of its VAT, minus costs that
  // aren't recovered on a dropshipped return (fee, supplier, shipping).
  assert.equal(p.refundsPence, 4499 - 750);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 750 - 115 - 1650 - 320 - (4499 - 750));
});

test('a cancelled order gets no refund allowance', () => {
  const p = orderProfit(baseOrder({ cancelled: true }), UK_NOT_VAT_REGISTERED, {
    now: new Date('2026-12-02T00:00:00Z'),
  });
  assert.equal(p.refundAllowancePence, 0);
});

test('an order-level discount code comes off revenue', () => {
  const p = orderProfit(baseOrder({ orderDiscountPence: 450 }), UK_NOT_VAT_REGISTERED, AFTER_WINDOW);
  assert.equal(p.netRevenuePence, 4499 - 450);
});

test('a line with no supplier cost is reported as missing, not as free', () => {
  const o = baseOrder();
  delete o.lines[0].supplier;
  const p = orderProfit(o, UK_NOT_VAT_REGISTERED, AFTER_WINDOW);
  assert.deepEqual(p.missing, ['supplier cost for Kit']);
});

test('product P&L keeps ad spend from days with no orders', () => {
  const o = baseOrder();
  const p = orderProfit(o, UK_NOT_VAT_REGISTERED, AFTER_WINDOW);
  // £50 of ads over a week that produced one order.
  const pnl = productPnl('p1', [{ order: o, profit: p }], 5000);
  assert.equal(pnl.orders, 1);
  assert.equal(pnl.contributionBeforeAdsPence, 2084);
  assert.equal(pnl.contributionPence, 2084 - 5000);
  // The most one order can cost in ads before it loses money.
  assert.equal(pnl.breakevenCpaPence, 2084);
  // £44.99 revenue per order ÷ £20.84 = 2.16 ROAS to break even.
  assert.equal(Number(pnl.breakevenRoas!.toFixed(2)), 2.16);
});

test('the rung-1 judge allows 50p either way', () => {
  assert.equal(reconciles(2084, 2134), true);
  assert.equal(reconciles(2084, 2135), false);
});
