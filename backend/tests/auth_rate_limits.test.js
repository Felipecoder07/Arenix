const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const app = require('../src/app');
const emailService = require('../src/services/emailService');
const { hash } = require('../src/utils/security');

const { db, PASSWORD } = fixture;
const portal = slug => '/api/public/tenant/' + slug;
const athlete = portal('arena-a');
const knownEmail = 'u2@example.test';
const waitWindow = 15 * 60_000;
let now = Date.now();
let sendEmail;

beforeAll(fixture.initialize);
afterAll(fixture.close);
beforeEach(async () => {
  await fixture.seed();
  now += 60 * 60_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  sendEmail = vi.spyOn(emailService, 'sendEmail').mockResolvedValue(true);
  // Load the app and initialize SQLite in test mode before enabling the real controls.
  vi.stubEnv('NODE_ENV', 'development');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const recover = (email, slug = 'arena-a') => request(app).post(portal(slug) + '/esqueci-senha').send({ email });
const login = (route, email, senha = PASSWORD) => request(app).post(route).send({ email, senha, nome: 'Nome Teste' });
const reset = codigo => request(app).post(athlete + '/redefinir-senha').send({
  email: knownEmail, codigo, nova_senha: 'NovaSenhaSegura#123',
});

it('AUT-01/02 counts accepted recovery requests across arenas and preserves the active code when limited', async () => {
  const known = await recover(knownEmail);
  const unknown = await recover('desconhecido@example.test');
  expect(known.status).toBe(200);
  expect(unknown.status).toBe(known.status);
  expect(unknown.body).toEqual(known.body);

  const additional = await Promise.all([
    recover(' U2@EXAMPLE.TEST ', 'arena-b'),
    recover(knownEmail),
    recover(knownEmail, 'arena-b'),
  ]);
  expect(additional.map(result => result.status).sort()).toEqual([200, 200, 429]);
  const limited = additional.find(result => result.status === 429);
  const deniedUnknown = await recover('DESCONHECIDO@example.test');
  expect(deniedUnknown.status).toBe(200);
  expect((await recover('desconhecido@example.test')).status).toBe(200);
  const unknownLimited = await recover('desconhecido@example.test', 'arena-b');
  expect(unknownLimited.status).toBe(limited.status);
  expect(unknownLimited.body).toEqual(limited.body);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(sendEmail).toHaveBeenCalledTimes(3);
  expect(sendEmail.mock.calls.every(([recipient]) => recipient === knownEmail)).toBe(true);

  const codes = await db.allAsync("SELECT token_hash, used, expires FROM RecoveryChallenges WHERE usuario_id=2 AND purpose='athlete-password'");
  expect(codes).toHaveLength(3);
  const active = codes.filter(row => row.used === 0);
  expect(active).toHaveLength(1);
  expect(active[0].expires).toBe(now + waitWindow);
  const sentCodes = sendEmail.mock.calls.map(([, , content]) => content.match(/\b\d{6}\b/)[0]);
  const latestCode = sentCodes.find(code => hash('2:athlete-password:' + code) === active[0].token_hash);
  expect(latestCode).toBeDefined();
  expect((await reset(latestCode)).status).toBe(200);
  expect((await reset(latestCode)).status).toBe(400);
  now += waitWindow + 1000;
  expect((await recover(knownEmail)).status).toBe(200);
  expect(sendEmail).toHaveBeenCalledTimes(4);
});

it('AUT-02 rejects an expired athlete recovery code', async () => {
  expect((await recover(knownEmail)).status).toBe(200);
  const code = sendEmail.mock.calls[0][2].match(/\b\d{6}\b/)[0];
  now += waitWindow + 1000;
  expect((await reset(code)).status).toBe(400);
  expect((await login(athlete + '/login', knownEmail)).status).toBe(200);
});

it('AUT-03 shares account throttling across password entry points and lets another account sign in', async () => {
  const entryPoints = ['/api/auth/login', '/api/auth/conta/sessao', athlete + '/login', portal('arena-b') + '/cadastro'];
  for (let i = 0; i < 10; i++) {
    const response = await login(entryPoints[i % entryPoints.length], ' U2@Example.Test ', 'SenhaIncorreta#1');
    expect(response.status).toBe(entryPoints[i % entryPoints.length].endsWith('/cadastro') ? 400 : 401);
  }
  for (const route of entryPoints) {
    const blocked = await login(route, knownEmail);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['set-cookie']).toBeUndefined();
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  }
  expect((await login(athlete + '/login', 'u3@example.test')).status).toBe(200);
  expect((await login('/api/auth/conta/sessao', 'u1@example.test')).status).toBe(200);
  expect((await recover(knownEmail)).status).toBe(200);
  now += waitWindow + 1000;
  expect((await login(athlete + '/login', knownEmail)).status).toBe(200);
});

it('AUT-04 limits aggregate recovery requests from an IP across distinct addresses', async () => {
  for (let i = 0; i < 30; i++) {
    expect((await recover('fixture-' + i + '@example.test')).status).toBe(200);
  }
  const limited = await recover(knownEmail).set('X-Forwarded-For', '203.0.113.10');
  expect(limited.status).toBe(429);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(sendEmail).not.toHaveBeenCalled();
});

it('AUT-05 normal successful sign-ins do not consume the account failure allowance', async () => {
  for (let attempt = 0; attempt < 12; attempt++) {
    const signedIn = await login('/api/auth/login', 'u1@example.test');
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers['set-cookie']).toBeDefined();
  }
});
