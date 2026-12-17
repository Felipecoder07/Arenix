const { createHmac, randomUUID } = require('node:crypto');
const request = require('supertest');
const app = require('../src/app');
const { getTodayString } = require('../src/utils/dateUtils');
const fixture = require('./helpers/securityFixture.cjs');
const pixProvider = require('./helpers/pixProvider.cjs');

const { db, auth, actors, PASSWORD, WEBHOOK_SECRET } = fixture;
const arenaId = 1;
let provider;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM SaasPixAttempts');
  await db.runAsync('DELETE FROM SaasPixLegacyInvoices');
  await db.runAsync('DELETE FROM FaturasSaaS');
  await db.runAsync('DELETE FROM LogsAuditoria');
  await fixture.seed();
  await db.runAsync('UPDATE Arenas SET plano_id = 1 WHERE id = ?', [arenaId]);
  provider = vi.fn().mockRejectedValue(new Error('Unexpected provider call'));
  vi.stubGlobal('fetch', provider);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(fixture.close);

function dateOffset(days) {
  const date = new Date(getTodayString());
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function invoice(days = -10) {
  const result = await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, status, data_vencimento)
    VALUES (?, 1, 10000, 'Pendente', ?)`, [arenaId, dateOffset(days)]);
  return result.lastID;
}

function paymentResponse(body) {
  return { ok: true, json: async () => body };
}

async function issuePix(id) {
  let payment;
  provider.mockImplementationOnce(async (_url, options) => {
    payment = pixProvider(options);
    return paymentResponse(payment);
  });
  const admin = await fixture.login(app, actors.admin);
  const response = await auth(request(app).post(`/api/tenant/assinatura/faturas/${id}/gerar-pix`), admin);
  expect(response.status).toBe(200);
  expect(provider.mock.calls[0][1].method).toBe('POST');
  provider.mockClear();
  return payment;
}

async function allowConsult(id) {
  await db.runAsync('UPDATE SaasPixAttempts SET updated = 1, next_reconcile = NULL WHERE invoice_id = ?', [id]);
}

function reconcile(master, id, method = 'get') {
  return auth(request(app)[method](`/api/saas/faturas/${id}/conciliacao`), master);
}

function notification(paymentId) {
  const requestId = randomUUID();
  const timestamp = Date.now();
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(`id:${paymentId};request-id:${requestId};ts:${timestamp};`).digest('hex');
  return request(app).post('/api/saas/webhook-pagamento').query({ 'data.id': String(paymentId) })
    .set('x-request-id', requestId).set('x-signature', `ts=${timestamp},v1=${signature}`)
    .send({ data: { id: paymentId }, action: 'payment.updated' });
}

it('usa a mesma tolerância para justificar o bloqueio e liberar após quitar as faturas que o sustentam', async () => {
  const master = await fixture.login(app, actors.master);
  await auth(request(app).put('/api/saas/configuracoes'), master).send({ dias_tolerancia_bloqueio: 3 }).expect(200);
  const edge = await invoice(-3);
  const firstOverdue = await invoice(-5);
  const secondOverdue = await invoice(-4);
  const block = () => auth(request(app).post('/api/saas/executar-bloqueio-inadimplencia'), master);
  const details = () => auth(request(app).get(`/api/saas/arenas/${arenaId}`), master);
  const settle = id => auth(request(app).post(`/api/saas/faturas/${id}/pagar`), master);

  expect((await block()).body.result).toMatchObject({ bloqueadas: 1, diasTolerancia: 3 });
  expect((await block()).body.result).toMatchObject({ bloqueadas: 0 });
  const blocked = await details();
  expect(blocked.body.bloqueio).toMatchObject({
    motivo: 'inadimplencia', registrado_em: expect.any(String), responsavel: 'Sistema',
    faturas: [
      { id: firstOverdue, data_vencimento: dateOffset(-5), status: 'Atrasada', valor: 100 },
      { id: secondOverdue, data_vencimento: dateOffset(-4), status: 'Atrasada', valor: 100 },
    ],
  });
  await settle(firstOverdue).expect(200);
  expect((await details()).body.bloqueio.faturas.map(item => item.id)).toEqual([secondOverdue]);
  await settle(secondOverdue).expect(200);
  expect((await details()).body.bloqueio).toBeNull();
  expect(await db.getAsync('SELECT status FROM FaturasSaaS WHERE id = ?', [edge])).toEqual({ status: 'Pendente' });
  const events = await db.allAsync(`SELECT evento FROM LogsAuditoria WHERE tenant_id = ?
    AND evento IN ('SaaS: Bloqueio Automático por Inadimplência', 'SaaS: Arena Liberada Após Pagamento') ORDER BY id`, [arenaId]);
  expect(events.map(item => item.evento)).toEqual([
    'SaaS: Bloqueio Automático por Inadimplência', 'SaaS: Arena Liberada Após Pagamento',
  ]);
});

it('mantém bloqueio manual após receber pagamento e audita apenas a liberação realizada pelo operador', async () => {
  const master = await fixture.login(app, actors.master);
  const id = await invoice();
  const setStatus = status => auth(request(app).patch(`/api/saas/arenas/${arenaId}/status`), master)
    .send({ status, senha: PASSWORD });
  const detail = () => auth(request(app).get(`/api/saas/arenas/${arenaId}`), master);

  await setStatus(0).expect(200);
  await auth(request(app).post(`/api/saas/faturas/${id}/pagar`), master).expect(200);
  expect((await detail()).body.bloqueio).toMatchObject({ motivo: 'manual', responsavel: 'User5', faturas: [] });
  await setStatus(1).expect(200);
  await setStatus(1).expect(200);
  expect((await detail()).body.bloqueio).toBeNull();
  const events = await db.allAsync(`SELECT usuario_id, evento FROM LogsAuditoria WHERE tenant_id = ?
    AND evento IN ('SaaS: Arena Bloqueada Manualmente', 'SaaS: Arena Liberada Manualmente',
      'SaaS: Arena Liberada Após Pagamento') ORDER BY id`, [arenaId]);
  expect(events).toEqual([
    { usuario_id: actors.master, evento: 'SaaS: Arena Bloqueada Manualmente' },
    { usuario_id: actors.master, evento: 'SaaS: Arena Liberada Manualmente' },
  ]);
});

it('restringe conciliação ao Master e trata fatura ausente sem chamar o provedor', async () => {
  const id = await invoice();
  const master = await fixture.login(app, actors.master);
  const manager = await fixture.login(app, actors.manager);

  for (const method of ['get', 'post']) {
    await reconcile(null, id, method).expect(401);
    await reconcile(manager, id, method).expect(403);
    await reconcile(master, id + 1, method).expect(404);
  }
  const response = await reconcile(master, id).expect(200);
  expect(response.body).toMatchObject({ status: 'Pendente', tentativa: null, pode_consultar: false });
  expect(provider).not.toHaveBeenCalled();
});

it('consulta Pix pendente ou divergente sem nova cobrança e só publica diagnóstico permitido', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);

  const initial = await reconcile(master, id).expect(200);
  expect(initial.body).toMatchObject({ id, valor: 100, status: 'Pendente', gateway_ref: String(payment.id),
    pode_consultar: true, tentativa: { estado: 'pending', estado_provedor: 'pending', consultas: 0 } });
  expect(provider).not.toHaveBeenCalled();

  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse(payment));
  const pending = await reconcile(master, id, 'post').expect(200);
  expect(pending.body).toMatchObject({ status: 'Pendente', tentativa: { estado: 'pending', consultas: 1,
    ultima_consulta_em: expect.any(Number), proxima_consulta_em: expect.any(Number) } });

  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ ...payment, status: 'approved', transaction_amount: 1 }));
  const divergent = await reconcile(master, id, 'post').expect(200);
  expect(divergent.body).toMatchObject({ status: 'Pendente', tentativa: {
    estado: 'pending', consultas: 2, diagnostico: { category: 'PIX_PROVIDER_INVALID_RESPONSE' },
  } });
  expect(await db.getAsync('SELECT status FROM FaturasSaaS WHERE id = ?', [id])).toEqual({ status: 'Pendente' });
  expect(provider).toHaveBeenCalledTimes(2);
  for (const [url, options] of provider.mock.calls) {
    expect(url).toBe(`https://api.mercadopago.com/v1/payments/${payment.id}`);
    expect(options.method || 'GET').toBe('GET');
  }

  expect(Object.keys(divergent.body.tentativa).sort()).toEqual([
    'consultas', 'diagnostico', 'estado', 'estado_provedor', 'proxima_consulta_em', 'ultima_consulta_em',
  ]);
  for (const detail of ['fixture-pix', 'FIXTURE-MASTER-SECRET', payment.external_reference]) {
    expect(JSON.stringify(divergent.body)).not.toContain(detail);
  }
});

