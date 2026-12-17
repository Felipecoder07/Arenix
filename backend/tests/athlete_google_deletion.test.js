const request = require('supertest');
const { OAuth2Client } = require('google-auth-library');
const fixture = require('./helpers/securityFixture.cjs');
const journal = require('../src/services/privacyJournal');
const app = require('../src/app');
const { db, actors, PASSWORD, auth } = fixture;

const googleClientId = 'fixture-google-client';
const subject = 'fixture-google-atleta-original';
const email = `u${actors.owner}@example.test`;
const refusal = 'Não foi possível entrar com esta conta Google.';
const api = (arena = 'arena-a') => `/api/public/tenant/${arena}`;
let verify;

function googlePayload(changes = {}) {
  return {
    iss: 'https://accounts.google.com', aud: googleClientId, sub: subject,
    email, email_verified: true, name: 'Atleta de teste',
    exp: Math.floor(Date.now() / 1000) + 600,
    ...changes,
  };
}

function signInWithGoogle(credential, arena = 'arena-a', senha) {
  return request(app).post(api(arena) + '/google').send({ credential, senha });
}

async function linkGoogle() {
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload() });
  const linked = await signInWithGoogle('fixture-token-inicial', 'arena-a', PASSWORD);
  expect(linked.status).toBe(200);
  expect(linked.body.usuario.id).toBe(actors.owner);
  const cookies = linked.headers['set-cookie'].map(value => value.split(';')[0]);
  return { cookie: cookies.join('; '), csrf: cookies.find(cookie => cookie.startsWith('cm_csrf=')).split('=')[1] };
}

async function deleteAthlete(session, senha = PASSWORD) {
  return auth(request(app).post(api() + '/excluir-conta'), session).send({ senha });
}

function identityState() {
  return db.getAsync(`SELECT (SELECT COUNT(*) FROM Usuarios) AS accounts,
    (SELECT COUNT(*) FROM Clientes) AS clients,
    (SELECT COUNT(*) FROM ExternalIdentities) AS identities,
    (SELECT COUNT(*) FROM ClientMemberships) AS memberships,
    (SELECT COUNT(*) FROM AuthSessions) AS sessions`);
}

async function expectBlockedWithoutWrites(result, before) {
  expect.soft(result.status).toBe(403);
  expect.soft(result.body.error).toBe(refusal);
  expect.soft(Object.hasOwn(result.body, 'usuario')).toBe(false);
  expect.soft((result.headers['set-cookie'] ?? []).some(cookie => /^cm_(session|csrf)=[^;]/.test(cookie))).toBe(false);
  expect(await identityState()).toEqual(before);
}

beforeAll(() => fixture.initialize());
beforeEach(async () => {
  await fixture.seed();
  vi.stubEnv('GOOGLE_CLIENT_ID', googleClientId);
  verify = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockRejectedValue(new Error('Credencial do teste inválida'));
});
afterEach(() => {
  verify?.mockRestore();
  vi.unstubAllEnvs();
});
afterAll(() => fixture.close());

it.each([
  { caso: 'mesmo token na arena original', arena: 'arena-a', credential: 'fixture-token-inicial', claims: {} },
  { caso: 'novo token em outra arena', arena: 'arena-b', credential: 'fixture-token-novo', claims: {} },
  { caso: 'e-mail alterado e outra grafia do emissor', arena: 'arena-b', credential: 'fixture-token-alterado',
    claims: { email: 'atleta-alterado@example.test', iss: 'accounts.google.com' } },
])('GGL-01/02 bloqueia a identidade excluída com $caso', async ({ arena, credential, claims }) => {
  const session = await linkGoogle();
  await db.runAsync("INSERT INTO Pagamentos (reserva_id,valor,metodo) VALUES (1,10000,'Dinheiro')");
  const readHistory = () => db.getAsync(`SELECT r.id,r.tenant_id,r.cliente_id,r.valor_total,p.valor AS pago
    FROM Reservas r JOIN Pagamentos p ON p.reserva_id=r.id WHERE r.id=1`);
  const history = await readHistory();
  expect((await deleteAthlete(session)).status).toBe(200);
  expect((await auth(request(app).get('/api/auth/me'), session)).status).toBe(401);
  expect(await db.getAsync('SELECT ativo,account_deleted_at IS NOT NULL AS deleted FROM Usuarios WHERE id=?', [actors.owner]))
    .toEqual({ ativo: 0, deleted: 1 });
  expect(await db.getAsync('SELECT 1 FROM ExternalIdentities WHERE usuario_id=?', [actors.owner])).toBeUndefined();
  expect(await db.getAsync('SELECT 1 FROM ClientMemberships WHERE usuario_id=?', [actors.owner])).toBeUndefined();
  expect(await readHistory()).toEqual(history);

  const before = await identityState();
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload(claims) });
  await expectBlockedWithoutWrites(await signInWithGoogle(credential, arena), before);
  expect(await readHistory()).toEqual(history);
});

