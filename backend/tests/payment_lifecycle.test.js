const request = require('supertest');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const fixture = require('./helpers/securityFixture.cjs');
const { db, auth, signedWebhook } = fixture;
vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);
const app = require('../src/app');
const gateway = require('../src/services/gatewayService');
const { processarOutbox } = require('../src/jobs/reconciliacaoOutbox');
let provider;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await fixture.seed();
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-ARENA-TOKEN',gateway_user_id='123' WHERE id=1");
  provider = vi.fn().mockRejectedValue(new Error('Unexpected provider call'));
  vi.stubGlobal('fetch', provider);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(fixture.close);

const payment = (overrides = {}) => ({ id: 991, status: 'approved', currency_id: 'BRL', collector_id: 123, transaction_amount: 100, ...overrides });
const respond = body => provider.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body });
const balance = () => db.getAsync('SELECT COUNT(*) AS count,COALESCE(SUM(valor),0) AS total FROM Pagamentos');

const cardIntent = () => db.getAsync("SELECT id,state,gateway_ref FROM PaymentIntents WHERE method='Cartao'");
const cardPayment = (reference, overrides = {}) => payment({ external_reference: reference, payment_type_id: 'credit_card', live_mode: true, ...overrides });
const respondToCardCreation = overrides => provider.mockImplementationOnce(async (_url, options) => ({
  ok: true, status: 201, json: async () => cardPayment(JSON.parse(options.body).external_reference, overrides),
}));

async function loseApprovedCardResponse() {
  const session = await fixture.login(app);
  vi.stubEnv('FRONTEND_URL', 'https://arena-fixture.example.test');
  let contextAtSubmission;
  provider.mockImplementationOnce(async () => {
    contextAtSubmission = await db.getAsync("SELECT receiver_id,credential_fingerprint,card_live_mode,request_encrypted FROM PaymentIntents WHERE method='Cartao'");
    throw new Error('Approved by the fixture provider, but the response was lost');
  });
  expect((await card(session)).status).toBeGreaterThanOrEqual(400);
  expect(contextAtSubmission).toEqual({ receiver_id: '123', credential_fingerprint: require('../src/utils/security').hash('FIXTURE-ARENA-TOKEN'), card_live_mode: 1, request_encrypted: null });
  const intent = await cardIntent();
  expect(intent).toMatchObject({ state: 'unknown', gateway_ref: null });
  const [, options] = provider.mock.calls[0];
  expect(options.headers['X-Idempotency-Key']).toBe(intent.id);
  expect(JSON.parse(options.body).external_reference).toBe(intent.id);
  expect(new URL(JSON.parse(options.body).notification_url).searchParams.get('card_intent')).toBe(intent.id);
  return { session, intent, approved: cardPayment(intent.id) };
}

it('RT-06 keeps an unindexed approval pending after a repeated checkout and records one review', async () => {
  const { session, intent } = await loseApprovedCardResponse();
  const now = Date.now() + 25 * 60 * 60 * 1000;
  for (let attempt = 0; attempt < 2; attempt++) {
    respond({ results: [] });
    expect(await processarOutbox({ olderThanMs: 0, now: now + attempt * 120000 })).toMatchObject({ pending: 1, completed: 0 });
    expect((await card(session)).status).toBeGreaterThanOrEqual(400);
  }
  const gatewayRoute = '/api/pagamentos/gateway/cobranca';
  for (const metodo of ['Pix', 'Maquineta']) {
    expect((await auth(request(app).post(gatewayRoute), session).send({ reserva_id: 1, metodo })).status).toBe(409);
  }
  const manager = await fixture.login(app, fixture.actors.manager);
  expect((await auth(request(app).post('/api/pagamentos'), manager).send({ reserva_id: 1, valor: 100, metodo: 'Dinheiro' })).status).toBe(409);
  expect((await auth(request(app).post('/api/pagamentos/desconto'), manager).send({ reserva_id: 2, desconto_percentual: 20 })).status).toBe(409);
  expect(await cardIntent()).toEqual(intent);
  expect(await balance()).toEqual({ count: 0, total: 0 });
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
  expect(await db.getAsync("SELECT COUNT(*) AS count FROM SecurityOutbox WHERE kind='payment_reference_reconciliation_required'")).toEqual({ count: 1 });
});