it('baixa Pix aprovado uma vez mesmo com consulta repetida e webhook posterior', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);
  const approved = { ...payment, status: 'approved', point_of_interaction: undefined };
  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse(approved));

  const first = await reconcile(master, id, 'post').expect(200);
  expect(first.body).toMatchObject({ status: 'Paga', metodo_pagamento: 'Pix Online', pode_consultar: true,
    tentativa: { estado: 'paid', estado_provedor: 'approved', consultas: 1 } });
  const repeated = await reconcile(master, id, 'post').expect(200);
  expect(repeated.body).toEqual(first.body);
  expect(provider).toHaveBeenCalledTimes(1);

  provider.mockResolvedValueOnce(paymentResponse(approved));
  await notification(payment.id).expect(200);
  expect((await reconcile(master, id).expect(200)).body).toMatchObject({ status: 'Paga', metodo_pagamento: 'Pix Online',
    data_pagamento: first.body.data_pagamento, tentativa: { estado: 'paid', estado_provedor: 'approved', consultas: 1 } });
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await db.getAsync(`SELECT COUNT(*) AS total FROM LogsAuditoria WHERE evento = 'SaaS Billing: Fatura Liquidada'
    AND detalhes LIKE ?`, [`Fatura #${id} %`])).toEqual({ total: 1 });
});

