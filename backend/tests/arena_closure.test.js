const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db, auth, actors, PASSWORD } = fixture;
const app = require('../src/app');
const dates = require('../src/utils/dateUtils');
const closing = require('../src/services/arenaClosureService');
const ledger = require('../src/services/paymentLedgerService');

const path = '/api/arenas/encerramento';
const today = '2030-01-12';
const expiry = '2030-01-22';
let owner, clock;
const inspect = (session = owner, date) => auth(request(app).get(path), session).query(date ? { corte: date } : {});
const confirm = (preview, body = {}, session = owner) => auth(request(app).post(path), session)
  .send({ senha_atual: PASSWORD, corte: preview.corte, revisao: preview.revisao, ...body });
const reservation = id => db.getAsync('SELECT status,status_pagamento FROM Reservas WHERE id=?', [id]);

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
  await db.runAsync("UPDATE Arenas SET plano_id=1,trial_expira_em=?,gateway_access_token='FIXTURE-ARENA',gateway_user_id='123',gateway_device_id='TERMINAL' WHERE id=1", [expiry]);
  await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1)');
  clock = vi.spyOn(dates, 'getTodayString').mockReturnValue(today);
  owner = await fixture.login(app);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(fixture.close);

it('ENC-01 restringe a ação ao titular verificado e valida a credencial e a sessão', async () => {
  await db.runAsync("UPDATE Usuarios SET perfil='Administrador' WHERE id=6");
  for (const actor of [actors.manager, actors.receptionist, actors.otherAdmin, actors.owner]) {
    await inspect(await fixture.login(app, actor)).expect(403);
  }
  const { body } = await inspect().expect(200);
  await confirm(body, { senha_atual: 'senha errada' }).expect(403);
  await request(app).post(path).set('Cookie', owner.cookie).send({ senha_atual: PASSWORD }).expect(403);
  await request(app).get(path).expect(401);
  expect(await closing.find(1)).toBeUndefined();
  const master = await fixture.login(app, actors.master);
  await auth(request(app).post('/api/saas/arenas/2/titular-verificado'), master)
    .send({ usuario_id: actors.otherAdmin, senha_atual: PASSWORD }).expect(200);
  await inspect(await fixture.login(app, actors.otherAdmin)).expect(200);
});

it('ENC-02 e ENC-09 revalidam a prévia e guardam uma solicitação sob confirmações concorrentes', async () => {
  const previous = (await inspect().expect(200)).body;
  expect(await closing.find(1)).toBeUndefined();
  await db.runAsync("UPDATE Reservas SET status='Cancelada' WHERE id=2");
  await confirm(previous).expect(409);
  const latest = (await inspect().expect(200)).body;
  const results = await Promise.all([confirm(latest), confirm(latest)]);
  expect(results.map(result => result.status)).toEqual([200, 200]);
  expect(new Set(results.map(result => result.body.solicitado_em)).size).toBe(1);
  expect(await db.getAsync('SELECT COUNT(*) AS count FROM ArenaClosures')).toEqual({ count: 1 });
  expect(await reservation(3)).toMatchObject({ status: 'Pendente' });
  await inspect(await fixture.login(app, actors.otherAdmin)).expect(403);
});

it.each([['mensal','2030-02-12'],['anual','2031-01-12'],['trial', expiry],['vencido', today]])('ENC-03 mantém a data padrão para %s', async (scenario, cutoff) => {
  if (scenario !== 'trial') await db.runAsync('UPDATE Arenas SET trial_expira_em=NULL WHERE id=1');
  if (['mensal', 'anual'].includes(scenario)) await db.runAsync(`INSERT INTO FaturasSaaS
    (tenant_id,plano_id,valor,ciclo,data_vencimento,periodo_fim,status) VALUES (1,1,4999,?,?,?,'Paga')`, [scenario,today,cutoff]);
  const { body } = await inspect().expect(200);
  expect(body.corte).toBe(cutoff);
  if (cutoff !== today) {
    const earlier = (await inspect(owner, today).expect(200)).body;
    await confirm(earlier).expect(400);
  }
  await confirm(body).expect(200);
  await require('../src/jobs/cronSaaS').gerarFaturasVencidas(cutoff);
  expect(await db.getAsync("SELECT COUNT(*) AS count FROM FaturasSaaS WHERE tenant_id=1 AND status='Pendente'")).toEqual({ count: 0 });
});

it('ENC-04 corta novas operações sem cancelar reserva anterior ao corte', async () => {
  await db.runAsync("UPDATE Reservas SET data_reserva='2030-01-15' WHERE id=1");
  const { body } = await inspect().expect(200);
  await confirm(body).expect(200);
  await request(app).get('/api/public/tenant/arena-a').expect(403);
  await request(app).post('/api/public/tenant/arena-a/agendar').send({}).expect(403);
  await auth(request(app).post('/api/reservas'), owner).send({}).expect(403);
  await expect(require('../src/services/paymentIntentService').withIntent('Pix', 1, 5000, 1, vi.fn())).rejects.toMatchObject({ status: 403 });
  expect(await reservation(1)).toMatchObject({ status: 'Pendente' });
  expect(await reservation(2)).toMatchObject({ status: 'Cancelada' });
});