it('RT-06 stores a signed notification before acknowledging it and reconciles the unindexed card ID once', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  const callsBeforeWebhook = provider.mock.calls.length;
  expect((await signedWebhook(app, 991, { cardIntent: intent.id, secret: 'wrong-fixture-secret' })).status).toBe(403);
  for (let attempt = 0; attempt < 2; attempt++) expect((await signedWebhook(app, 991, { cardIntent: intent.id })).status).toBe(200);
  expect(provider).toHaveBeenCalledTimes(callsBeforeWebhook);
  expect(await db.allAsync('SELECT intent_id,payment_id FROM CardPaymentNotifications')).toEqual([{ intent_id: intent.id, payment_id: '991' }]);
  respond(approved);
  await processarOutbox({ olderThanMs: 0 });
  expect(await db.allAsync('SELECT intent_id FROM CardPaymentNotifications')).toEqual([]);
  expect(await cardIntent()).toMatchObject({ state: 'paid', gateway_ref: '991' });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
});

it('RT-06 resumes a persisted notification in a fresh process without creating another charge', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  await signedWebhook(app, 991, { cardIntent: intent.id }).expect(200);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'arenix-rt06-'));
  const database = path.join(directory, 'courtmanager.sqlite');
  try {
    await db.runAsync('VACUUM INTO ?', [database]);
    const script = `
      const assert = require('node:assert/strict');
      const db = require('./src/config/database');
      const { processarOutbox } = require('./src/jobs/reconciliacaoOutbox');
      const payment = JSON.parse(process.argv[1]);
      let calls = 0;
      global.fetch = async (url, options) => {
        assert.equal(url, 'https://api.mercadopago.com/v1/payments/991');
        assert.equal(options.method || 'GET', 'GET');
        calls++;
        return { ok: true, json: async () => payment };
      };
      (async () => {
        assert.equal((await db.getAsync('SELECT COUNT(*) AS count FROM CardPaymentNotifications')).count, 1);
        await processarOutbox({ olderThanMs: 0 });
        await processarOutbox({ olderThanMs: 0 });
        assert.equal(calls, 1);
        assert.equal((await db.getAsync('SELECT COUNT(*) AS count FROM CardPaymentNotifications')).count, 0);
        assert.deepEqual(await db.getAsync('SELECT COUNT(*) AS count,SUM(valor) AS amount FROM Pagamentos'), { count: 1, amount: 10000 });
      })().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
    `;
    const env = { NODE_ENV: 'development', APP_DATA_DIR: directory, UPLOADS_DIR: directory, SystemRoot: process.env.SystemRoot };
    await promisify(execFile)(process.execPath, ['-e', script, JSON.stringify(approved)], {
      cwd: path.resolve(__dirname, '..'), env, timeout: 10000, windowsHide: true,
    });
  } finally {
    for (const file of await fs.readdir(directory)) await fs.unlink(path.join(directory, file));
    await fs.rmdir(directory);
  }
}, 15000);

it('RT-06 recovers an approval once when the provider starts returning its reference', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  respond({ results: [] });
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ pending: 1 });
  expect(await cardIntent()).toEqual(intent);
  respond({ results: [approved] });
  respond(approved);
  expect(await processarOutbox({ olderThanMs: 0, now: Date.now() + 120000 })).toMatchObject({ completed: 1 });
  for (let attempt = 0; attempt < 2; attempt++) {
    respond(approved);
    expect((await signedWebhook(app, 991)).status).toBe(200);
  }
  expect(await cardIntent()).toMatchObject({ state: 'paid', gateway_ref: '991' });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it.each([
  ['multiple results', { id: 992 }],
  ['wrong amount', { transaction_amount: 99 }],
  ['wrong seller', { collector_id: 999 }],
  ['wrong currency', { currency_id: 'USD' }],
])('RT-06 refuses to link a card payment after search with %s', async (scenario, override) => {
  const { intent, approved } = await loseApprovedCardResponse();
  const mismatch = { ...approved, ...override };
  respond({ results: scenario === 'multiple results' ? [approved, mismatch] : [mismatch] });
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ blocked: 1, completed: 0 });
  expect(await cardIntent()).toEqual(intent);
  expect(await balance()).toEqual({ count: 0, total: 0 });
});

it.each([[401, 'blocked'], [403, 'blocked'], [429, 'errors'], [503, 'errors']])('RT-06 keeps the card pending when search returns HTTP %d', async (status, outcome) => {
  const { intent } = await loseApprovedCardResponse();
  provider.mockResolvedValueOnce({ ok: false, status });
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ [outcome]: 1, completed: 0 });
  expect(await cardIntent()).toEqual(intent);
  expect(await balance()).toEqual({ count: 0, total: 0 });
});

