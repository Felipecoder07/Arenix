const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const app = require('../src/app');
const mail = require('../src/services/emailService');

const { db, auth, actors } = fixture;
const arena = { nome: 'Arena Convidada', email: 'convite@example.test', plano_id: 1 };

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM ConvitesAtivacao');
  await db.runAsync('DELETE FROM ResponsaveisCadastroArena');
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
  await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES ('trial_ativo','1'),('dias_trial','14')");
  vi.spyOn(mail, 'sendEmail').mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());
afterAll(fixture.close);

async function createArena(master) {
  const response = await auth(request(app).post('/api/saas/arenas'), master).send(arena);
  expect(response.status).toBe(201);
  return response.body.id;
}

async function activationDetails(master, id) {
  const response = await auth(request(app).get(`/api/saas/arenas/${id}`), master);
  expect(response.status).toBe(200);
  return response.body.ativacao_responsavel;
}

function resend(master, id) {
  return auth(request(app).post(`/api/saas/arenas/${id}/convite/reenvio`), master);
}

it('permite recuperar um envio falho sem duplicar arena ou usuário e atualiza o estado após ativar', async () => {
  const master = await fixture.login(app, actors.master);
  const id = await createArena(master);
  expect(await activationDetails(master, id)).toMatchObject({
    status: 'pendente', resultado_envio: 'aceito', ultimo_envio_em: expect.any(Number), pode_reenviar: true,
  });

  mail.sendEmail.mockResolvedValueOnce(false);
  expect((await resend(master, id)).status).toBe(503);
  expect(await activationDetails(master, id)).toMatchObject({
    status: 'pendente', resultado_envio: 'falhou', ultimo_envio_em: expect.any(Number), pode_reenviar: true,
  });

  expect((await resend(master, id)).status).toBe(200);
  expect(await activationDetails(master, id)).toMatchObject({
    status: 'pendente', resultado_envio: 'aceito', ultimo_envio_em: expect.any(Number), pode_reenviar: true,
  });
  expect(mail.sendEmail).toHaveBeenCalledTimes(3);
  const [recipient, , message] = mail.sendEmail.mock.lastCall;
  expect(recipient).toBe(arena.email);
  const link = message.match(/https?:\/\/[^\s<>]+\/redefinir-senha\?token=[^\s<>]+/)?.[0];
  expect(link).toBeDefined();

  const token = new URL(link).searchParams.get('token');
  const novaSenha = 'NovaSenhaSegura#123';
  const activation = await request(app).post('/api/auth/reset-password').send({ token, novaSenha });
  expect(activation.status).toBe(200);
  expect(await activationDetails(master, id)).toMatchObject({ status: 'ativado', pode_reenviar: false });
  expect(await db.getAsync('SELECT count(*) as total FROM Arenas WHERE email = ?', [arena.email])).toEqual({ total: 1 });
  expect(await db.getAsync('SELECT count(*) as total FROM Usuarios WHERE email = ?', [arena.email])).toEqual({ total: 1 });
});

it('retorna conflito quando já há um reenvio em curso para a mesma arena', async () => {
  const master = await fixture.login(app, actors.master);
  const otherSession = await fixture.login(app, actors.master);
  const id = await createArena(master);
  let startDelivery;
  let completeDelivery;
  const deliveryStarted = new Promise(resolve => { startDelivery = resolve; });
  const deliver = new Promise(resolve => { completeDelivery = resolve; });
  mail.sendEmail.mockImplementationOnce(() => {
    startDelivery();
    return deliver;
  });

  const first = resend(master, id).then(response => response);
  try {
    const outcome = await Promise.race([deliveryStarted.then(() => 'sending'), first.then(response => response.status)]);
    expect(outcome).toBe('sending');
    expect(await activationDetails(master, id)).toMatchObject({
      status: 'pendente', resultado_envio: 'enviando', pode_reenviar: false,
    });
    expect((await resend(otherSession, id)).status).toBe(409);
    expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  } finally {
    completeDelivery(true);
    await first;
  }
  expect((await first).status).toBe(200);
});

it('indica estado desconhecido quando uma arena legada tem mais de um administrador elegível', async () => {
  const master = await fixture.login(app, actors.master);
  await db.runAsync("UPDATE Usuarios SET perfil = 'Administrador' WHERE id = ?", [actors.manager]);

  expect(await activationDetails(master, 1)).toEqual({
    status: 'desconhecido', resultado_envio: null, ultimo_envio_em: null, pode_reenviar: false,
  });
  expect((await resend(master, 1)).status).toBe(409);
  expect(mail.sendEmail).not.toHaveBeenCalled();
});

it('mostra envio interrompido como incerto e permite novo convite sob ação do Master', async () => {
  const master = await fixture.login(app, actors.master);
  const id = await createArena(master);
  const interruptedAt = Date.now() - 60 * 60 * 1000;
  await db.runAsync("UPDATE ConvitesAtivacao SET resultado_envio = 'enviando', ultimo_envio_em = ? WHERE arena_id = ?", [interruptedAt, id]);

  expect(await activationDetails(master, id)).toEqual({
    status: 'pendente', resultado_envio: 'incerto', ultimo_envio_em: interruptedAt, pode_reenviar: true,
  });
  expect(mail.sendEmail).toHaveBeenCalledTimes(1);
  expect((await resend(master, id)).status).toBe(200);
  expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  expect(await activationDetails(master, id)).toMatchObject({ resultado_envio: 'aceito' });
});