it('ENC-05 processa o grupo com saldo manual e avisa uma vez', async () => {
  await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES (1,2500,'Dinheiro')");
  const send = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue('enviado');
  const { body } = await inspect().expect(200);
  expect(body.reservas[0]).toMatchObject({ classificacao: 'revisão manual', saldo_centavos: 2500 });
  await confirm(body).expect(200);
  expect(await reservation(1)).toMatchObject({ status: 'Cancelamento pendente' });
  const refund = proof => auth(request(app).post(`${path}/reservas/1/estorno`), owner).send({ senha_atual: PASSWORD, comprovante: proof });
  await refund('x').expect(400);
  await refund('RECIBO-1234').expect(200);
  await refund('RECIBO-1234').expect(409);
  await closing.processClosures(1);
  await closing.processClosures(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await reservation(1)).toMatchObject({ status: 'Cancelada' });
});

it('ENC-06 conserva a conciliação no corte e devolve um Pix tardio com a mesma chave após falha', async () => {
  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo) VALUES (1,'991',10000,'Pendente','Pix')");
  const { body } = await inspect(owner, today).expect(200);
  await confirm(body, { confirmar_antecipacao: true }).expect(200);
  await closing.processClosures(1);
  expect((await closing.find(1)).finalizado_em).toBeNull();
  expect((await db.getAsync('SELECT gateway_access_token FROM Arenas WHERE id=1')).gateway_access_token).toBeTruthy();
  await ledger.settle('991');
  await ledger.settle('991');
  const provider = vi.fn().mockRejectedValueOnce(new Error('sem resposta')).mockResolvedValueOnce({
    ok: true, json: async () => ({ id: 'refund-1', status: 'approved', payment_id: 991, amount: 100 }),
  });
  vi.stubGlobal('fetch', provider);
  await closing.processClosures(1);
  expect((await closing.find(1)).finalizado_em).toBeNull();
  await closing.processClosures(1);
  await closing.processClosures(1);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(provider.mock.calls[0][1].headers['X-Idempotency-Key']).toBe(provider.mock.calls[1][1].headers['X-Idempotency-Key']);
  expect(await reservation(1)).toMatchObject({ status: 'Cancelada' });
  expect((await closing.find(1)).finalizado_em).toBeTruthy();
});

it('ENC-07 e ENC-08 aplicam o corte antes do job e preservam somente o histórico autorizado', async () => {
  const staff = await fixture.login(app, actors.manager);
  const other = await fixture.login(app, actors.otherAdmin);
  await db.runAsync("INSERT INTO OAuthStates(state,tenant_id,usuario_id,expira_em) VALUES ('fixture-state',1,1,9999999999999)");
  const { body } = await inspect().expect(200);
  await confirm(body).expect(200);
  await auth(request(app).get(`/api/reservas/grade?data=${today}`), owner).expect(200);
  clock.mockReturnValue(expiry);
  await auth(request(app).get(`/api/reservas/grade?data=${expiry}`), owner).expect(403);
  await auth(request(app).get('/api/tenant/assinatura/faturas'), owner).expect(200);
  const history = await auth(request(app).get(`${path}/historico`), owner).expect(200);
  expect(JSON.parse(history.text).reservas.map(({ id }) => id)).toEqual([1,2]);
  await closing.processClosures(1);
  expect(await db.getAsync('SELECT chave_pix,gateway_device_id,gateway_user_id,gateway_access_token FROM Arenas WHERE id=1'))
    .toEqual({ chave_pix: null, gateway_device_id: null, gateway_user_id: null, gateway_access_token: null });
  expect(await db.getAsync('SELECT 1 FROM OAuthStates WHERE tenant_id=1')).toBeUndefined();
  await auth(request(app).get('/api/auth/me'), staff).expect(401);
  await request(app).post('/api/auth/login').send({ email: 'u6@example.test', senha: PASSWORD }).expect(403);
  await auth(request(app).get('/api/auth/me'), other).expect(200);
});

it('ENC-05 e ENC-06 preservam o saldo de um grupo online que cruza o corte', async () => {
  await db.runAsync("UPDATE Reservas SET data_reserva='2030-01-15' WHERE id=1");
  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo) VALUES (1,'992',20000,'Pendente','Pix')");
  await ledger.settle('992');
  const { body } = await inspect().expect(200);
  await confirm(body).expect(200);
  const provider = vi.fn().mockRejectedValue(new Error('Nenhum estorno integral esperado'));
  vi.stubGlobal('fetch', provider);
  clock.mockReturnValue(expiry);
  await closing.processClosures(1);
  expect(provider).not.toHaveBeenCalled();
  expect(await reservation(1)).toEqual({ status: 'Confirmada', status_pagamento: 'Pago' });
  expect(await reservation(2)).toMatchObject({ status: 'Cancelamento pendente' });
  expect((await closing.find(1)).finalizado_em).toBeNull();
  expect((await inspect().expect(200)).body.reservas[0].classificacao).toBe('estorno parcial em revisão');
  await ledger.reverse('992', 10000);
  await closing.processClosures(1);
  expect(await reservation(1)).toEqual({ status: 'Confirmada', status_pagamento: 'Pago' });
  expect(await reservation(2)).toMatchObject({ status: 'Cancelada' });
  expect((await closing.find(1)).finalizado_em).toBeTruthy();
});