it.each([{ live_mode: false }, { payment_type_id: 'bank_transfer' }, { external_reference: 'other-intent' }, { collector_id: 999 }])(
  'RT-06 checks the identity again on the authenticated GET even when search matches (%j)', async override => {
    const { intent, approved } = await loseApprovedCardResponse();
    respond({ results: [approved] });
    respond({ ...approved, ...override });
    expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ blocked: 1 });
    expect(await cardIntent()).toEqual(intent);
    expect(await balance()).toEqual({ count: 0, total: 0 });
  }
);

it('RT-06 lets the arena manager recover an unindexed card by ID and rejects operators from other arenas', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  const owner = await fixture.login(app, fixture.actors.owner);
  const manager = await fixture.login(app, fixture.actors.manager);
  const foreign = await fixture.login(app, fixture.actors.otherAdmin);
  const route = '/api/pagamentos/gateway/cartao/conciliacao/';
  const reconcile = (actor, reservation = 1) => auth(request(app).post(route + reservation), actor)
    .send({ intent_id: intent.id, payment_id: '991' });
  await reconcile(owner).expect(403);
  expect((await reconcile(foreign)).status).toBe(404);
  expect((await reconcile(foreign, 3)).status).toBe(404);
  expect(provider).toHaveBeenCalledTimes(1);
  expect((await auth(request(app).get(route + '2'), manager)).body.intent).toMatchObject({ id: intent.id, state: 'unknown' });
  respond(approved);
  respond(approved);
  const outcomes = await Promise.all([reconcile(manager, 2), gateway.reconcileCardById(intent.id, '991', 1)]);
  expect(outcomes[0].body).toMatchObject({ state: 'completed' });
  expect(outcomes[1]).toMatchObject({ state: 'completed' });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  expect(await db.getAsync("SELECT COUNT(*) AS count FROM LogsAuditoria WHERE evento='Conciliação de cartão consultada' AND tenant_id=1")).toEqual({ count: 1 });
});

it('RT-06 keeps an expired checkout in review until a verified terminal rejection releases it', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  const booking = require('../src/services/bookingCancellationService');
  expect(await booking.requestCancellation([1], { tenantId: 1, reason: 'Expiração do checkout', onlyUnpaid: true })).toMatchObject({ pending: true });
  provider.mockResolvedValueOnce({ ok: false, status: 404 });
  expect(await gateway.reconcileCardById(intent.id, '991', 1)).toMatchObject({ state: 'pending' });
  expect(await cardIntent()).toEqual(intent);
  respond({ ...approved, status: 'rejected' });
  expect(await gateway.reconcileCardById(intent.id, '991', 1)).toMatchObject({ state: 'failed' });
  expect(await db.allAsync('SELECT status FROM Reservas WHERE id IN (1,2)')).toEqual([{ status: 'Cancelada' }, { status: 'Cancelada' }]);
  expect(await balance()).toEqual({ count: 0, total: 0 });
});

it.each([['approved', 20000], ['rejected', 0]])('RT-06 reconciles all slots of a public card checkout with %s', async (status, total) => {
  vi.stubEnv('ENABLE_PUBLIC_BOOKING_CARD', 'true');
  await db.runAsync("UPDATE Arenas SET gateway_public_key='FIXTURE-PUBLIC-KEY' WHERE id=1");
  const owner = await fixture.login(app, fixture.actors.owner);
  const providerCard = { token: 'fixture-card', payment_method_id: 'visa', cardholderEmail: 'owner@example.test',
    identificationType: 'CPF', identificationNumber: '12345678909', installments: 1 };
  const pay = ids => auth(request(app).post('/api/public/tenant/arena-a/reserva-cartao'), owner)
    .send({ reservas_ids: ids, card_data: providerCard });
  await pay([1]).expect(409);
  expect(provider).not.toHaveBeenCalled();
  provider.mockRejectedValueOnce(new Error('Lost response'));
  await pay([1, 2]).expect(502);
  const intent = await cardIntent();
  respond(cardPayment(intent.id, { transaction_amount: 200, status }));
  const outcome = await gateway.reconcileCardById(intent.id, '991', 1);
  expect(outcome.provider_status).toBe(status);
  expect(await balance()).toEqual({ total, count: total ? 2 : 0 });
  expect(await db.allAsync('SELECT status FROM Reservas WHERE id IN (1,2)')).toEqual(
    Array.from({ length: 2 }, () => ({ status: total ? 'Confirmada' : 'Cancelada' })));
});