it('GGL-03 permite outra identidade Google verificada com o e-mail reutilizado, sem herdar conta ou vínculos', async () => {
  const session = await linkGoogle();
  expect((await deleteAthlete(session)).status).toBe(200);
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload({ sub: 'fixture-google-atleta-distinto' }) });
  const result = await signInWithGoogle('fixture-token-distinto', 'arena-b');
  expect(result.status).toBe(200);
  const id = result.body.usuario.id;
  expect(id).not.toBe(actors.owner);
  expect(await db.allAsync('SELECT tenant_id,cliente_id FROM ClientMemberships WHERE usuario_id=?', [id]))
    .toEqual([{ tenant_id: 2, cliente_id: expect.any(Number) }]);
  expect(await db.getAsync('SELECT cliente_id FROM Reservas WHERE id=1')).toEqual({ cliente_id: 1 });
});

it('GGL-03 mantém o acesso após recusa da exclusão por senha incorreta', async () => {
  const session = await linkGoogle();
  const before = await identityState();
  expect((await deleteAthlete(session, 'SenhaFixtureIncorreta!')).status).toBe(403);
  expect(await identityState()).toEqual(before);
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload() });
  const result = await signInWithGoogle('fixture-token-conta-ativa');
  expect(result.status).toBe(200);
  expect(result.body.usuario.id).toBe(actors.owner);
});

it('GGL-03 recusa credencial inválida e token expirado sem criar registros', async () => {
  const before = await identityState();
  expect((await signInWithGoogle('fixture-token-invalido')).status).toBe(401);
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload({ exp: Math.floor(Date.now() / 1000) - 60 }) });
  expect((await signInWithGoogle('fixture-token-expirado')).status).toBe(401);
  expect(await identityState()).toEqual(before);
});

it('GGL-03 impede a autenticação quando a proteção da identidade não pode ser verificada', async () => {
  const before = await identityState();
  verify.mockResolvedValueOnce({ getPayload: () => googlePayload() });
  const digest = vi.spyOn(journal, 'googleIdentityDigest').mockImplementationOnce(() => {
    throw new journal.PrivacyRestoreError('Chave de teste indisponível.');
  });
  try {
    const result = await signInWithGoogle('fixture-token-protecao-indisponivel', 'arena-a', PASSWORD);
    expect(result.status).toBe(503);
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(await identityState()).toEqual(before);
  } finally {
    digest.mockRestore();
  }
});

it('GGL-04 recusa login iniciado antes da exclusão quando a verificação termina depois', async () => {
  const session = await linkGoogle();
  let started;
  let release;
  const checking = new Promise(resolve => { started = resolve; });
  const verified = new Promise(resolve => { release = resolve; });
  verify.mockImplementationOnce(() => {
    started();
    return verified;
  });

  const inFlight = Promise.resolve(signInWithGoogle('fixture-token-em-curso', 'arena-b'));
  let before;
  try {
    await Promise.race([checking, inFlight.then(response => {
      throw new Error(`A requisição terminou antes da verificação Google com HTTP ${response.status}.`);
    })]);
    expect((await deleteAthlete(session)).status).toBe(200);
    before = await identityState();
  } finally {
    release({ getPayload: () => googlePayload() });
    await inFlight;
  }
  await expectBlockedWithoutWrites(await inFlight, before);
});
