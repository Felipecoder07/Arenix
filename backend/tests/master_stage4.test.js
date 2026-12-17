const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db, auth, actors } = fixture;
const app = require('../src/app');
const service = require('../src/services/comunicadoService');
const mail = require('../src/services/emailService');
beforeAll(fixture.initialize);
beforeEach(async () => {
  await fixture.seed();
  await db.runAsync('DELETE FROM ComunicadoEntregas');
  await db.runAsync('DELETE FROM ComunicadosSaaS');
  vi.spyOn(mail,'sendEmail').mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());
afterAll(fixture.close);
const future = () => new Date(Date.now()+3600000).toISOString();
async function create(channel='email') {
  return service.criar({message:'Aviso <teste>', audience:'1', channel, scheduledAt:future()});
}
async function due(id) { await db.runAsync("UPDATE ComunicadosSaaS SET agendado_em=datetime('now','-1 minute') WHERE id=?",[id]); }

it('agenda pela API sem enviar e publica alerta somente no horário', async () => {
  const master = await fixture.login(app,actors.master);
  const response = await auth(request(app).post('/api/saas/comunicados'),master).send({message:'Aviso',audience:'1',channel:'alerta',scheduledAt:future()});
  expect(response.status).toBe(200);
  const admin = await fixture.login(app,actors.admin);
  await service.processar();
  expect((await auth(request(app).get('/api/auth/comunicados/ativos'),admin)).body).toEqual([]);
  await due(response.body.id);
  await service.processar();
  expect((await auth(request(app).get('/api/auth/comunicados/ativos'),admin)).body).toHaveLength(1);
  expect(mail.sendEmail).not.toHaveBeenCalled();
});

it('e-mail agendado não envia cedo e execuções concorrentes não duplicam destinatários', async () => {
  const {id} = await create();
  await service.processar();
  expect(mail.sendEmail).not.toHaveBeenCalled();
  await due(id);
  await Promise.all([service.processar(),service.processar()]);
  await service.processar();
  expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  expect(new Set(mail.sendEmail.mock.calls.map(c=>c[0])).size).toBe(2);
  expect(mail.sendEmail.mock.calls[0][2]).toContain('&lt;teste&gt;');
});

it.each(['cancelado','expirado'])('não envia comunicado %s após reinício/processamento atrasado', async state => {
  const {id} = await create();
  await due(id);
  await db.runAsync(state==='cancelado' ? 'UPDATE ComunicadosSaaS SET ativo=0 WHERE id=?' : "UPDATE ComunicadosSaaS SET expira_em=datetime('now','-1 minute') WHERE id=?",[id]);
  await service.processar();
  expect(mail.sendEmail).not.toHaveBeenCalled();
});

it('registra falhas e não reenvia automaticamente entregas incertas', async () => {
  const {id} = await create();
  await due(id);
  mail.sendEmail.mockResolvedValue(false);
  await service.processar();
  await db.runAsync("UPDATE ComunicadoEntregas SET estado='enviando' WHERE comunicado_id=? AND email='u1@example.test'",[id]);
  await service.processar();
  expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  const master = await fixture.login(app,actors.master);
  const response = await auth(request(app).get('/api/saas/comunicados'),master);
  expect(response.body[0]).toMatchObject({failedDeliveries:1,uncertainDeliveries:1});
});

it('reenvia apenas ao destinatário que teve falha confirmada e preserva o histórico', async () => {
  const master = await fixture.login(app, actors.master);
  const manager = await fixture.login(app, actors.manager);
  const { id } = await service.criar({ message: 'Aviso de produção', audience: 'all', channel: 'email', scheduledAt: future() });
  await due(id);
  mail.sendEmail.mockImplementation(async email => {
    if (email === `u${actors.manager}@example.test`) return 'falhou';
    if (email === `u${actors.otherManager}@example.test`) throw new Error('SMTP sem confirmação');
    return 'enviado';
  });
  await service.processar();
  const history = `/api/saas/comunicados/${id}/entregas`;
  const retry = `/api/saas/comunicados/${id}/reenvio`;
  const failed = `u${actors.manager}@example.test`;
  const uncertain = `u${actors.otherManager}@example.test`;
  const accepted = `u${actors.admin}@example.test`;
  const getDeliveries = async () => (await auth(request(app).get(history), master).expect(200)).body.entregas;
  const byEmail = (deliveries, email) => deliveries.find(delivery => delivery.email === email);

  await auth(request(app).get(history), manager).expect(403);
  await auth(request(app).post(retry), manager).send({ email: failed }).expect(403);
  const deliveries = await getDeliveries();
  expect(byEmail(deliveries, failed)).toMatchObject({ estado: 'falhou', pode_reenviar: true,
    ultima_tentativa_em: expect.any(Number), tentativas: [{ em: expect.any(Number), estado: 'falhou' }] });
  expect(byEmail(deliveries, uncertain)).toMatchObject({ estado: 'incerto', pode_reenviar: false,
    tentativas: [{ em: expect.any(Number), estado: 'incerto' }] });
  expect(byEmail(deliveries, accepted)).toMatchObject({ estado: 'enviado', pode_reenviar: false });
  await auth(request(app).post(retry), master).send({ email: uncertain }).expect(409);
  await auth(request(app).post(retry), master).send({ email: accepted }).expect(409);

  mail.sendEmail.mockClear().mockResolvedValue('enviado');
  await auth(request(app).post(retry), master).send({ email: failed }).expect(202);
  await auth(request(app).post(retry), master).send({ email: failed }).expect(409);
  expect(mail.sendEmail).not.toHaveBeenCalled();
  await Promise.all([service.processar(), service.processar()]);
  expect(mail.sendEmail).toHaveBeenCalledTimes(1);
  expect(mail.sendEmail.mock.calls[0][0]).toBe(failed);
  const retried = byEmail(await getDeliveries(), failed);
  expect(retried).toMatchObject({ estado: 'enviado', pode_reenviar: false,
    tentativas: [{ estado: 'enviado' }, { estado: 'falhou' }] });
});

it.each(['cancelado', 'expirado'])('impede reenvio de comunicado %s mesmo após falha confirmada', async state => {
  const master = await fixture.login(app, actors.master);
  const { id } = await create();
  await due(id);
  mail.sendEmail.mockResolvedValue('falhou');
  await service.processar();
  mail.sendEmail.mockClear();
  if (state === 'cancelado') {
    await auth(request(app).delete(`/api/saas/comunicados/${id}`), master).expect(200);
  } else {
    await db.runAsync("UPDATE ComunicadosSaaS SET expira_em = datetime('now', '-1 minute') WHERE id = ?", [id]);
  }

  const response = await auth(request(app).get(`/api/saas/comunicados/${id}/entregas`), master).expect(200);
  expect(response.body.entregas).toHaveLength(2);
  expect(response.body.entregas[0]).toMatchObject({ estado: 'falhou', pode_reenviar: false });
  await auth(request(app).post(`/api/saas/comunicados/${id}/reenvio`), master)
    .send({ email: response.body.entregas[0].email }).expect(409);
  await service.processar();
  expect(mail.sendEmail).not.toHaveBeenCalled();
});

it.each(['inválido','2020-01-01T00:00:00Z','2099-01-01T10:00'])('recusa agendamento inválido %s',async scheduledAt => {
  await expect(service.criar({message:'Oi',audience:'all',channel:'email',scheduledAt})).rejects.toMatchObject({status:400});
  expect(await db.allAsync('SELECT id FROM ComunicadosSaaS')).toHaveLength(0);
});

it('recusa expiração anterior ao envio',async () => {
  await expect(service.criar({message:'Oi',audience:'all',channel:'email',scheduledAt:future(),expiresAt:new Date().toISOString()})).rejects.toMatchObject({status:400});
});

it('histórico retorna somente os registros do usuário solicitado', async () => {
  const master = await fixture.login(app,actors.master);
  await db.runAsync("INSERT INTO LogsAuditoria(usuario_id,evento,detalhes) VALUES (1,'Acesso fixture','alvo'),(4,'Acesso fixture','outro')");
  const response = await auth(request(app).get('/api/saas/usuarios/1/acessos'),master);
  expect(response.status).toBe(200);
  expect(response.body.some(r=>r.detalhes==='alvo')).toBe(true);
  expect(response.body.some(r=>r.detalhes==='outro')).toBe(false);
});

it('desativa o usuário de forma idempotente e mantém as sessões antigas revogadas após reativação', async () => {
  const master = await fixture.login(app, actors.master);
  const firstSession = await fixture.login(app, actors.admin);
  const secondSession = await fixture.login(app, actors.admin);
  const sessions = [firstSession, secondSession];
  const endpoint = `/api/saas/usuarios/${actors.admin}/status`;

  for (const session of sessions) {
    expect((await auth(request(app).get('/api/auth/me'), session)).status).toBe(200);
  }
  for (const ativo of [0, 0, 1]) {
    const response = await auth(request(app).patch(endpoint), master).send({ ativo });
    expect(response.status).toBe(200);
    expect(response.body.ativo).toBe(ativo);
    expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id = ?', [actors.admin])).toEqual({ ativo });
    for (const session of sessions) {
      expect((await auth(request(app).get('/api/auth/me'), session)).status).toBe(401);
    }
  }

  const newSession = await fixture.login(app, actors.admin);
  expect((await auth(request(app).get('/api/auth/me'), newSession)).status).toBe(200);
});

it('o gestor não pode alterar o status de um usuário pelas rotas Master', async () => {
  const manager = await fixture.login(app, actors.manager);
  const endpoint = `/api/saas/usuarios/${actors.receptionist}/status`;
  const response = await auth(request(app).patch(endpoint), manager).send({ ativo: 0 });

  expect(response.status).toBe(403);
  expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id = ?', [actors.receptionist])).toEqual({ ativo: 1 });
});

it('protege a conta Master contra alteração de status', async () => {
  const master = await fixture.login(app, actors.master);
  const endpoint = `/api/saas/usuarios/${actors.master}/status`;
  const response = await auth(request(app).patch(endpoint), master).send({ ativo: 0 });

  expect(response.status).toBe(403);
  expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id = ?', [actors.master])).toEqual({ ativo: 1 });
  expect((await auth(request(app).get('/api/auth/me'), master)).status).toBe(200);
});

it.each([{}, { ativo: 2 }])('recusa estado de usuário inválido sem mudar a conta: %j', async payload => {
  const master = await fixture.login(app, actors.master);
  const endpoint = `/api/saas/usuarios/${actors.admin}/status`;
  const response = await auth(request(app).patch(endpoint), master).send(payload);

  expect(response.status).toBe(400);
  expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id = ?', [actors.admin])).toEqual({ ativo: 1 });
});

it('informa que revogou sessões mesmo quando o SMTP falha', async () => {
  const master = await fixture.login(app,actors.master);
  const session = await fixture.login(app, actors.admin);
  mail.sendEmail.mockResolvedValue(false);
  const response = await auth(request(app).post(`/api/saas/usuarios/${actors.admin}/reset-senha`), master);

  expect(response.status).toBe(503);
  expect(response.body).toMatchObject({ error: expect.any(String), sessoes_revogadas: true, email_enviado: false });
  expect((await auth(request(app).get('/api/auth/me'), session)).status).toBe(401);
});

it('confirma o envio e aceita apenas o link de recuperação mais recente', async () => {
  const master = await fixture.login(app, actors.master);
  const session = await fixture.login(app, actors.admin);
  const endpoint = `/api/saas/usuarios/${actors.admin}/reset-senha`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await auth(request(app).post(endpoint), master);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ sessoes_revogadas: true, email_enviado: true });
  }
  expect((await auth(request(app).get('/api/auth/me'), session)).status).toBe(401);

  expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  const tokens = mail.sendEmail.mock.calls.map(([recipient, , message]) => {
    expect(recipient).toBe(`u${actors.admin}@example.test`);
    const link = message.match(/https?:\/\/[^\s<>]+\/redefinir-senha\?token=[^\s<>]+/)?.[0];
    expect(link).toBeDefined();
    return new URL(link).searchParams.get('token');
  });
  expect(tokens[0]).not.toBe(tokens[1]);

  const novaSenha = 'NovaSenhaSegura#123';
  const older = await request(app).post('/api/auth/reset-password').send({ token: tokens[0], novaSenha });
  const latest = await request(app).post('/api/auth/reset-password').send({ token: tokens[1], novaSenha });
  const replay = await request(app).post('/api/auth/reset-password').send({ token: tokens[1], novaSenha });
  expect(older.status).toBe(400);
  expect(latest.status).toBe(200);
  expect(replay.status).toBe(400);
});