it('RT-06 blocks changed credentials before consulting an unresolved payment', async () => {
  const { intent } = await loseApprovedCardResponse();
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-OTHER-TOKEN' WHERE id=1");
  expect(await gateway.reconcileCardById(intent.id, '991', 1)).toEqual({ state: 'blocked', reason: 'account_unverified' });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await cardIntent()).toEqual(intent);
});

it('RT-06 prevents a pending card from exposing a static Pix for the same group', async () => {
  await loseApprovedCardResponse();
  const owner = await fixture.login(app, fixture.actors.owner);
  await db.runAsync("UPDATE Arenas SET pix_checkout_mode='chave_pix' WHERE id=1");
  const result = await auth(request(app).get('/api/public/tenant/arena-a/reserva-pix/2'), owner);
  expect(result.status).toBe(409);
  expect(result.body).not.toHaveProperty('copia_cola');
  expect(provider).toHaveBeenCalledTimes(1);
});

it('RT-06 preserves an existing binding when the provider ID is already linked to another reservation', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,metodo,valor,status) VALUES(3,'991','Cartao',10000,'Pendente')");
  respond(approved);
  expect(await gateway.reconcileCardById(intent.id, '991', 1)).toEqual({ state: 'blocked', reason: 'payment_conflict' });
  expect(await cardIntent()).toEqual(intent);
  expect(await db.getAsync("SELECT reserva_id FROM TransacoesGateway WHERE gateway_ref='991'")).toEqual({ reserva_id: 3 });
  expect(await balance()).toEqual({ count: 0, total: 0 });
});

it('RT-06 preserves a partial and subsequent full refund of a recovered card on duplicate delivery', async () => {
  const { intent, approved } = await loseApprovedCardResponse();
  respond(approved);
  expect(await gateway.reconcileCardById(intent.id, '991', 1)).toMatchObject({ state: 'completed' });
  for (const amount of [40, 40, 100, 100]) {
    respond({ ...approved, transaction_amount_refunded: amount, status: amount === 100 ? 'refunded' : 'approved' });
    expect((await signedWebhook(app, 991)).status).toBe(200);
  }
  expect(await balance()).toEqual({ count: 3, total: 0 });
  expect(await db.getAsync("SELECT status FROM TransacoesGateway WHERE gateway_ref='991'")).toEqual({ status: 'Estornado' });
});

it('confirma estorno integral no histórico somente quando o grupo inteiro está cancelado e sem saldo pago', async () => {
  const owner = await fixture.login(app, fixture.actors.owner);
  const history = async () => {
    const { body } = await auth(request(app).get('/api/public/tenant/arena-a/minhas-reservas'), owner).expect(200);
    return body.find(reservation => reservation.id === 1);
  };

  await db.runAsync("UPDATE Reservas SET status='Cancelada', status_pagamento='Cancelado' WHERE id IN (1,2)");
  expect(await history()).toMatchObject({ total_horarios: 2, estorno_integral_confirmado: false });

  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,metodo,valor,status) VALUES(1,'991','Pix',10000,'Estornado')");
  await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES(1,10000,'Pix Online'),(1,-10000,'Estorno'),(2,10000,'Pix Online')");
  await db.runAsync("UPDATE Reservas SET status='Cancelamento pendente', status_pagamento='Cancelado (Pendente Estorno)' WHERE id=2");
  expect(await history()).toMatchObject({ estorno_integral_confirmado: false });

  // Um status de cancelamento incoerente ainda não basta enquanto houver valor pago.
  await db.runAsync("UPDATE Reservas SET status='Cancelada', status_pagamento='Cancelado' WHERE id=2");
  expect(await history()).toMatchObject({ status: 'Cancelada', estorno_integral_confirmado: false });

  await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES(2,-10000,'Estorno')");
  expect(await history()).toMatchObject({ status: 'Cancelada', estorno_integral_confirmado: true });
});

async function card(session) {
  return auth(request(app).post('/api/pagamentos/gateway/cobranca'), session)
    .send({ reserva_id: 1, metodo: 'Cartão', card_data: { token: 'fixture-card', payment_method_id: 'visa' } });
}
async function pending() {
  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,metodo,valor,status) VALUES(1,'991','Pix',10000,'Pendente')");
  await db.runAsync("INSERT INTO PaymentIntents(id,tenant_id,reserva_id,scope,method,amount_cents,state,gateway_ref,created,updated) VALUES('lifecycle',1,1,'group-a','Pix',10000,'pending','991',1,1)");
}

