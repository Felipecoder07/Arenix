const { createHmac, randomUUID } = require('node:crypto');
const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const dates = require('../src/utils/dateUtils');
const app = require('../src/app');
const { db, auth } = fixture;

const orderId = 'ORDTST01M9JVVTKF2RT10G3YTWK3PDG8';
const hook = '/api/saas/webhook-pagamento/orders';
const hookSecret = 'fixture-saas-orders-secret';
const token = 'APP_USR-fixture-saas';
const today = dates.getTodayString();
let provider, invoiceId, reference;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
  const inserted = await db.runAsync(`INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,status,data_vencimento,ciclo)
    VALUES(1,1,5000,'Pendente',?,'mensal')`, [today]);
  invoiceId = inserted.lastID;
  await db.runAsync("UPDATE Arenas SET status=0,motivo_bloqueio='cadastro',fatura_plano_pendente_id=? WHERE id=1", [invoiceId]);
  for (const [key, value] of Object.entries({ TENANT: '1', SELLER: '123', TOKEN: token, WEBHOOK_SECRET: hookSecret })) {
    vi.stubEnv('MP_SAAS_ORDERS_SANDBOX_' + key, value);
  }
  provider = vi.fn().mockRejectedValue(new Error('Unexpected provider request'));
  vi.stubGlobal('fetch', provider);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
afterAll(fixture.close);

function order(status, detail) {
  return { id: orderId, user_id: '123', type: 'online', external_reference: reference, total_amount: '50.00', status, status_detail: detail,
    transactions: { payments: [{ id: 'PAYTST123', amount: '50.00', status, status_detail: detail,
      date_of_expiration: new Date(Date.now() + 300000).toISOString(),
      payment_method: { id: 'pix', type: 'bank_transfer', qr_code: 'fixture-saas-order-qr' } }] } };
}

function deliver(secret) {
  const requestId = randomUUID();
  const ts = Date.now();
  const digest = createHmac('sha256', secret).update(`id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return request(app).post(hook).query({ 'data.id': orderId, type: 'order' })
    .set('x-request-id', requestId).set('x-signature', `ts=${ts},v1=${digest}`)
    .send({ type: 'order', action: 'order.processed', live_mode: false, data: { id: orderId } });
}

it('settles an Orders subscription once and preserves its term after a webhook replay', async () => {
  const admin = await fixture.login(app);
  provider.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 123, site_id: 'MLB', tags: ['test_user'] }) });
  provider.mockImplementationOnce(async (url, options) => {
    expect(url).toBe('https://api.mercadopago.com/v1/orders');
    expect(options.headers.Authorization).toBe('Bearer ' + token);
    reference = JSON.parse(options.body).external_reference;
    return { ok: true, json: async () => order('action_required', 'waiting_transfer') };
  });
  const create = await auth(request(app).post(`/api/tenant/assinatura/faturas/${invoiceId}/gerar-pix`), admin);
  expect(create.status).toBe(200);
  expect(create.body.gateway_ref).toBe(orderId);
  expect((await deliver('fixture-reservation-secret')).status).toBe(403);
  expect(provider).toHaveBeenCalledTimes(2);

  const invoice = () => db.getAsync('SELECT status,data_pagamento,periodo_fim FROM FaturasSaaS WHERE id=?', [invoiceId]);
  for (let delivery = 0; delivery < 2; delivery++) {
    provider.mockResolvedValueOnce({ ok: true, json: async () => order('processed', 'accredited') });
    expect((await deliver(hookSecret)).status).toBe(200);
    expect(await invoice()).toEqual({ status: 'Paga', data_pagamento: today,
      periodo_fim: dates.calcularProximaDataVencimento(today, Number(today.slice(8, 10)), 'mensal') });
  }
  const audit = await db.getAsync("SELECT COUNT(*) AS total FROM LogsAuditoria WHERE tenant_id=1 AND evento='SaaS Billing: Fatura Liquidada'");
  expect(audit.total).toBe(1);
  const status = await auth(request(app).get('/api/tenant/assinatura/status-pagamento/' + orderId), admin);
  expect(status.body).toMatchObject({ pago: true, arena_ativa: true });
});

it('does not send a closed Orders invoice reference to the legacy Payments API', async () => {
  await db.runAsync('UPDATE FaturasSaaS SET gateway_ref=? WHERE id=?', [orderId, invoiceId]);
  const admin = await fixture.login(app);
  const result = await auth(request(app).post(`/api/tenant/assinatura/faturas/${invoiceId}/gerar-pix`), admin);
  expect(result.status).toBe(409);
  expect(provider).not.toHaveBeenCalled();
});
