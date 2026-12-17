const { fetch } = require('../utils/providerHttp');
const { cents, hash, httpError } = require('../utils/security');
const { paymentError, readPaymentResponse } = require('../utils/paymentProviderError');

const provider = 'mercado_pago_orders_sandbox';
const isOrderId = value => /^ORDTST[A-Z0-9]{12,60}$/.test(String(value ?? ''));
const money = value => (value / 100).toFixed(2);

function settingsPrefix(scope) {
  return scope === 'saas' ? 'MP_SAAS_ORDERS_SANDBOX_' : 'MP_ORDERS_SANDBOX_';
}

function enabledFor(tenantId, scope) {
  if (!['development', 'test'].includes(process.env.NODE_ENV)) return false;
  const tenant = process.env[settingsPrefix(scope) + 'TENANT'];
  return /^[1-9]\d*$/.test(tenant || '') && (tenantId === undefined || String(tenantId) === tenant);
}

function settings(tenantId, scope) {
  if (!enabledFor(tenantId, scope)) return null;
  const prefix = settingsPrefix(scope);
  const token = process.env[prefix + 'TOKEN'];
  const seller = process.env[prefix + 'SELLER'];
  const secret = process.env[prefix + 'WEBHOOK_SECRET'];
  if (!/^APP_USR-[\w-]+$/.test(token || '') || !/^\d+$/.test(seller || '')) return null;
  return { token, seller, secret, fingerprint: hash(token) };
}

async function request(config, route, { method = 'GET', key, payload } = {}) {
  return fetch('https://api.mercadopago.com' + route, {
    method, redirect: 'error', headers: { Authorization: `Bearer ${config.token}`,
      ...(key ? { 'X-Idempotency-Key': key } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}),
    }, ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

async function identify(config) {
  const response = await request(config, '/users/me');
  const account = await readPaymentResponse(response);
  if (String(account.id) !== config.seller || account.site_id !== 'MLB' || !account.tags?.includes('test_user')) {
    throw paymentError('PIX_PROVIDER_REJECTED', { definitive: true });
  }
}

function payload(reference, amount) {
  return { type: 'online', processing_mode: 'automatic', external_reference: reference, total_amount: money(amount),
    payer: { email: 'test_payer@example.com', first_name: 'APRO' },
    transactions: { payments: [{ amount: money(amount), payment_method: { id: 'pix', type: 'bank_transfer' } }] },
  };
}

function normalize(order, { amount, reference, seller, id }) {
  const payments = order?.transactions?.payments;
  const payment = payments?.[0];
  if (!isOrderId(order?.id) || (id && order.id !== id) || order.live_mode === true || order.type !== 'online' ||
      (order.currency_id && order.currency_id !== 'BRL') || (order.user_id != null && String(order.user_id) !== seller) ||
      order.external_reference !== reference ||
      payments?.length !== 1 || payment?.payment_method?.id !== 'pix' || payment.payment_method.type !== 'bank_transfer') {
    throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  }
  if (cents(order.total_amount) !== amount || cents(payment.amount) !== amount) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  const approved = order.status === 'processed' && ['accredited', 'partially_refunded'].includes(order.status_detail) &&
    payment.status === 'processed';
  if (approved && [order.total_paid_amount, payment.paid_amount].some(value => value != null && cents(value) !== amount)) {
    throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  }
  const refunds = order.transactions.refunds || [];
  const refundedCents = refunds.filter(refund => refund.status === 'processed').reduce((total, refund) => {
    if (refund.transaction_id && refund.transaction_id !== payment.id) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
    return total + cents(refund.amount);
  }, 0);
  if (refundedCents > amount || (order.status === 'refunded' && refundedCents !== amount)) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  const expired = ['expired', 'payment_expired'].includes(order.status_detail) || ['expired', 'payment_expired'].includes(payment.status_detail);
  const status = order.status === 'refunded' ? 'refunded' : approved ? 'approved'
    : ['canceled', 'expired'].includes(order.status) || expired ? 'cancelled'
    : order.status === 'failed' ? 'rejected' : 'pending';
  return { id: order.id, paymentId: payment.id, external_reference: reference, currency_id: 'BRL', collector_id: seller,
    status, status_detail: expired ? 'expired' : order.status_detail,
    transaction_amount: amount / 100, transaction_amount_refunded: refundedCents / 100,
    date_of_expiration: payment.date_of_expiration,
    point_of_interaction: { transaction_data: payment.payment_method },
  };
}

async function create(config, reference, data, amount) {
  const response = await request(config, '/v1/orders', { method: 'POST', key: reference, payload: data });
  return normalize(await readPaymentResponse(response), { amount, reference, seller: config.seller });
}

async function get(config, id, amount, reference) {
  if (!isOrderId(id)) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  const response = await request(config, '/v1/orders/' + id);
  if (!response.ok) throw httpError(response.status === 429 || response.status >= 500 ? 503 : 502, 'Falha na consulta à Orders API.');
  return normalize(await readPaymentResponse(response), { amount, reference, seller: config.seller, id });
}

async function search(config, intent) {
  const end = Date.now();
  const begin = Math.max(intent.created - 60000, end - 29 * 86400000);
  const query = new URLSearchParams({ external_reference: intent.id, type: 'online',
    begin_date: new Date(begin).toISOString(), end_date: new Date(end).toISOString(), page: '1', page_size: '10' });
  const response = await request(config, '/v1/orders?' + query);
  const body = await readPaymentResponse(response);
  const orders = body.data;
  if (!Array.isArray(orders)) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  return orders.filter(order => order.external_reference === intent.id);
}

async function refund(config, id, reference, selected) {
  const before = await get(config, id, selected.total, reference);
  if (before.status === 'refunded') return before;
  if (before.status !== 'approved') throw paymentError('PIX_RECONCILIATION_PENDING');
  const payload = selected.amount === selected.total ? undefined
    : { transactions: [{ id: before.paymentId, amount: money(selected.amount) }] };
  const response = await request(config, `/v1/orders/${id}/refund`, { method: 'POST', key: selected.id, payload });
  if (!response.ok) await readPaymentResponse(response);
  const after = await get(config, id, selected.total, reference);
  if (after.status !== 'refunded') throw paymentError('PIX_RECONCILIATION_PENDING');
  return after;
}

module.exports = { provider, isOrderId, enabledFor, settings, identify, payload, create, get, search, refund };
