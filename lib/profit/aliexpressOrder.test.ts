import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAliExpressOrder, splitByRevenue } from './aliexpressOrder.ts';
import { orderProfit, type OrderInput } from './contribution.ts';

// The response example from AliExpress's own documentation for the DS order
// API, including its stray tab characters.
const DOC_EXAMPLE = {
  aliexpress_ds_trade_order_get_response: {
    result: {
      gmt_create: '2018-08-28 05:39:01\t',
      logistics_info_list: { ae_order_logistics_info: [{ logistics_no: 'CP0_318495001\t', logistics_service: 'EMS' }] },
      logistics_status: 'SELLER_SEND_GOODS\t',
      order_status: 'FUND_PROCESSING',
      order_amount: { amount: '199.00\t', currency_code: 'USD' },
      child_order_list: {
        ae_child_order_info: [
          { product_id: 2100000012, product_name: "John's Shoes\t", product_price: { amount: '299.00\t', currency_code: 'USD' }, product_count: 3 },
        ],
      },
      store_info: { store_id: 1046007, store_name: "John's Shoes Shop" },
    },
    rsp_msg: 'Sytem Error',
    rsp_code: '404',
  },
};

test('parses the documented response, tabs and all', () => {
  const r = parseAliExpressOrder(DOC_EXAMPLE, '10000001');
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.currency, 'USD');
  assert.equal(r.totalPence, 19900);
  assert.deepEqual(r.products, [{ productId: '2100000012', count: 3, unitPence: 29900 }]);
  assert.deepEqual(r.tracking, [{ number: 'CP0_318495001', service: 'EMS' }]);
  // The documented example's items (3 × 299) exceed its total (199): the
  // remainder is never negative, so shipping can't turn into income.
  assert.equal(r.otherChargesPence, 0);
});

test('parses the renamed method and plain arrays', () => {
  const r = parseAliExpressOrder(
    {
      aliexpress_trade_ds_order_get_response: {
        result: {
          order_status: 'WAIT_SELLER_SEND_GOODS',
          order_amount: { amount: '21.43', currency_code: 'GBP' },
          child_order_list: [{ product_id: '1005008', product_price: { amount: '16.99', currency_code: 'GBP' }, product_count: 1 }],
          logistics_info_list: [],
        },
      },
    },
    '3045'
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.itemsPence, 1699);
  assert.equal(r.otherChargesPence, 2143 - 1699);
  assert.deepEqual(r.tracking, []);
});

test('API errors and empty answers are reported, never read as £0', () => {
  const err = parseAliExpressOrder({ error_response: { code: 27, msg: 'Invalid session', sub_msg: 'Session expired' } }, '1');
  assert.deepEqual(err, { ok: false, message: 'AliExpress API error: Session expired' });
  const empty = parseAliExpressOrder({ aliexpress_trade_ds_order_get_response: { rsp_msg: 'order not found' } }, '9');
  assert.equal(empty.ok, false);
  const noTotal = parseAliExpressOrder({ aliexpress_trade_ds_order_get_response: { result: { order_amount: { amount: '0.00', currency_code: 'GBP' } } } }, '9');
  assert.equal(noTotal.ok, false);
});

test('a supplier order split over lines keeps every penny', () => {
  assert.deepEqual(splitByRevenue(2143, [4499]), [2143]);
  const split = splitByRevenue(1000, [1, 1, 1]);
  assert.equal(split.reduce((a, b) => a + b, 0), 1000);
  assert.deepEqual(split, [333, 333, 334]);
});

test('an AliExpress-costed order has no estimates left', () => {
  const ae = parseAliExpressOrder(
    { aliexpress_trade_ds_order_get_response: { result: { order_amount: { amount: '21.43', currency_code: 'GBP' }, child_order_list: [{ product_id: '1', product_price: { amount: '16.99' }, product_count: 1 }] } } },
    '3045'
  );
  assert.ok(ae.ok);
  if (!ae.ok) return;
  const order: OrderInput = {
    id: 'o',
    name: '#1002',
    placedAt: '2026-12-01T10:00:00Z',
    test: false,
    cancelled: false,
    lines: [
      {
        productId: 'kit',
        title: 'Kit',
        quantity: 1,
        revenuePence: 4499,
        supplier: { source: 'supplier_order', itemPence: ae.itemsPence, shippingPence: ae.otherChargesPence, importChargesPence: 0 },
      },
    ],
    shippingChargedPence: 0,
    orderDiscountPence: 0,
    vatCollectedPence: 0,
    paymentFees: [{ amountPence: 115, estimated: false }],
    refunds: [],
    chargebacks: [],
  };
  const p = orderProfit(order, { vatRegistered: false, refundAllowanceRate: 0.03, returnWindowDays: 28, assumedDeliveryDays: 10 }, { now: new Date('2027-03-01') });
  assert.deepEqual(p.estimates, []);
  assert.deepEqual(p.missing, []);
  assert.equal(p.contributionBeforeAdsPence, 4499 - 115 - 2143);
});
