const request = require('supertest');
const app = require('../src/app');
const mail = require('../src/services/emailService');
const fixture = require('./helpers/securityFixture.cjs');

const { db, auth, actors, PASSWORD } = fixture;
const terms = 'https://legal.example.test/termos';
const privacy = 'https://legal.example.test/privacidade';
let basic;

beforeAll(async () => {
  await fixture.initialize();
  await fixture.seed();
  basic = await db.getAsync("SELECT id, valor_mensal, valor_anual FROM PlanosSaaS WHERE nome='Basic'");
  await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES ('trial_ativo', '0')");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(fixture.close);

function setEnvironment({ mode = 'production', flag, termsUrl, privacyUrl } = {}) {
  vi.stubEnv('NODE_ENV', mode);
  vi.stubEnv('ENABLE_PUBLIC_ARENA_SIGNUP', flag);
  vi.stubEnv('VITE_TERMS_OF_USE_URL', termsUrl);
  vi.stubEnv('VITE_PRIVACY_POLICY_URL', privacyUrl);
  vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
}

function signupStatus() {
  return request(app).get('/api/auth/cadastro-comercial').expect(200).expect('Cache-Control', 'no-store');
}

function register(email, role = 'Administrador', trialDias = 0) {
  return request(app).post('/api/auth/register').send({
    nome: 'Pessoa de teste', email, senha: PASSWORD, perfil: role, arena_nome: 'Arena de teste',
    plano_id: basic.id, trial_dias_confirmados: trialDias, ciclo: 'mensal', valor_confirmado_centavos: basic.valor_mensal,
  });
}

function registrationCounts() {
  return db.getAsync(`SELECT
    (SELECT COUNT(*) FROM Arenas) AS arenas,
    (SELECT COUNT(*) FROM Usuarios) AS usuarios,
    (SELECT COUNT(*) FROM FaturasSaaS) AS faturas,
    (SELECT COUNT(*) FROM ResponsaveisCadastroArena) AS responsaveis,
    (SELECT COUNT(*) FROM ConvitesAtivacao) AS convites,
    (SELECT COUNT(*) FROM LogsAuditoria) AS auditoria`);
}

it.each([
  ['sem configuração', {}, null, null],
  ['com flag desligada', { flag: 'false', termsUrl: terms, privacyUrl: privacy }, terms, privacy],
  ['com flag diferente de true', { flag: '1', termsUrl: terms, privacyUrl: privacy }, terms, privacy],
  ['sem política de privacidade', { flag: 'true', termsUrl: terms }, terms, null],
  ['com termos sem HTTPS', { flag: 'true', termsUrl: 'http://legal.example.test/termos', privacyUrl: privacy }, null, privacy],
  ['com política relativa', { flag: 'true', termsUrl: terms, privacyUrl: '/privacidade' }, terms, null],
  ['com credenciais nos links', { flag: 'true', termsUrl: 'https://user:pass@legal.example.test/termos', privacyUrl: 'https://user@legal.example.test/privacidade' }, null, null],
])('informa cadastro fechado em produção %s', async (_scenario, env, termos_url, privacidade_url) => {
  setEnvironment(env);
  expect((await signupStatus()).body).toEqual({ habilitado: false, termos_url, privacidade_url });
});

it.each([
  ['sem flag mesmo com documentos válidos', { termsUrl: terms, privacyUrl: privacy }],
  ['com opt-in e documento ausente', { flag: 'true', termsUrl: terms }],
  ['com opt-in e URL inválida', { flag: 'true', termsUrl: 'https://user@legal.example.test/termos', privacyUrl: privacy }],
])('recusa a gravação direta de administrador em produção %s', async (_scenario, env) => {
  setEnvironment(env);
  const before = await registrationCounts();
  await register('fechado@example.test').expect(503);
  expect(await registrationCounts()).toEqual(before);
});

it('mantém cadastro de Cliente, login, readiness, convites Master e faturas com cadastro comercial fechado', async () => {
  setEnvironment();
  const mailSend = vi.spyOn(mail, 'sendEmail').mockResolvedValue(true);
  const email = 'cliente@example.test';
  const before = await registrationCounts();
  await register(email, 'Cliente').expect(201);
  const { body: { usuario } } = await request(app).post('/api/auth/login').send({ email, senha: PASSWORD }).expect(200);
  expect(usuario).toMatchObject({ email, perfil: 'Cliente', tenant_id: null });
  expect(await registrationCounts()).toMatchObject({ arenas: before.arenas, faturas: before.faturas, usuarios: before.usuarios + 1 });
  await request(app).get('/api/health').expect(200);

  const master = await fixture.login(app, actors.master);
  const invite = await auth(request(app).post('/api/saas/arenas'), master)
    .send({ nome: 'Arena Convidada', email: 'convidado@example.test', plano_id: 1 }).expect(201);
  expect(invite.body.email_enviado).toBe(true);
  expect(mailSend).toHaveBeenCalledOnce();
  expect(await db.getAsync('SELECT activation_pending FROM Usuarios WHERE tenant_id = ?', [invite.body.id])).toEqual({ activation_pending: 1 });

  const entry = await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, status, data_vencimento)
    VALUES (1, 1, 10000, 'Pendente', '2099-01-01')`);
  const admin = await fixture.login(app, actors.admin);
  const { body: invoices } = await auth(request(app).get('/api/tenant/assinatura/faturas'), admin).expect(200);
  expect(invoices).toContainEqual(expect.objectContaining({ id: entry.lastID, status: 'Pendente' }));
});

it.each(['production', 'test'])('grava arena, administrador e fatura inicial quando aberto em %s', async mode => {
  setEnvironment(mode === 'production' ? { flag: 'true', termsUrl: terms, privacyUrl: privacy } : { mode });
  expect((await signupStatus()).body).toEqual({
    habilitado: true,
    termos_url: mode === 'production' ? terms : null,
    privacidade_url: mode === 'production' ? privacy : null,
    trial_dias: 0,
  });
  const email = `aberto-${mode}@example.test`;
  await register(email).expect(201);
  const authUser = await db.getAsync('SELECT tenant_id, perfil, activation_pending FROM Usuarios WHERE email = ?', [email]);
  expect(authUser).toMatchObject({ perfil: 'Administrador', tenant_id: expect.any(Number), activation_pending: 0 });
  expect(await db.getAsync('SELECT email, status FROM Arenas WHERE id = ?', [authUser.tenant_id])).toEqual({ email, status: 0 });
  expect(await db.getAsync('SELECT status FROM FaturasSaaS WHERE tenant_id = ?', [authUser.tenant_id])).toEqual({ status: 'Pendente' });
});

it('exige confirmação da oferta atual antes de criar arena, usuário ou fatura', async () => {
  setEnvironment({ mode: 'test' });
  const before = await registrationCounts();
  const res = await register('oferta-alterada@example.test', 'Administrador', 21).expect(409);
  expect(res.body).toMatchObject({ code: 'SIGNUP_TRIAL_CHANGED', trial_dias: 0 });
  for (const confirmado of [null, '0']) {
    await register('oferta-alterada@example.test', 'Administrador', confirmado).expect(400);
    expect(await registrationCounts()).toEqual(before);
  }
  await register('oferta-alterada@example.test').expect(201);
  expect(await registrationCounts()).toMatchObject({
    arenas: before.arenas + 1, usuarios: before.usuarios + 1, faturas: before.faturas + 1,
  });
});

it('rejeita oferta ausente ou inválida e retorna o preço anual vigente sem gravar', async () => {
  setEnvironment({ mode: 'test' });
  const before = await registrationCounts();
  const dados = {
    nome: 'Responsável Comercial', email: 'oferta-anual@example.test', senha: PASSWORD,
    perfil: 'Administrador', plano_id: basic.id, ciclo: 'anual',
    valor_confirmado_centavos: basic.valor_anual * 12, trial_dias_confirmados: 0,
  };
  const submit = changes => request(app).post('/api/auth/register').send({ ...dados, ...changes });
  for (const changes of [{ ciclo: 'semanal' }, { plano_id: '1abc' }, { valor_confirmado_centavos: undefined }]) {
    await submit(changes).expect(400);
  }
  const enterprise = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Enterprise'");
  for (const plano_id of [enterprise.id, 999999]) {
    const response = await submit({ plano_id }).expect(409);
    expect(response.body.code).toBe('SIGNUP_OFFER_UNAVAILABLE');
  }
  const stale = await submit({ valor_confirmado_centavos: basic.valor_anual }).expect(409);
  expect(stale.body).toMatchObject({
    code: 'SIGNUP_PRICE_CHANGED', plano: { id: basic.id, valor_anual: basic.valor_anual / 100 }, trial_dias: 0,
  });
  expect(await registrationCounts()).toEqual(before);
});