it.each([{ transaction_amount: 1 }, { currency_id: 'USD' }, { collector_id: 999 }, { id: 'invalid' }])('does not credit an immediate card approval with mismatched identity or amount: %j', async mismatch => {
  const session = await fixture.login(app);
  respondToCardCreation(mismatch);
  expect((await card(session)).status).toBeGreaterThanOrEqual(400);
  expect(await balance()).toEqual({ count: 0, total: 0 });
  expect(await db.getAsync('SELECT COUNT(*) AS count FROM GatewayCredits')).toEqual({ count: 0 });
});

it('allows a new attempt after a terminal card rejection and credits approval only once', async () => {
  const session = await fixture.login(app);
  respondToCardCreation({ status: 'rejected' });
  expect((await card(session)).body.status).toBe('rejected');
  expect(await balance()).toEqual({ count: 0, total: 0 });
  respondToCardCreation({ id: 992 });
  expect((await card(session)).body.status).toBe('approved');
  const approved = cardPayment((await db.getAsync("SELECT id FROM PaymentIntents WHERE gateway_ref='992'")).id, { id: 992 });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  for (let i = 0; i < 2; i++) {
    respond(approved);
    expect((await signedWebhook(app, 992)).status).toBe(200);
  }
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  expect(await db.allAsync('SELECT state FROM PaymentIntents ORDER BY gateway_ref')).toEqual([{ state: 'failed' }, { state: 'paid' }]);
  const keys = provider.mock.calls.filter(([, options]) => options.method === 'POST').map(([, options]) => options.headers['X-Idempotency-Key']);
  expect(new Set(keys).size).toBe(2);
});

it.each([100, 40])('reconciles a refund arriving before approval, including replay (%s reais)', async amount => {
  await pending();
  for (let i = 0; i < 2; i++) {
    respond(payment({ status: amount === 100 ? 'refunded' : 'approved', transaction_amount_refunded: amount }));
    expect((await signedWebhook(app, 991)).status).toBe(200);
  }
  expect(await balance()).toEqual({ count: 2, total: 10000 - amount * 100 });
  expect(await db.getAsync('SELECT COUNT(*) AS count FROM GatewayCredits')).toEqual({ count: 1 });
  expect((await db.getAsync("SELECT state FROM PaymentIntents WHERE id='lifecycle'")).state).toBe('paid');
});

it('recovers after a failed webhook and a lost refund response without duplicate postings', async () => {
  await pending();
  provider.mockRejectedValueOnce(new Error('fixture timeout'));
  expect((await signedWebhook(app, 991)).status).toBe(503);
  expect(await balance()).toEqual({ count: 0, total: 0 });
  respond(payment());
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ completed: 1, errors: 0 });
  respond(payment());
  expect((await signedWebhook(app, 991)).status).toBe(200);
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  provider.mockRejectedValueOnce(new Error('fixture refund response lost'));
  expect(await gateway.estornarPagamentoPix(1, 1)).toMatchObject({ success: false, reason: 'pending_reconciliation' });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
  const refundKey = provider.mock.calls.at(-1)[1].headers['X-Idempotency-Key'];
  respond({ id: 701, payment_id: 991, amount: 100, status: 'approved' });
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ refunds: 1, completed: 1, errors: 0 });
  expect(provider.mock.calls.at(-1)[1].headers['X-Idempotency-Key']).toBe(refundKey);
  for (let i = 0; i < 2; i++) {
    respond(payment({ status: 'refunded', transaction_amount_refunded: 100 }));
    expect((await signedWebhook(app, 991)).status).toBe(200);
  }
  expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ payments: 0, refunds: 0 });
  expect(await balance()).toEqual({ count: 2, total: 0 });
});

it('does not reverse a refund response identifying a different payment', async () => {
  await pending();
  respond(payment());
  expect((await signedWebhook(app, 991)).status).toBe(200);
  respond({ id: 701, payment_id: 999, amount: 100, status: 'approved' });
  expect(await gateway.estornarPagamentoPix(1, 1)).toMatchObject({ success: false });
  expect(await balance()).toEqual({ count: 1, total: 10000 });
});
