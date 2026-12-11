const request = require('supertest');
const { createHmac, randomUUID } = require('node:crypto');
const fixture = require('./helpers/securityFixture.cjs');
const app = require('../src/app');
const { db, auth } = fixture;

const token = 'APP_USR-fixture-test-only';
const hookSecret = 'fixture-orders-hook-secret';
const orderId = 'ORDTST01M9JRXCC2NYENZSJP3QESKDFE';
const api = '/api/pagamentos/gateway';
let provider, reference, expiry;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await fixture.seed();
  await db.runAsync('UPDATE Reservas SET grupo_id=NULL WHERE id=1');
  vi.stubEnv('MP_ORDERS_SANDBOX_TENANT', '1');
  vi.stubEnv('MP_ORDERS_SANDBOX_SELLER', '123');
  vi.stubEnv('MP_ORDERS_SANDBOX_TOKEN', token);
  vi.stubEnv('MP_ORDERS_SANDBOX_WEBHOOK_SECRET', hookSecret);
  provider = vi.fn().mockRejectedValue(new Error('Unexpected provider request'));
  vi.stubGlobal('fetch', provider);
  expiry = new Date(Date.now() + 120000).toISOString();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
afterAll(fixture.close);

function order(status = 'action_required', detail = 'waiting_transfer') {
  return { id: orderId, user_id: '123', type: 'online', external_reference: reference, total_amount: '100.00', status, status_detail: detail,
    transactions: { payments: [{ id: 'PAYTST123', amount: '100.00', status, status_detail: detail,
      date_of_expiration: expiry, payment_method: { id: 'pix', type: 'bank_transfer', qr_code: 'fixture-order-qr' } }],
    ...(status === 'refunded' ? { refunds: [{ transaction_id: 'PAYTST123', amount: '100.00', status: 'processed' }] } : {}) },
  };
}

const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const respond = body => provider.mockResolvedValueOnce(response(body));
const balance = () => db.getAsync('SELECT COUNT(*) AS entries, COALESCE(SUM(valor),0) AS total FROM Pagamentos');

async function create(session) {
  respond({ id: 123, site_id: 'MLB', tags: ['test_user'] });
  provider.mockImplementationOnce(async (url, options) => {
    expect(url).toBe('https://api.mercadopago.com/v1/orders');
    const body = JSON.parse(options.body);
    reference = body.external_reference;
    expect(options.headers['X-Idempotency-Key']).toBe(reference);
    return response(order(), 201);
  });
  return auth(request(app).post(api + '/cobranca'), session).send({ reserva_id: 1, metodo: 'Pix' });
}

function webhook(secret = hookSecret) {
  const requestId = randomUUID();
  const ts = Date.now();
  const digest = createHmac('sha256', secret).update(`id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return request(app).post(api + '/webhook/orders').query({ 'data.id': orderId, type: 'order' })
    .set('x-request-id', requestId).set('x-signature', `ts=${ts},v1=${digest}`)
    .send({ type: 'order', live_mode: false, action: 'order.processed', data: { id: orderId } });
}

it('credits an approved Orders Pix once and reverses it once after the manager refund', async () => {
  const admin = await fixture.login(app);
  expect((await create(admin)).body).toMatchObject({ gateway_ref: orderId, copia_cola: 'fixture-order-qr' });
  expect((await webhook('wrong-secret')).status).toBe(403);
  expect(provider).toHaveBeenCalledTimes(2);
  for (let delivery = 0; delivery < 2; delivery++) {
    respond(order('processed', 'accredited'));
    expect((await webhook()).status).toBe(200);
    expect(await balance()).toEqual({ entries: 1, total: 10000 });
  }
  const quote = (await auth(request(app).get('/api/pagamentos/reserva/1/estorno'), admin)).body;
  respond(order('processed', 'accredited'));
  provider.mockImplementationOnce(async (url, options) => {
    expect(url).toBe(`https://api.mercadopago.com/v1/orders/${orderId}/refund`);
    expect(options.headers['X-Idempotency-Key']).toBeTruthy();
    return response(order('refunded', 'refunded'), 201);
  });
  respond(order('refunded', 'refunded'));
  const refund = await auth(request(app).post('/api/pagamentos/estorno'), admin)
    .send({ reserva_id: 1, valor: 100, confirmacao: quote.confirmacao, motivo: 'Estorno de homologação' });
  expect(refund.status).toBe(200);
  respond(order('refunded', 'refunded'));
  expect((await webhook()).status).toBe(200);
  expect(await balance()).toEqual({ entries: 2, total: 0 });
});

it('hides an expired QR then marks the charge expired when Orders confirms cancellation', async () => {
  const admin = await fixture.login(app);
  expect((await create(admin)).status).toBe(200);
  await db.runAsync('UPDATE PaymentIntents SET expires_at=? WHERE gateway_ref=?', [new Date(Date.now() - 60000).toISOString(), orderId]);
  const read = () => auth(request(app).get(api + '/pix/1'), admin);
  expect((await read()).body).toMatchObject({ pix: null, payment_state: 'pending', payment_pending_review: true });
  respond(order('canceled', 'expired'));
  expect((await webhook()).status).toBe(200);
  expect((await read()).body).toMatchObject({ pix: null, payment_state: 'failed' });
  expect(await db.getAsync('SELECT status FROM TransacoesGateway WHERE gateway_ref=?', [orderId])).toEqual({ status: 'Expirado' });
  expect(await balance()).toEqual({ entries: 0, total: 0 });
});

it('refuses to credit an order returned for a different seller', async () => {
  const admin = await fixture.login(app);
  expect((await create(admin)).status).toBe(200);
  respond({ ...order('processed', 'accredited'), user_id: '124' });
  expect((await webhook()).status).toBe(503);
  expect(await balance()).toEqual({ entries: 0, total: 0 });
});

it('recovers an Orders charge by external reference after a lost create response without repeating the charge', async () => {
  const admin = await fixture.login(app);
  respond({ id: 123, site_id: 'MLB', tags: ['test_user'] });
  provider.mockImplementationOnce(async (_url, options) => {
    reference = JSON.parse(options.body).external_reference;
    throw new Error('Lost Orders response');
  });
  expect((await auth(request(app).post(api + '/cobranca'), admin).send({ reserva_id: 1, metodo: 'Pix' })).status).toBe(503);
  const intent = await db.getAsync('SELECT id,state,gateway_ref FROM PaymentIntents');
  expect(intent).toMatchObject({ id: reference, state: 'unknown', gateway_ref: null });
  provider.mockImplementationOnce(async url => {
    const search = new URL(url);
    expect(search.pathname).toBe('/v1/orders');
    expect(search.searchParams.get('external_reference')).toBe(reference);
    return response({ data: [{ id: orderId, external_reference: reference }] });
  });
  respond(order('processed', 'accredited'));
  const result = await require('../src/services/gatewayService').reconciliarPagamentoSemReferencia(intent.id);
  expect(result.state).toBe('completed');
  expect(await balance()).toEqual({ entries: 1, total: 10000 });
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});
