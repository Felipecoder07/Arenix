const request = require('supertest');
const app = require('../src/app');
const { db, initialize, seed, login, auth, actors } = require('./helpers/securityFixture.cjs');
const billing = require('../src/services/saasBillingService');
const dates = require('../src/utils/dateUtils');
const { adicionarDias } = require('../src/services/saasCalendarService');
const { limparAgendamento } = require('../src/services/saasPlanChangeService');
const { gerarFaturasVencidas } = require('../src/jobs/cronSaaS');

describe('Troca de plano e cobertura da assinatura', () => {
  let session;
  beforeAll(async () => {
    await initialize();
    await seed();
    await db.runAsync("DELETE FROM ConfiguracoesSaaS WHERE chave = 'mp_master_access_token'");
    session = await login(app);
  });
  beforeEach(async () => {
    await db.runAsync('DELETE FROM FaturasSaaS');
    await db.runAsync(`UPDATE Arenas SET plano_id=1, ciclo_cobranca='mensal', fatura_plano_pendente_id=NULL,
      trial_expira_em=NULL, ${limparAgendamento} WHERE id=1`);
    await db.runAsync("UPDATE PlanosSaaS SET nome = 'Basic', valor_mensal = 5000, valor_anual = 4000, max_quadras = 2, max_usuarios = 3 WHERE id = 1");
    await db.runAsync("UPDATE PlanosSaaS SET nome = 'Pro', valor_mensal = 9000, valor_anual = 7000, max_quadras = 10, max_usuarios = 10 WHERE id = 2");
    await db.runAsync("UPDATE PlanosSaaS SET nome = 'Enterprise' WHERE id = 3");
  });
  const change = (body, actor = session) => auth(request(app).post('/api/tenant/assinatura/solicitar-upgrade'), actor).send(body);
  const arena = () => db.getAsync('SELECT * FROM Arenas WHERE id = 1');
  const quote = body => auth(request(app).post('/api/tenant/assinatura/prever-troca'), session).send(body);
  const advance = () => auth(request(app).post('/api/tenant/assinatura/adiantar-fatura'), session);
  const cancel = () => auth(request(app).delete('/api/tenant/assinatura/troca-agendada'), session);
  const start = dates.getTodayString();
  const renewal = adicionarDias(start, 15);
  async function paidCoverage(planoId, valor) {
    await db.runAsync('UPDATE Arenas SET plano_id=?, dia_vencimento=? WHERE id=1', [planoId, Number(renewal.slice(8))]);
    return db.runAsync(`INSERT INTO FaturasSaaS (tenant_id,plano_id,valor,status,ciclo,data_vencimento,periodo_fim)
      VALUES(1,?,?,'Paga','mensal',?,?)`, [planoId, valor, adicionarDias(start, -15), renewal]);
  }

  it('cobra só a diferença no upgrade e renova uma vez, na data original', async () => {
    await paidCoverage(1, 5000);
    const preview = await quote({ plano_id: 2, ciclo: 'mensal' });
    expect(preview.body).toMatchObject({ tipo: 'proporcional', valor_centavos: 2000, inicio: start, fim: renewal });
    expect(await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS WHERE tenant_id=1')).toEqual({ n: 1 });
    const upgraded = await change({ plano_id: 2, valor_confirmado_centavos: 2000, inicio_confirmado: start, tipo_confirmado: 'proporcional' });
    expect(upgraded.status).toBe(200);
    expect((await arena()).plano_id).toBe(1);
    await billing.liquidarFaturaSaaS(upgraded.body.pix.gateway_ref);
    await billing.liquidarFaturaSaaS(upgraded.body.pix.gateway_ref);
    expect(await arena()).toMatchObject({ plano_id: 2, dia_vencimento: Number(renewal.slice(8)) });
    await gerarFaturasVencidas(renewal);
    await gerarFaturasVencidas(renewal);
    expect(await db.allAsync("SELECT plano_id, valor, data_vencimento FROM FaturasSaaS WHERE tenant_id=1 AND status='Pendente'"))
      .toEqual([{ plano_id: 2, valor: 9000, data_vencimento: renewal }]);
  });

  it('agenda o downgrade sem Pix, aceita adiantamento e respeita a data de início', async () => {
    await paidCoverage(2, 9000);
    const scheduled = await change({ plano_id: 1, tipo_confirmado: 'agendada' });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body).toMatchObject({ tipo: 'agendada', inicio: renewal, valor: 50 });
    expect(scheduled.body.pix).toBeUndefined();
    expect(await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS WHERE tenant_id=1')).toEqual({ n: 1 });
    const paid = await advance();
    expect(paid.body).toMatchObject({ valor: 50, data_vencimento: renewal });
    expect((await advance()).body.fatura_id).toBe(paid.body.fatura_id);
    await billing.liquidarFaturaSaaS(paid.body.pix.gateway_ref);
    await gerarFaturasVencidas(adicionarDias(renewal, -1));
    expect((await arena()).plano_id).toBe(2);
    await gerarFaturasVencidas(renewal);
    expect(await arena()).toMatchObject({ plano_id: 1, plano_agendado_id: null });
    expect(await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS WHERE tenant_id=1')).toEqual({ n: 2 });
  });

  it('permite cancelar o agendamento e revalida a capacidade na virada sem cobrar Pro', async () => {
    await paidCoverage(2, 9000);
    expect((await change({ plano_id: 1 })).status).toBe(200);
    expect((await cancel()).status).toBe(204);
    expect((await arena()).plano_agendado_id).toBeNull();
    expect((await change({ plano_id: 1 })).status).toBe(200);
    await db.runAsync('UPDATE PlanosSaaS SET max_usuarios=1 WHERE id=1');
    await gerarFaturasVencidas(renewal);
    expect(await arena()).toMatchObject({ plano_id: 2, plano_agendado_id: 1, plano_agendado_impedimento: expect.stringContaining('usuários') });
    expect(await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS WHERE tenant_id=1')).toEqual({ n: 1 });
    await db.runAsync('UPDATE PlanosSaaS SET max_usuarios=3 WHERE id=1');
    await gerarFaturasVencidas(renewal);
    expect(await arena()).toMatchObject({ plano_id: 1, plano_agendado_id: null });
    expect(await db.allAsync("SELECT plano_id, valor FROM FaturasSaaS WHERE tenant_id=1 AND status='Pendente'"))
      .toEqual([{ plano_id: 1, valor: 5000 }]);
  });

  it('oferece o anual imediato com crédito ou o valor integral na renovação', async () => {
    const original = await paidCoverage(1, 5000);
    const immediate = await quote({ plano_id: 2, ciclo: 'anual' });
    expect(immediate.body).toMatchObject({ tipo: 'novo_ciclo', credito_centavos: 2500, valor_centavos: 81500 });
    const deferred = await quote({ plano_id: 2, ciclo: 'anual', momento: 'renovacao' });
    expect(deferred.body).toMatchObject({ tipo: 'agendada', inicio: renewal, valor_centavos: 84000 });
    const charge = await change({ plano_id: 2, ciclo: 'anual', valor_confirmado_centavos: 81500 });
    await billing.liquidarFaturaSaaS(charge.body.pix.gateway_ref);
    expect(await arena()).toMatchObject({ plano_id: 2, ciclo_cobranca: 'anual' });
    const invoice = await db.getAsync('SELECT periodo_fim,cobertura_substituida_em FROM FaturasSaaS WHERE id=?', [original.lastID]);
    expect(invoice).toEqual({ periodo_fim: renewal, cobertura_substituida_em: start });
  });

  it('renova o Basic se o Pix do upgrade ficou sem pagamento até a virada', async () => {
    await paidCoverage(1, 5000);
    const charge = await change({ plano_id: 2, valor_confirmado_centavos: 2000 });
    expect(charge.status).toBe(200);
    await gerarFaturasVencidas(renewal);
    expect(await arena()).toMatchObject({ plano_id: 1, fatura_plano_pendente_id: null });
    expect(await db.getAsync('SELECT status FROM FaturasSaaS WHERE id=?', [charge.body.fatura_id]))
      .toEqual({ status: 'Cancelada' });
    expect(await db.allAsync("SELECT plano_id, valor FROM FaturasSaaS WHERE tenant_id=1 AND status='Pendente'"))
      .toEqual([{ plano_id: 1, valor: 5000 }]);
  });

  it('registra um Pix tardio para conciliação sem alterar a cobertura do Basic', async () => {
    await paidCoverage(1, 5000);
    const charge = await change({ plano_id: 2, ciclo: 'anual', valor_confirmado_centavos: 81500 });
    await db.runAsync('UPDATE FaturasSaaS SET ajuste_valido_ate=? WHERE id=?', [start, charge.body.fatura_id]);
    await billing.liquidarFaturaSaaS(charge.body.pix.gateway_ref);
    expect(await arena()).toMatchObject({ plano_id: 1, ciclo_cobranca: 'mensal', fatura_plano_pendente_id: null });
    expect(await db.getAsync('SELECT status,cobertura_substituida_em FROM FaturasSaaS WHERE id=?', [charge.body.fatura_id]))
      .toEqual({ status: 'Paga', cobertura_substituida_em: start });
    expect((await auth(request(app).get('/api/tenant/assinatura/plano'), session)).body.cobertura_ate).toBe(renewal);
    expect(await db.getAsync("SELECT evento FROM LogsAuditoria WHERE tenant_id=1 AND evento='SaaS: Pagamento de upgrade fora da vigência'"))
      .toBeDefined();
  });

  it('lista e resumo convertem centavos uma única vez e respeitam o período registrado', async () => {
    const old = await db.runAsync(`INSERT INTO FaturasSaaS
      (tenant_id,plano_id,valor,status,ciclo,data_vencimento,periodo_fim)
      VALUES(1,1,4999,'Pendente','mensal','2026-08-10','2026-08-25')`);
    await db.runAsync(`INSERT INTO FaturasSaaS
      (tenant_id,plano_id,valor,status,ciclo,data_vencimento,periodo_fim)
      VALUES(1,2,76788,'Pendente','anual','2027-01-10','2028-01-10')`);
    const list = await auth(request(app).get('/api/tenant/assinatura/faturas'), session);
    expect(list.body[0]).toMatchObject({ valor: 767.88, plano_nome: 'Pro', competencia: '10/01/2027 a 10/01/2028' });
    expect(list.body[1]).toMatchObject({ valor: 49.99, competencia: '10/08/2026 a 25/08/2026' });
    const info = await auth(request(app).get('/api/tenant/assinatura/plano'), session);
    expect(info.body.fatura_atual).toMatchObject({ id: old.lastID, valor: 49.99 });
  });

  it('recibo usa reais e não inventa identificação, método ou emissor; paga não vira pendência', async () => {
    const invoice = await db.runAsync(`INSERT INTO FaturasSaaS
      (tenant_id,plano_id,valor,status,ciclo,data_vencimento,periodo_fim,data_pagamento)
      VALUES(1,1,4999,'Paga','mensal','2026-08-10','2026-09-10','2026-08-10')`);
    const receipt = await auth(request(app).get(`/api/tenant/assinatura/faturas/${invoice.lastID}/recibo`), session);
    expect(receipt.status).toBe(200);
    expect(receipt.body.fatura).toMatchObject({ valor: 49.99, gateway_ref: null, metodo_pagamento: null, periodo_fim: '2026-09-10' });
    expect(receipt.body.emissor).toEqual({ empresa: null, cnpj: null, suporte: null });
    const info = await auth(request(app).get('/api/tenant/assinatura/plano'), session);
    expect(info.body.fatura_atual).toBeNull();
  });

  it('adiantamento e cron não inventam preço anual, mas permitem pagar uma fatura existente', async () => {
    await db.runAsync("UPDATE Arenas SET ciclo_cobranca = 'anual', criado_em = '2026-08-10' WHERE id = 1");
    await db.runAsync('UPDATE PlanosSaaS SET valor_anual = 0 WHERE id = 1');
    const advance = () => auth(request(app).post('/api/tenant/assinatura/adiantar-fatura'), session);
    expect((await advance()).status).toBe(409);
    await require('../src/jobs/cronSaaS').gerarFaturasVencidas('2026-08-10');
    expect((await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS WHERE tenant_id = 1')).n).toBe(0);
    const invoice = await db.runAsync(`INSERT INTO FaturasSaaS
      (tenant_id,plano_id,valor,status,ciclo,data_vencimento,periodo_fim)
      VALUES(1,1,76788,'Pendente','anual','2026-08-10','2027-08-10')`);
    const res = await advance();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fatura_id: invoice.lastID, valor: 767.88 });
  });

  it.each([['mensal', 9000], ['anual', 84000]])('cobra integralmente o ciclo %s e aplica uma única vez após pagamento', async (ciclo, total) => {
    const res = await change({ plano_id: 2, ciclo, valor_confirmado_centavos: total, valor: 1 });
    expect(res.status).toBe(200);
    expect(res.body.valor).toBe(total / 100);
    expect((await arena()).plano_id).toBe(1);
    // A late payment starts a full cycle, not the expired invoice's period.
    await db.runAsync("UPDATE FaturasSaaS SET data_vencimento = '2020-01-01', periodo_fim = '2020-02-01' WHERE id = ?", [res.body.fatura_id]);
    await billing.liquidarFaturaSaaS(res.body.pix.gateway_ref);
    const after = await arena();
    const invoice = await db.getAsync('SELECT * FROM FaturasSaaS WHERE id = ?', [res.body.fatura_id]);
    expect(after).toMatchObject({ plano_id: 2, ciclo_cobranca: ciclo, fatura_plano_pendente_id: null });
    expect(invoice.periodo_fim).toBe(dates.calcularProximaDataVencimento(dates.getTodayString(), Number(dates.getTodayString().slice(8)), ciclo));
    await billing.liquidarFaturaSaaS(res.body.pix.gateway_ref);
    expect(await arena()).toEqual(after);
    expect((await change({ plano_id: 2, ciclo })).status).toBe(409);
    const info = await auth(request(app).get('/api/tenant/assinatura/plano'), session);
    expect(info.body.plano).toMatchObject({ id: 2, max_quadras: 10, max_usuarios: 10 });
    expect(info.body.cobertura_ate).toBe(invoice.periodo_fim);
  });

  it('reutiliza a fatura e Pix em tentativas simultâneas', async () => {
    const responses = await Promise.all([change({ plano_id: 2 }), change({ plano_id: 2 })]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(responses[0].body.fatura_id).toBe(responses[1].body.fatura_id);
    const retry = await change({ plano_id: 2 });
    expect(retry.body.fatura_id).toBe(responses[0].body.fatura_id);
    expect(retry.body.pix.reutilizado).toBe(true);
    expect((await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS')).n).toBe(1);
  });

  it('renova Pix expirado na mesma fatura', async () => {
    const first = await change({ plano_id: 2 });
    await db.runAsync("UPDATE FaturasSaaS SET qr_expira_em = '2020-01-01' WHERE id = ?", [first.body.fatura_id]);
    const retry = await auth(request(app).post(`/api/tenant/assinatura/faturas/${first.body.fatura_id}/gerar-pix`), session);
    expect(retry.status).toBe(200);
    expect(new Date(retry.body.expira_em).getTime()).toBeGreaterThan(Date.now());
    expect((await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS')).n).toBe(1);
  });

  it('recusa preço desatualizado sem emitir fatura', async () => {
    expect((await change({ plano_id: 2, valor_confirmado_centavos: 8900 })).status).toBe(409);
    expect((await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS')).n).toBe(0);
  });

  it('permite downgrade dentro da capacidade', async () => {
    await db.runAsync('UPDATE Arenas SET plano_id = 2 WHERE id = 1');
    const { lastID } = await db.runAsync("INSERT INTO Quadras(tenant_id,nome,status,preco_base) VALUES(1,'Quadra para desativar','Inativa',10000)");
    const extra = await db.runAsync("INSERT INTO Quadras(tenant_id,nome,status,preco_base) VALUES(1,'Segunda quadra ativa','Ativa',10000)");
    try {
      const res = await change({ plano_id: 1 });
      expect(res.status).toBe(200);
      expect((await arena()).plano_id).toBe(2);
      await billing.liquidarFaturaSaaS(res.body.pix.gateway_ref);
      expect((await arena()).plano_id).toBe(1);
      const activate = await auth(request(app).patch(`/api/quadras/${lastID}/status`), session).send({ status: 'Ativa' });
      expect(activate.status).toBe(403);
      const edit = await auth(request(app).put(`/api/quadras/${lastID}`), session).send({
        nome: 'Quadra para desativar', tipo: 'Areia', status: 'Ativa',
      });
      expect(edit.status).toBe(403);
      expect(await db.getAsync('SELECT status FROM Quadras WHERE id = ?', [lastID])).toEqual({ status: 'Inativa' });
    } finally {
      await db.runAsync('DELETE FROM Quadras WHERE id IN (?,?)', [lastID, extra.lastID]);
    }
  });

  it.each(['max_quadras', 'max_usuarios'])('bloqueia downgrade com excesso em %s', async field => {
    await db.runAsync('UPDATE Arenas SET plano_id = 2 WHERE id = 1');
    await db.runAsync(`UPDATE PlanosSaaS SET ${field} = 1 WHERE id = 1`);
    if (field === 'max_quadras') await db.runAsync("INSERT INTO Quadras(tenant_id,nome,status,preco_base) VALUES(1,'Excedente','Ativa',10000)");
    const res = await change({ plano_id: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(field === 'max_quadras' ? '2 quadras ativas' : '3 usuários ativos da equipe');
    expect(res.body.error).toContain('O plano Basic permite até 1');
    expect((await db.getAsync('SELECT COUNT(*) AS n FROM FaturasSaaS')).n).toBe(0);
    await db.runAsync("DELETE FROM Quadras WHERE nome = 'Excedente'");
  });

  it('não aplica desconto anual inventado nem aceita ciclos desconhecidos ou Enterprise', async () => {
    await db.runAsync('UPDATE PlanosSaaS SET valor_anual = 0 WHERE id = 2');
    expect((await change({ plano_id: 2, ciclo: 'anual' })).status).toBe(409);
    expect((await change({ plano_id: 2, ciclo: 'semanal' })).status).toBe(400);
    expect((await change({ plano_id: 3 })).status).toBe(409);
  });

  it('recusa troca por recepcionista', async () => {
    expect((await change({ plano_id: 2 }, await login(app, actors.receptionist))).status).toBe(403);
  });

  it('falha de geração mantém fatura para retomada sem duplicar', async () => {
    const original = billing.gerarPixFaturaSaaS;
    billing.gerarPixFaturaSaaS = async () => { throw new Error('Provedor indisponível'); };
    let failed;
    try { failed = await change({ plano_id: 2 }); } finally { billing.gerarPixFaturaSaaS = original; }
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(failed.body.fatura_id).toBeTruthy();
    const retry = await change({ plano_id: 2 });
    expect(retry.status).toBe(200);
    expect(retry.body.fatura_id).toBe(failed.body.fatura_id);
    expect((await arena()).plano_id).toBe(1);
  });
});
