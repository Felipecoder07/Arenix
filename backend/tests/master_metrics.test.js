const request = require('supertest');
const app = require('../src/app');
const fixture = require('./helpers/securityFixture.cjs');

const { db, auth, actors } = fixture;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
  vi.stubEnv('APP_TIMEZONE', 'America/Sao_Paulo');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2031-01-01T02:30:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
afterAll(fixture.close);

const metrics = session => auth(request(app).get('/api/saas/metrics'), session);

it('fecha reservas nos períodos do fuso de faturamento e exclui datas futuras', async () => {
  for (const reservation of [
    '2030-11-30', '2030-12-01', '2030-12-24', '2030-12-25', '2030-12-30', '2030-12-31', '2031-01-01', '2031-01-03',
  ]) {
    await db.runAsync(`INSERT INTO Reservas (tenant_id, cliente_id, quadra_id, data_reserva, hora_inicio,
      hora_fim, valor_total, status, status_pagamento) VALUES (1, 1, 1, ?, '08:00', '09:00', 10000, 'Pendente', 'Pendente')`, [reservation]);
  }

  const master = await fixture.login(app, actors.master);
  const response = await metrics(master).expect(200);
  expect(response.body).toMatchObject({
    data_faturamento: '2030-12-31', reservasHoje: 1, reservasSemana: 3, reservasMes: 5, reservasVariacao: 0,
  });
  const manager = await fixture.login(app, actors.manager);
  await metrics(manager).expect(403);
});

it('separa MRR, recebimentos e vencidos sem estimar churn ou variação de MRR sem histórico', async () => {
  await db.runAsync('UPDATE PlanosSaaS SET valor_mensal = 10000 WHERE id = 1');
  await db.runAsync('UPDATE PlanosSaaS SET valor_mensal = 8000, valor_anual = 7000 WHERE id = 2');
  await db.runAsync("UPDATE Arenas SET plano_id = 1, ciclo_cobranca = 'mensal' WHERE id = 1");
  await db.runAsync("UPDATE Arenas SET plano_id = 2, ciclo_cobranca = 'anual' WHERE id = 2");
  await db.runAsync(`INSERT INTO Arenas (id, nome, status, plano_id, ciclo_cobranca, trial_expira_em) VALUES
    (3, 'Trial em curso', 1, 1, 'mensal', '2031-01-02'),
    (4, 'Arena bloqueada', 0, 1, 'mensal', NULL),
    (6, 'Mensal sem fatura', 1, 1, 'mensal', NULL),
    (7, 'Anual sem fatura', 1, 2, 'anual', NULL),
    (8, 'Trial encerrado', 1, 1, 'mensal', '2030-12-31')`);

  const invoices = [
    [1, 1, 12345, 'mensal', 'Paga', '2030-11-20', '2030-11-28'],
    [1, 1, 14900, 'mensal', 'Paga', '2030-11-30', '2030-12-03'],
    [2, 2, 120000, 'anual', 'Paga', '2030-10-30', '2030-12-20'],
    [2, 2, 240000, 'anual', 'Paga', '2030-12-30', '2031-01-02'],
    [4, 1, 3333, 'mensal', 'Paga', '2030-10-31', '2030-11-25'],
    [1, 1, 1200, 'mensal', 'Atrasada', '2030-12-29', null],
    [4, 1, 3200, 'mensal', 'Pendente', '2030-12-30', null],
    [1, 1, 9000, 'mensal', 'Pendente', '2030-12-31', null],
    [4, 1, 9000, 'mensal', 'Pendente', '2031-01-01', null],
  ];
  for (const invoice of invoices) {
    await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, ciclo, status, data_vencimento, data_pagamento)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, invoice);
  }
  await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, ciclo, status, data_vencimento, data_pagamento, descricao)
    VALUES (1, 1, 2500, 'mensal', 'Paga', '2030-12-30', '2030-12-30', 'Assinatura Plano Basic (proporcional)')`);

  const master = await fixture.login(app, actors.master);
  const response = await metrics(master).expect(200);
  expect(response.body).toMatchObject({
    data_faturamento: '2030-12-31', totalArenas: 7, arenasAtivas: 6, arenasBloqueadas: 1, arenasTrial: 1,
    totalReceitaSaaS: 519, recebimentosMes: 1374, recebimentosMesAnterior: 156.78, saldoVencido: 44,
    mrrVariacao: null, churnRate: null,
    faturamentoHistorico: [{ month: '2030-11', total: 156.78 }, { month: '2030-12', total: 1374 }],
  });
});
