const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db, actors, auth } = fixture;
const sendEmail = vi.spyOn(require('../src/services/emailService'), 'sendEmail');
const app = require('../src/app');

beforeAll(fixture.initialize);
beforeEach(async () => {
  sendEmail.mockReset().mockResolvedValue(true);
  await fixture.seed();
});
afterAll(fixture.close);

describe('Integration Tests — Welcome Flow and Secure Activation', () => {

  it('SaaS Master: Deve criar uma nova arena e gerar o token de ativação (boas-vindas)', async () => {
    const session = await fixture.login(app, actors.master);
    
    const res = await auth(request(app).post('/api/saas/arenas'), session)
      .send({
        nome: 'Arena Teste Ativacao',
        email: 'contato@arenateste.com',
        senha: 'senhaProvisoria123' // Is ignored by controller, random used instead
      });

    expect(res.statusCode).toBe(201);
    expect(res.body).toHaveProperty('message', 'Arena cadastrada com sucesso.');

    // Verifica no banco se o challenge de activation foi inserido para o novo administrador
    const user = await db.getAsync('SELECT id, activation_pending FROM Usuarios WHERE email = ?', ['contato@arenateste.com']);
    expect(user).toBeDefined();
    expect(user.activation_pending).toBe(1);

    const challenge = await db.getAsync('SELECT * FROM RecoveryChallenges WHERE usuario_id=? AND purpose=? AND used=0', [user.id, 'activation']);
    expect(challenge).not.toBeNull();
    expect(challenge.token_hash).toBeDefined();
  });

  it('Arena Admin: Deve criar um novo funcionário e gerar o token de ativação', async () => {
    const session = await fixture.login(app, actors.admin);

    const res = await auth(request(app).post('/api/usuarios'), session)
      .send({
        nome: 'Operador Novo',
        email: 'novo_operador@arena.com',
        senha: 'senhaDigitadaNoForm123', // ignored
        perfil: 'Recepcionista'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ message: 'Usuário criado com sucesso.', email_enviado: true, convite_status: 'aceito' });

    // Verifica no banco se o token de ativação foi inserido para o funcionário
    const user = await db.getAsync('SELECT id, activation_pending FROM Usuarios WHERE email = ?', ['novo_operador@arena.com']);
    expect(user).toBeDefined();
    expect(user.activation_pending).toBe(1);

    const challenge = await db.getAsync('SELECT * FROM RecoveryChallenges WHERE usuario_id=? AND purpose=? AND used=0', [user.id, 'activation']);
    expect(challenge).not.toBeNull();
    expect(challenge.token_hash).toBeDefined();
  });

  it('mantém a conta criada sem confirmar envio quando o SMTP recusa', async () => {
    sendEmail.mockResolvedValueOnce(false);
    const session = await fixture.login(app, actors.admin);
    const detail = { nome: 'Equipe SMTP QA', email: 'equipe-smtp@example.test', perfil: 'Recepcionista' };
    const res = await auth(request(app).post('/api/usuarios'), session).send(detail);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email_enviado: false, convite_status: 'falhou' });
    expect(await db.getAsync('SELECT tenant_id, activation_pending FROM Usuarios WHERE id=?', [res.body.id]))
      .toEqual({ tenant_id: 1, activation_pending: 1 });
    const oldCode = new URL(sendEmail.mock.calls.at(-1)[2].split(' ').at(-1)).searchParams.get('token');
    const duplicated = await auth(request(app).post('/api/usuarios'), session).send(detail);
    expect(duplicated.status).toBe(400);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((await request(app).post('/api/auth/forgot-password').send({ email: detail.email })).status).toBe(200);
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(2));
    const newCode = new URL(sendEmail.mock.calls.at(-1)[2].split(' ').at(-1)).searchParams.get('token');
    const confirm = token => request(app).post('/api/auth/reset-password').send({ token, novaSenha: 'NovaSenhaEquipe#123' });
    expect((await confirm(oldCode)).status).toBe(400);
    expect((await confirm(newCode)).status).toBe(200);
    expect((await confirm(newCode)).status).toBe(400);
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM Usuarios WHERE email=?', [detail.email])).toEqual({ total: 1 });
  });

  it('distingue uma resposta incerta do SMTP de um envio aceito', async () => {
    sendEmail.mockResolvedValueOnce('incerto');
    const session = await fixture.login(app, actors.admin);
    const res = await auth(request(app).post('/api/usuarios'), session)
      .send({ nome: 'Equipe incerta', email: 'incerto@example.test', perfil: 'Recepcionista' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email_enviado: false, convite_status: 'incerto' });
  });

  it('responde sem esperar indefinidamente e registra o resultado quando o SMTP termina', async () => {
    let finish;
    sendEmail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const session = await fixture.login(app, actors.admin);
    const res = await auth(request(app).post('/api/usuarios'), session)
      .send({ nome: 'Equipe aguarda', email: 'aguarda@example.test', perfil: 'Recepcionista' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email_enviado: false, convite_status: 'enviando' });
    try {
      expect((await request(app).post('/api/auth/forgot-password').send({ email: 'aguarda@example.test' })).status).toBe(200);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    } finally {
      finish('enviado');
    }
    await vi.waitFor(async () => {
      expect(await db.getAsync('SELECT resultado_envio FROM ConvitesAtivacao WHERE usuario_id=?', [res.body.id]))
        .toEqual({ resultado_envio: 'aceito' });
    });
  });

  it('Deve ativar a conta com sucesso consumindo o token', async () => {
    // Generate activation challenge for a new user
    await db.runAsync("INSERT INTO Usuarios (tenant_id, nome, email, senha_hash, perfil, ativo, activation_pending) VALUES (1, 'Pending', 'pending@arena.com', '...', 'Cliente', 1, 1)");
    const user = await db.getAsync("SELECT id FROM Usuarios WHERE email='pending@arena.com'");
    
    const { createChallenge } = require('../src/services/recoveryService');
    const token = await createChallenge(user.id, 'activation');

    const res = await request(app).post('/api/auth/reset-password').send({ token, novaSenha: 'NovaSenha#123', purpose: 'activation' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('message', 'Senha redefinida. Faca login novamente.');

    // Verify user is activated
    const activatedUser = await db.getAsync('SELECT activation_pending FROM Usuarios WHERE id=?', [user.id]);
    expect(activatedUser.activation_pending).toBe(0);

    const challengeAfter = await db.getAsync('SELECT used FROM RecoveryChallenges WHERE usuario_id=? AND purpose=?', [user.id, 'activation']);
    expect(challengeAfter.used).toBe(1);
  });
});