it('consulta estorno de Pix pago e registra o bloqueio sem repetir a operação', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);
  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ ...payment, status: 'approved', point_of_interaction: undefined }));
  await reconcile(master, id, 'post').expect(200);

  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ ...payment, status: 'refunded', point_of_interaction: undefined }));
  const refunded = await reconcile(master, id, 'post').expect(200);
  expect(refunded.body).toMatchObject({ status: 'Atrasada', pode_consultar: false,
    tentativa: { estado: 'refunded', estado_provedor: 'refunded', consultas: 2 } });
  expect((await reconcile(master, id, 'post').expect(200)).body).toEqual(refunded.body);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(await db.getAsync('SELECT status, motivo_bloqueio FROM Arenas WHERE id = ?', [arenaId])).toEqual({ status: 0, motivo_bloqueio: 'estorno' });
  expect(await db.getAsync(`SELECT COUNT(*) AS total FROM LogsAuditoria WHERE tenant_id = ?
    AND evento = 'SaaS: Bloqueio por Estorno'`, [arenaId])).toEqual({ total: 1 });
});

it('preserva a baixa manual e o operador quando uma tentativa Pix anterior é consultada', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);
  await auth(request(app).post(`/api/saas/faturas/${id}/pagar`), master).expect(200);
  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ ...payment, status: 'approved', point_of_interaction: undefined }));

  const response = await reconcile(master, id, 'post').expect(200);
  expect(response.body).toMatchObject({ status: 'Paga', metodo_pagamento: 'Manual', operador: 'User5',
    tentativa: { diagnostico: { category: 'PIX_MANUAL_SETTLEMENT_REVIEW' } } });
  expect(await db.getAsync('SELECT registrado_por FROM FaturasSaaS WHERE id = ?', [id])).toEqual({ registrado_por: actors.master });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0][1].method || 'GET').toBe('GET');
});

it('reconcilia com token rotacionado quando o recebedor permanece o mesmo', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);
  await db.runAsync("UPDATE ConfiguracoesSaaS SET valor = 'FIXTURE-ROTATED-TOKEN' WHERE chave = 'mp_master_access_token'");
  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ id: payment.collector_id }));
  provider.mockResolvedValueOnce(paymentResponse({ ...payment, status: 'approved', point_of_interaction: undefined }));

  const response = await reconcile(master, id, 'post').expect(200);
  expect(response.body).toMatchObject({ status: 'Paga', valor: 100, gateway_ref: String(payment.id), tentativa: { estado: 'paid' } });
  expect(provider.mock.calls.map(([url]) => url)).toEqual([
    'https://api.mercadopago.com/users/me', `https://api.mercadopago.com/v1/payments/${payment.id}`,
  ]);
});

it('impede que a rotação para outra conta consulte ou quite a cobrança existente', async () => {
  const id = await invoice();
  const payment = await issuePix(id);
  const master = await fixture.login(app, actors.master);
  await db.runAsync("UPDATE ConfiguracoesSaaS SET valor = 'FIXTURE-OTHER-ACCOUNT-TOKEN' WHERE chave = 'mp_master_access_token'");
  await allowConsult(id);
  provider.mockResolvedValueOnce(paymentResponse({ id: 999 }));

  const response = await reconcile(master, id, 'post').expect(200);
  expect(response.body).toMatchObject({ status: 'Pendente', valor: 100, gateway_ref: String(payment.id),
    tentativa: { estado: 'pending', diagnostico: { category: 'PIX_RECONCILIATION_PENDING' } } });
  expect(provider.mock.calls.map(([url]) => url)).toEqual(['https://api.mercadopago.com/users/me']);
  expect(await db.getAsync('SELECT status, valor, gateway_ref FROM FaturasSaaS WHERE id = ?', [id])).toEqual({
    status: 'Pendente', valor: 10000, gateway_ref: String(payment.id),
  });
});
