const request = require('supertest');
const app = require('../src/app');
const { checkoutContact } = require('../src/services/bookingService');
const fixture = require('./helpers/securityFixture.cjs');
const pixProvider = require('./helpers/pixProvider.cjs');
const { db, initialize, seed } = fixture;
const tenantPath = '/api/public/tenant/arena-a';

beforeAll(async () => {
  await initialize();
});

beforeEach(async () => {
  await seed();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(fixture.close);

it('keeps public bookings Pix-only even when an arena has a card key', async () => {
  await db.runAsync("UPDATE Arenas SET gateway_public_key='TEST-PUBLIC-FIXTURE' WHERE id=1");
  const before = (await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count;
  const response = await request(app)
    .post('/api/public/tenant/arena-a/agendar')
    .send({
      payment_method: 'card', nome: 'Visitante Seguro', telefone: '11999999999',
      quadra_id: 1, data_reserva: '2099-12-22', hora_inicio: '10:00', hora_fim: '11:00'
    });
  expect(response.status).toBe(403);
  expect((await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count).toBe(before);
});

it('generates a direct Pix QR when the arena has only a Pix key', async () => {
  const before = (await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count;
  const response = await request(app)
    .post('/api/public/tenant/arena-a/agendar')
    .send({
      nome: 'Visitante Seguro', telefone: '11999999999',
      quadra_id: 1, data_reserva: '2099-12-22', hora_inicio: '10:00', hora_fim: '11:00'
    });
  expect(response.status).toBe(201);
  expect(response.body.manual_confirmation).toBe(true);
  expect(response.body.copia_cola).toContain('BR.GOV.BCB.PIX');
  expect(response.body.qr_code).toMatch(/^data:image\/png;base64,/);
  expect((await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count).toBe(before + 1);
});

it('does not replace a failed dynamic Pix charge with an untracked static QR', async () => {
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-TOKEN' WHERE id=1");
  const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('fixture gateway unavailable'));
  try {
    const response = await request(app)
      .post('/api/public/tenant/arena-a/agendar')
      .send({
        nome: 'Visitante Seguro', telefone: '11999999999', email: 'visitante@example.test',
        quadra_id: 1, data_reserva: '2099-12-22', hora_inicio: '10:00', hora_fim: '11:00'
      });
    expect(response.status).toBe(202);
    expect(response.body.payment_pending_review).toBe(true);
    expect(response.body).not.toHaveProperty('qr_code');
    expect(response.body).not.toHaveProperty('copia_cola');
    expect(provider).toHaveBeenCalledTimes(1);
    const row = await db.getAsync('SELECT status_pagamento,observacoes_cancelamento FROM Reservas WHERE id=?', [response.body.reserva_id]);
    expect(row.status_pagamento).toBe('Pendente');
    expect(row.observacoes_cancelamento).toBe('Cobranca pendente de conciliacao');
    expect((await db.getAsync('SELECT COUNT(*) AS count FROM Pagamentos')).count).toBe(0);
  } finally { provider.mockRestore(); }
});

it('reopens a direct Pix QR without a gateway and reports gateway outages for gateway bookings', async () => {
  const owner = await fixture.login(app, fixture.actors.owner);
  const noGateway = await fixture.auth(request(app).get('/api/public/tenant/arena-a/reserva-pix/1'), owner);
  expect(noGateway.status).toBe(200);
  expect(noGateway.body.manual_confirmation).toBe(true);
  expect(noGateway.body.copia_cola).toContain('BR.GOV.BCB.PIX');

  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-TOKEN' WHERE id=1");
  await db.runAsync("UPDATE Reservas SET pix_checkout_mode='mercado_pago' WHERE id=1");
  const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('fixture gateway unavailable'));
  try {
    const unavailable = await fixture.auth(request(app).get('/api/public/tenant/arena-a/reserva-pix/1'), owner);
    expect(unavailable.status).toBe(202);
    expect(unavailable.body.payment_pending_review).toBe(true);
    expect(unavailable.body).not.toHaveProperty('copia_cola');
    expect(unavailable.body).not.toHaveProperty('qr_code');
    // Recovery never creates a charge when no original intent exists.
    expect(provider).not.toHaveBeenCalled();
  } finally { provider.mockRestore(); }
});

it('validates guest contact data on the server', () => {
  expect(() => checkoutContact({ nome: 'A', telefone: 'abc' })).toThrow(/Nome e telefone/);
  expect(() => checkoutContact({ nome: 'Visitante', telefone: '11999999999', email: 'invalid' })).toThrow(/Contato inválido/);
  expect(() => checkoutContact({ nome: 'Visitante', telefone: '11999999999', cpf: '123' })).toThrow(/Contato inválido/);
  expect(checkoutContact({
    nome: ' Visitante Seguro ',
    telefone: '(11) 99999-9999',
    email: 'visitante@example.test',
    cpf: '123.456.789-01'
  })).toEqual({
    nome: 'Visitante Seguro',
    telefone: '(11) 99999-9999',
    email: 'visitante@example.test',
    cpf: '123.456.789-01'
  });
});

function bookThreeSlots(agent) {
  return agent.post(`${tenantPath}/agendar`).send({
    nome: 'Visitante Seguro', telefone: '11999999999', email: 'visitante@example.test',
    itens: [10, 11, 12].map(hour => ({
      quadra_id: 1, data_reserva: '2099-12-22', hora_inicio: `${hour}:00`, hora_fim: `${hour + 1}:00`,
    })),
  }).expect(201);
}

async function enableDynamicPix() {
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-ARENA-TOKEN', gateway_user_id='123' WHERE id=1");
  const provider = vi.fn().mockRejectedValue(new Error('Unexpected provider request'));
  provider.mockImplementationOnce(async (_url, options) => ({
    ok: true, status: 201, json: async () => pixProvider(options),
  }));
  vi.stubGlobal('fetch', provider);
  return provider;
}

function emvAmount(payload) {
  for (let offset = 0; offset < payload.length;) {
    const tag = payload.slice(offset, offset + 2);
    const length = Number(payload.slice(offset + 2, offset + 4));
    const start = offset + 4;
    if (tag === '54') return payload.slice(start, start + length);
    offset = start + length;
  }
  throw new Error('Valor ausente no campo 54 do QR Pix.');
}

async function reduceBalance(id) {
  await db.runAsync("INSERT INTO Pagamentos (reserva_id, valor, metodo) VALUES (?, 5000, 'Dinheiro')", [id]);
  await require('../src/services/paymentLedgerService').recompute(id);
}

it('cobra três horários por R$ 300, recupera o mesmo Pix e credita apenas uma confirmação de R$ 300', async () => {
  const provider = await enableDynamicPix();
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  expect(booked).toMatchObject({ valor_total: 300, gateway_ref: '991', manual_confirmation: false, copia_cola: 'fixture-pix' });
  expect(booked.qr_code).toMatch(/^data:image\/png;base64,/);
  expect(booked.reservas_ids).toHaveLength(3);
  const [first, second, third] = booked.reservas_ids;
  expect(provider).toHaveBeenCalledOnce();
  const [chargeUrl, charge] = provider.mock.calls[0];
  expect(chargeUrl).toBe('https://api.mercadopago.com/v1/payments');
  expect(charge.method).toBe('POST');
  expect(JSON.parse(charge.body).transaction_amount).toBe(300);
  expect(await db.getAsync('SELECT amount_cents, state FROM PaymentIntents WHERE gateway_ref=?', ['991']))
    .toEqual({ amount_cents: 30000, state: 'pending' });

  for (const id of [first, second]) {
    const { body: reopened } = await guest.get(`${tenantPath}/reserva-pix/${id}`).expect(200);
    expect(reopened).toMatchObject({ valor_total: 300, gateway_ref: '991', copia_cola: booked.copia_cola, qr_code: booked.qr_code });
  }
  expect(provider).toHaveBeenCalledOnce();

  const payment = { id: 991, status: 'approved', currency_id: 'BRL', collector_id: 123 };
  const respond = amount => provider.mockResolvedValueOnce({ ok: true, json: async () => ({ ...payment, transaction_amount: amount }) });
  respond(100);
  await fixture.signedWebhook(app, 991).expect(200);
  expect(await db.getAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', ['991'])).toBeUndefined();
  expect(await db.getAsync('SELECT COUNT(*) AS count FROM Pagamentos')).toEqual({ count: 0 });

  for (let notification = 0; notification < 2; notification++) {
    respond(300);
    await fixture.signedWebhook(app, 991).expect(200);
  }
  expect(await db.allAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', ['991']))
    .toEqual([{ amount_cents: 30000 }]);
  expect(await db.allAsync('SELECT reserva_id, amount_cents FROM PaymentAllocations WHERE gateway_ref=? ORDER BY reserva_id', ['991']))
    .toEqual([first, second, third].map(reserva_id => ({ reserva_id, amount_cents: 10000 })));
  expect(await db.getAsync('SELECT COUNT(*) AS count, SUM(valor) AS total FROM Pagamentos')).toEqual({ count: 3, total: 30000 });
  expect(await db.allAsync('SELECT status, status_pagamento FROM Reservas WHERE id IN (?, ?, ?) ORDER BY id', [first, second, third]))
    .toEqual([first, second, third].map(() => ({ status: 'Confirmada', status_pagamento: 'Pago' })));
  const { body: paid } = await guest.get(`${tenantPath}/reserva-pix/${second}`).expect(200);
  expect(paid).toMatchObject({ status: 'Confirmada', status_pagamento: 'Pago' });
  expect(paid).not.toHaveProperty('copia_cola');
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it('mantém o valor no Pix estático de três horários e protege o saldo após pagamento parcial', async () => {
  const provider = vi.fn().mockRejectedValue(new Error('Static Pix must not contact a provider'));
  vi.stubGlobal('fetch', provider);
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  const [first, second, third] = booked.reservas_ids;
  expect(booked).toMatchObject({ valor_total: 300, manual_confirmation: true });
  expect(emvAmount(booked.copia_cola)).toBe('300.00');

  const recovery = `${tenantPath}/reserva-pix/${second}`;
  const { body: reopened } = await guest.get(recovery).expect(200);
  expect(reopened).toMatchObject({ valor_total: 300, manual_confirmation: true, copia_cola: booked.copia_cola });
  expect(emvAmount(reopened.copia_cola)).toBe('300.00');

  await reduceBalance(first);
  const { body: stale } = await guest.get(recovery).expect(202);
  expect(stale.payment_pending_review).toBe(true);
  expect(stale).not.toHaveProperty('qr_code');
  expect(stale).not.toHaveProperty('copia_cola');

  await db.runAsync('UPDATE Reservas SET pix_copia_cola=NULL WHERE id IN (?, ?, ?)', [first, second, third]);
  const { body: legacy } = await guest.get(recovery).expect(200);
  expect(legacy).toMatchObject({ valor_total: 250, manual_confirmation: true });
  expect(emvAmount(legacy.copia_cola)).toBe('250.00');

  await db.runAsync("INSERT INTO Pagamentos (reserva_id, valor, metodo) VALUES (?, -1010, 'Estorno')", [first]);
  await require('../src/services/paymentLedgerService').recompute(first);
  await db.runAsync('UPDATE Reservas SET pix_copia_cola=NULL WHERE id IN (?, ?, ?)', [first, second, third]);
  const { body: afterRefund } = await guest.get(recovery).expect(200);
  expect(afterRefund.valor_total).toBe(260.1);
  expect(emvAmount(afterRefund.copia_cola)).toBe('260.10');
  expect(provider).not.toHaveBeenCalled();
});

it('não reexibe nem emite outro Pix dinâmico quando o saldo do grupo diminui', async () => {
  const provider = await enableDynamicPix();
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  const [first, second] = booked.reservas_ids;
  await reduceBalance(first);

  const { body: stale } = await guest.get(`${tenantPath}/reserva-pix/${second}`).expect(202);
  expect(stale.payment_pending_review).toBe(true);
  expect(stale).not.toHaveProperty('copia_cola');
  expect(stale).not.toHaveProperty('qr_code');

  await reduceBalance(first);
  expect(await db.getAsync('SELECT status_pagamento FROM Reservas WHERE id=?', [first])).toEqual({ status_pagamento: 'Pago' });
  const { body: partialGroup } = await guest.get(`${tenantPath}/reserva-pix/${first}`).expect(202);
  expect(partialGroup.payment_pending_review).toBe(true);
  expect(partialGroup).not.toHaveProperty('qr_code');
  const { body: status } = await guest.get(`${tenantPath}/status-reserva/${first}`).expect(200);
  expect(status.status_pagamento).toBe('Parcial');
  expect(provider).toHaveBeenCalledOnce();
  expect(await db.allAsync('SELECT amount_cents, state FROM PaymentIntents')).toEqual([{ amount_cents: 30000, state: 'pending' }]);
});

it('não reapresenta o Pix dinâmico vencido nem cria outro', async () => {
  const provider = await enableDynamicPix();
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  await db.runAsync('UPDATE PaymentIntents SET expires_at=? WHERE gateway_ref=?',
    [new Date(Date.now() - 60000).toISOString(), booked.gateway_ref]);

  const { body: expired } = await guest.get(`${tenantPath}/reserva-pix/${booked.reserva_id}`).expect(202);
  expect(expired.payment_pending_review).toBe(true);
  expect(expired).not.toHaveProperty('copia_cola');
  expect(expired).not.toHaveProperty('qr_code');
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it('remove o QR antigo da recuperação no painel quando o saldo cai', async () => {
  const provider = await enableDynamicPix();
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  const [first, second] = booked.reservas_ids;
  const url = `/api/pagamentos/gateway/pix/${second}`;
  const session = await fixture.login(app);
  const lookup = () => fixture.auth(request(app).get(url), session).expect(200);

  const { body: initial } = await lookup();
  expect(initial.pix).toMatchObject({ gateway_ref: booked.gateway_ref, copia_cola: booked.copia_cola });
  await reduceBalance(first);
  const { body: afterPayment } = await lookup();
  expect(afterPayment).toMatchObject({ pix: null, payment_pending_review: true });
  expect(afterPayment).not.toHaveProperty('copia_cola');
  expect(afterPayment).not.toHaveProperty('qr_code');
  expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

it('oculta o primeiro QR do painel quando o saldo cai durante a criação no provedor', async () => {
  await db.runAsync('UPDATE Reservas SET grupo_id=NULL WHERE id=1');
  const provider = await enableDynamicPix();
  provider.mockReset();
  let notifyCreation;
  let finishCreation;
  const creating = new Promise(resolve => { notifyCreation = resolve; });
  const responseReady = new Promise(resolve => { finishCreation = resolve; });
  provider.mockImplementationOnce(async (_url, options) => {
    notifyCreation();
    await responseReady;
    return { ok: true, status: 201, json: async () => pixProvider(options) };
  });
  const session = await fixture.login(app);
  const charge = fixture.auth(request(app).post('/api/pagamentos/gateway/cobranca'), session)
    .send({ reserva_id: 1, metodo: 'Pix', valor: 100 }).then(result => result);
  try {
    await Promise.race([creating, charge.then(result => { throw new Error(`A cobrança terminou antes do POST: ${result.status}`); })]);
    await reduceBalance(1);
  } finally {
    finishCreation();
  }

  const result = await charge;
  expect(result.status).toBe(409);
  expect(result.body.code).toBe('PIX_RECONCILIATION_PENDING');
  expect(result.body).not.toHaveProperty('copia_cola');
  expect(result.body).not.toHaveProperty('qr_code');
  expect(await db.getAsync('SELECT amount_cents, state FROM PaymentIntents')).toEqual({ amount_cents: 10000, state: 'pending' });
  expect(provider).toHaveBeenCalledOnce();
});

it('encaminha um Pix por chave com checksum inválido para revisão', async () => {
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  const invalid = booked.copia_cola.slice(0, -1) + (booked.copia_cola.endsWith('0') ? '1' : '0');
  for (const id of booked.reservas_ids) {
    await db.runAsync('UPDATE Reservas SET pix_copia_cola=? WHERE id=?', [invalid, id]);
  }

  const { body: review } = await guest.get(`${tenantPath}/reserva-pix/${booked.reserva_id}`).expect(202);
  expect(review.payment_pending_review).toBe(true);
  expect(review).not.toHaveProperty('copia_cola');
  expect(review).not.toHaveProperty('qr_code');
});

it.each(['Cancelada', 'Cancelamento pendente'])('exclui a reserva %s do saldo Pix e protege o acesso ao grupo', async status => {
  const guest = request.agent(app);
  const { body: booked } = await bookThreeSlots(guest);
  const [first, second] = booked.reservas_ids;
  const { grupo_id } = await db.getAsync('SELECT grupo_id FROM Reservas WHERE id=?', [first]);
  await db.runAsync('UPDATE Reservas SET grupo_id=?, valor_total=90000 WHERE id=3', [grupo_id]);
  await db.runAsync('UPDATE Reservas SET status=? WHERE id=?', [status, first]);

  const { body: review } = await guest.get(`${tenantPath}/reserva-pix/${second}`).expect(202);
  expect(review.payment_pending_review).toBe(true);
  expect(review).not.toHaveProperty('copia_cola');
  expect(review).not.toHaveProperty('qr_code');
  await guest.get(`${tenantPath}/reserva-pix/${first}`).expect(400);
  await guest.get(`${tenantPath}/reserva-pix/1`).expect(404);
  await guest.get('/api/public/tenant/arena-b/reserva-pix/3').expect(404);
});

it('rolls back the booking if its scoped guest capability cannot be persisted', async () => {
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-TOKEN' WHERE id=1");
  const before = {
    reservas: (await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count,
    clientes: (await db.getAsync('SELECT COUNT(*) AS count FROM Clientes')).count,
    contacts: (await db.getAsync('SELECT COUNT(*) AS count FROM BookingContacts')).count
  };
  await db.runAsync(`
    CREATE TRIGGER reject_guest_access
    BEFORE INSERT ON GuestAccess
    BEGIN
      SELECT RAISE(ABORT, 'guest access unavailable');
    END
  `);

  const response = await request(app)
    .post('/api/public/tenant/arena-a/agendar')
    .send({
      nome: 'Visitante Seguro',
      telefone: '11999999999',
      quadra_id: 1,
      data_reserva: '2099-12-22',
      hora_inicio: '10:00',
      hora_fim: '11:00'
    });

  expect(response.status).toBe(500);
  expect(response.headers['set-cookie']).toBeUndefined();
  expect((await db.getAsync('SELECT COUNT(*) AS count FROM Reservas')).count).toBe(before.reservas);
  expect((await db.getAsync('SELECT COUNT(*) AS count FROM Clientes')).count).toBe(before.clientes);
  expect((await db.getAsync('SELECT COUNT(*) AS count FROM BookingContacts')).count).toBe(before.contacts);
});
