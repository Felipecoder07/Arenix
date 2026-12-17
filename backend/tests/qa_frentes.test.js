const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db } = fixture;
const mail = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);
const app = require('../src/app');
const tenant = '/api/public/tenant/arena-a';

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
  mail.mockClear();
});
afterAll(fixture.close);

it('LOC-01 dois cadastros comerciais concorrentes criam uma conta e uma fatura', async () => {
  const original = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave='trial_ativo'");
  try {
    await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES('trial_ativo','0')");
    const plan = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome='Basic'");
    const email = 'cadastro-simultaneo@example.test';
    const submit = () => request(app).post('/api/auth/register').send({
      perfil: 'Administrador', nome: 'Responsável QA', email, senha: fixture.PASSWORD,
      nome_arena: 'Arena Cadastro Simultâneo', plano_id: plan.id,
      trial_dias_confirmados: 0, ciclo: 'mensal', valor_confirmado_centavos: plan.valor_mensal,
    });
    const results = await Promise.all([submit(), submit()]);
    expect(results.map(result => result.status).sort()).toEqual([201, 400]);
    const arenas = await db.allAsync('SELECT id FROM Arenas WHERE email=?', [email]);
    expect(arenas).toHaveLength(1);
    const [arena] = arenas;
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM Usuarios WHERE tenant_id=?', [arena.id])).toEqual({ total: 1 });
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM FaturasSaaS WHERE tenant_id=?', [arena.id])).toEqual({ total: 1 });
  } finally {
    await db.runAsync("DELETE FROM ConfiguracoesSaaS WHERE chave='trial_ativo'");
    if (original) await db.runAsync("INSERT INTO ConfiguracoesSaaS(chave,valor) VALUES('trial_ativo',?)", [original.valor]);
  }
});

it.each([false, true])('LOC-02 convite com validade vencida %s respeita a expiração', async expired => {
  await db.runAsync('UPDATE Usuarios SET activation_pending=1 WHERE id=?', [fixture.actors.manager]);
  const { createChallenge } = require('../src/services/recoveryService');
  const token = await createChallenge(fixture.actors.manager, 'activation');
  await db.runAsync("UPDATE RecoveryChallenges SET expires=? WHERE usuario_id=? AND purpose='activation'", [
    Date.now() + (expired ? -1000 : 10000), fixture.actors.manager,
  ]);
  await request(app).post('/api/auth/reset-password').send({
    token, novaSenha: 'AtivacaoDaFixture#2026', purpose: 'activation',
  }).expect(expired ? 400 : 200);
  expect(await db.getAsync('SELECT activation_pending FROM Usuarios WHERE id=?', [fixture.actors.manager]))
    .toEqual({ activation_pending: expired ? 1 : 0 });
});

it('LOC-05 reenvio invalida código anterior e o código expirado é recusado', async () => {
  const random = vi.spyOn(require('node:crypto'), 'randomInt');
  random.mockReturnValueOnce(164206).mockReturnValueOnce(278741).mockReturnValueOnce(359175);
  const email = 'u2@example.test';
  async function issue() {
    await request(app).post(tenant + '/esqueci-senha').send({ email }).expect(200);
    const [, , message] = mail.mock.lastCall;
    return message.match(/\b\d{6}\b/)[0];
  }
  const reset = codigo => request(app).post(tenant + '/redefinir-senha')
    .send({ email, codigo, nova_senha: 'AtletaNovaFixture#2026' });
  const previous = await issue();
  const current = await issue();
  expect(current).not.toBe(previous);
  await reset(previous).expect(400);
  await db.runAsync("UPDATE RecoveryChallenges SET expires=0 WHERE usuario_id=? AND purpose='athlete-password'", [fixture.actors.owner]);
  await reset(current).expect(400);
  const valid = await issue();
  await reset(valid).expect(200);
  await reset(valid).expect(400);
});

const slot = (hour, date = '2099-12-22') => ({
  quadra_id: 1, data_reserva: date, hora_inicio: `${hour}:00`, hora_fim: `${hour + 1}:00`,
});
const guest = { nome: 'Visitante QA', telefone: '11999999999' };

it('LOC-06 concorrência em um horário de grupo Pix manual é atômica', async () => {
  const book = items => request(app).post(tenant + '/agendar').send({ ...guest, itens: items });
  const [group, single] = await Promise.all([book([slot(10), slot(11)]), book([slot(11)])]);
  expect([group, single].filter(response => response.status === 201)).toHaveLength(1);
  const winner = group.status === 201 ? group : single;
  const loser = group.status === 201 ? single : group;
  expect([400, 409]).toContain(loser.status);
  expect(winner.body.manual_confirmation).toBe(true);
  const rows = await db.allAsync("SELECT hora_inicio FROM Reservas WHERE tenant_id=1 AND data_reserva='2099-12-22' ORDER BY hora_inicio");
  expect(rows.map(row => row.hora_inicio)).toEqual(group.status === 201 ? ['10:00', '11:00'] : ['11:00']);
  expect(await db.getAsync('SELECT COUNT(*) AS total FROM Pagamentos')).toEqual({ total: 0 });
});

it('LOC-11 reserva manual e portal concorrem pelo mesmo horário', async () => {
  const staff = await fixture.login(app);
  const time = slot(10);
  const responses = await Promise.all([
    fixture.auth(request(app).post('/api/reservas'), staff).send({ ...time, cliente_id: 1 }),
    request(app).post(tenant + '/agendar').send({ ...time, ...guest }),
  ]);
  expect(responses.filter(response => response.status === 201)).toHaveLength(1);
  expect(responses.some(response => [400, 409].includes(response.status))).toBe(true);
  expect(await db.getAsync('SELECT COUNT(*) AS total FROM Reservas WHERE quadra_id=1 AND data_reserva=? AND hora_inicio=?',
    [time.data_reserva, time.hora_inicio])).toEqual({ total: 1 });
});
