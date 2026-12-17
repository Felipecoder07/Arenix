const request = require('supertest');
const app = require('../src/app');
const { executarLimpezaFantasmas } = require('../src/jobs/limpezaFantasmas');
const { liquidarFaturaSaaS } = require('../src/services/saasBillingService');
const mail = require('../src/services/emailService');
const fixture = require('./helpers/securityFixture.cjs');

const { db, auth, actors } = fixture;
let master;

beforeAll(fixture.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM ConvitesAtivacao');
  await db.runAsync('DELETE FROM ResponsaveisCadastroArena');
  await db.runAsync('DELETE FROM FaturasSaaS');
  await db.runAsync('DELETE FROM LogsAuditoria');
  await fixture.seed();
  master = await fixture.login(app, actors.master);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(fixture.close);

function masterRequest(method, path) {
  return auth(request(app)[method](`/api/saas${path}`), master);
}

it.each([
  ['America/Sao_Paulo', ['Antes da meia-noite local', 'Após a virada UTC', 'Antes da virada UTC', 'Início em São Paulo'], 1],
  ['America/Manaus', ['Início do dia seguinte em São Paulo', 'Antes da meia-noite local', 'Após a virada UTC', 'Antes da virada UTC'], 2],
  [undefined, ['Antes da virada UTC', 'Início em São Paulo', 'Dia anterior local'], 0],
])('aplica o período da auditoria à lista, aos totais e à exportação em %s', async (zone, expected, financial) => {
  const admin = await fixture.login(app, actors.admin);
  await db.runAsync(`INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes,criado_em) VALUES
    (1,1,'Status de Quadra','Dia anterior local','2025-12-16 02:59:59'),
    (1,1,'Status de Quadra','Início em São Paulo','2025-12-16 03:00:00'),
    (1,1,'Status de Quadra','Antes da virada UTC','2025-12-16 23:59:59'),
    (1,1,'Pagamento Registrado','Após a virada UTC','2025-12-17 00:00:00'),
    (1,1,'Status de Quadra','Antes da meia-noite local','2025-12-17 02:59:59'),
    (1,1,'Pagamento Registrado','Início do dia seguinte em São Paulo','2025-12-17 03:00:00'),
    (1,1,'Status de Quadra','Início do dia seguinte em Manaus','2025-12-17 04:00:00'),
    (2,4,'Pagamento Registrado','Registro de outra arena','2025-12-17 00:15:00')`);
  const period = { data_inicio: '2025-12-16', data_fim: '2025-12-16', ...(zone ? { fuso_horario: zone } : {}) };
  const audit = query => auth(request(app).get('/api/auditoria'), admin).query({ ...period, ...query }).expect(200);
  const { body } = await audit({});
  expect(body.logs.map(row => row.detalhes)).toEqual(expected);
  expect(body).toMatchObject({ totalRegistros: expected.length, totalPaginas: 1, estatisticas: {
    total: expected.length, financeiro: financial, cadastrais: expected.length - financial,
  } });
  const filtered = { evento: 'Registro de pagamento', busca: 'Após a virada' };
  const { body: onlyPayments } = await audit(filtered);
  const { body: exported } = await audit({ ...filtered, exportar: 'true' });
  expect(onlyPayments.logs.map(row => row.detalhes)).toEqual(zone ? ['Após a virada UTC'] : []);
  expect(exported).toEqual(onlyPayments.logs);
  expect(onlyPayments.estatisticas).toEqual(body.estatisticas);
});

it('mantém os limites do período ao paginar e durante a meia-noite pulada pelo horário de verão', async () => {
  const admin = await fixture.login(app, actors.admin);
  await db.runAsync(`WITH RECURSIVE sequencia(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM sequencia WHERE n<21)
    INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes,criado_em)
    SELECT 1,1,'Status de Quadra','Quadra ' || n,datetime('2018-11-04 03:00:00', '+' || (n-1) || ' seconds') FROM sequencia`);
  await db.runAsync(`INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes,criado_em) VALUES
    (1,1,'Status de Quadra','Antes do dia local','2018-11-04 02:59:59'),
    (1,1,'Status de Quadra','Depois do dia local','2018-11-05 02:00:00')`);
  const period = { data_inicio: '2018-11-04', data_fim: '2018-11-04', fuso_horario: 'America/Sao_Paulo' };
  const audit = query => auth(request(app).get('/api/auditoria'), admin).query({ ...period, ...query }).expect(200);
  const { body: first } = await audit({ pagina: 1 });
  const { body: second } = await audit({ pagina: 2 });
  const { body: exported } = await audit({ exportar: 'true' });
  expect(first).toMatchObject({ totalRegistros: 21, totalPaginas: 2, paginaAtual: 1 });
  expect(first.logs).toHaveLength(20);
  expect(second.logs.map(row => row.detalhes)).toEqual(['Quadra 1']);
  expect(exported).toEqual([...first.logs, ...second.logs]);
  const { body: reversed } = await audit({ data_inicio: '2018-11-05' });
  expect(reversed).toMatchObject({ logs: [], totalRegistros: 0 });
  const { body: until } = await audit({ data_inicio: '' });
  expect(until).toMatchObject({ totalRegistros: 22 });
});

it.each([
  { fuso_horario: 'America/Inexistente' },
  { fuso_horario: ['UTC', 'America/Sao_Paulo'] },
  { data_inicio: '2026-02-30' },
])('recusa parâmetros inválidos no filtro local de auditoria (%j)', async invalid => {
  const admin = await fixture.login(app, actors.admin);
  await auth(request(app).get('/api/auditoria'), admin).query({ fuso_horario: 'America/Sao_Paulo', ...invalid }).expect(400);
});

async function invoice(arena, gatewayRef = null) {
  const result = await db.runAsync(`INSERT INTO FaturasSaaS
    (tenant_id, plano_id, valor, status, data_vencimento, gateway_ref)
    VALUES (?, 1, 10000, 'Pendente', '2099-01-01', ?)`, [arena, gatewayRef]);
  return result.lastID;
}

it('mostra o login bem-sucedido mais recente de cada usuário da arena em UTC', async () => {
  await db.runAsync(`UPDATE Usuarios SET criado_em = '2025-01-01 01:00:00' WHERE tenant_id = 1`);
  await db.runAsync(`INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, criado_em) VALUES
    (1, ?, 'Login', '2025-01-02 10:20:30'),
    (1, ?, 'Login bem-sucedido', '2025-01-03 11:21:31'),
    (1, ?, 'Tentativa de login falha', '2025-01-04 12:22:32'),
    (2, ?, 'Login', '2025-01-05 13:23:33'),
    (1, ?, 'Login', '2025-01-05 14:24:34'),
    (2, ?, 'Login bem-sucedido', '2025-01-05 15:25:35')`,
  [actors.admin, actors.admin, actors.admin, actors.admin, actors.manager, actors.receptionist]);

  const { body } = await masterRequest('get', '/arenas/1').expect(200);
  expect(Object.fromEntries(body.usuarios.map(user => [user.id, user.lastAccess]))).toEqual({
    [actors.admin]: '2025-01-03T11:21:31.000Z',
    [actors.manager]: '2025-01-05T14:24:34.000Z',
    [actors.receptionist]: null,
  });
  expect(body.administradores).toMatchObject([{ id: String(actors.admin), lastAccess: '2025-01-03T11:21:31.000Z' }]);

  const manager = await fixture.login(app, actors.manager);
  await auth(request(app).get('/api/saas/arenas/1'), manager).expect(403);
});

it('atribui criação, edição, inspeção, plano e baixa manual à arena e ao Master responsáveis', async () => {
  const mailSend = vi.spyOn(mail, 'sendEmail').mockResolvedValue(true);
  const created = await masterRequest('post', '/arenas').send({
    nome: 'Arena Auditoria', email: 'audit@example.test', plano_id: 1,
  }).expect(201);
  const id = created.body.id;
  expect(mailSend).toHaveBeenCalledOnce();
  await masterRequest('put', `/arenas/${id}`).send({ nome: 'Arena Auditada' }).expect(200);
  await masterRequest('patch', `/arenas/${id}/plano`).send({ plano_id: 2 }).expect(200);
  await masterRequest('post', `/faturas/${await invoice(id)}/pagar`).expect(200);
  await masterRequest('get', `/arenas/${id}`).expect(200);

  const events = ['SaaS: Arena Criada', 'SaaS: Arena Editada', 'SaaS: Plano Alterado', 'SaaS: Fatura Paga', 'SaaS: Inspeção de Arena'];
  const { body: logs } = await masterRequest('get', '/auditoria').expect(200);
  const targetLogs = logs.filter(log => events.includes(log.evento));
  expect(targetLogs).toHaveLength(events.length);
  for (const evento of events) {
    expect(targetLogs).toContainEqual(expect.objectContaining({ evento, tenant_id: id, usuario_id: actors.master, arena_nome: 'Arena Auditada' }));
  }

  const target = await masterRequest('get', `/arenas/${id}`).expect(200);
  const foreign = await masterRequest('get', '/arenas/2').expect(200);
  for (const log of targetLogs) {
    expect(target.body.logs).toContainEqual(expect.objectContaining({ id: String(log.id), actor: 'User5' }));
    expect(foreign.body.logs).not.toContainEqual(expect.objectContaining({ id: String(log.id) }));
  }
});

it('oculta autoria e IP do Master na auditoria da arena e mantém a inspeção restrita ao Master', async () => {
  const admin = await fixture.login(app, actors.admin);
  const list = query => auth(request(app).get('/api/auditoria'), admin).query(query).expect(200);
  const edit = 'SaaS: Arena Editada';
  const inspection = 'SaaS: Inspeção de Arena';
  const masterIp = '203.0.113.17';

  await masterRequest('put', '/arenas/1').send({ nome: 'Arena Auditada' }).expect(200);
  await db.runAsync('UPDATE LogsAuditoria SET ip = ? WHERE evento = ? AND usuario_id = ?', [masterIp, edit, actors.master]);
  const { body: before } = await list({});
  await masterRequest('get', '/arenas/1').expect(200);

  const { body: global } = await masterRequest('get', '/auditoria').expect(200);
  const masterEdit = global.find(log => log.evento === edit);
  expect(masterEdit).toMatchObject({ tenant_id: 1, usuario_id: actors.master, usuario_nome: 'User5', ip: masterIp });
  expect(global).toContainEqual(expect.objectContaining({ evento: inspection, tenant_id: 1, usuario_id: actors.master }));

  const { body: tenant } = await list({});
  const masked = expect.objectContaining({ evento: edit, id: masterEdit.id, usuario_id: null, usuario_nome: null, ip: null });
  expect(tenant.logs).toContainEqual(masked);
  expect(tenant.logs).not.toContainEqual(expect.objectContaining({ evento: inspection }));
  expect(tenant.totalRegistros).toBe(before.totalRegistros);
  expect(tenant.estatisticas.total).toBe(before.estatisticas.total);
  expect((await list({ busca: 'Arena Editada' })).body.logs).toEqual([masked]);
  expect((await list({ evento: inspection })).body.logs).toEqual([]);

  const { body: exported } = await list({ exportar: 'true' });
  expect(exported).toContainEqual(masked);
  expect(exported).not.toContainEqual(expect.objectContaining({ evento: inspection }));
  for (const busca of ['User5', masterIp]) {
    expect((await list({ busca })).body.totalRegistros).toBe(0);
    expect((await list({ busca, exportar: 'true' })).body).toEqual([]);
  }
});

it('atribui limpeza automática e liquidação Pix às arenas corretas com autoria do sistema', async () => {
  const provider = vi.fn().mockRejectedValue(new Error('Unexpected provider call'));
  vi.stubGlobal('fetch', provider);
  const ghost = await db.runAsync(`INSERT INTO Arenas (nome, slug, status, motivo_bloqueio, criado_em)
    VALUES ('Arena abandonada', 'audit-ghost', 0, 'cadastro', '2020-01-01')`);

  expect(await executarLimpezaFantasmas()).toMatchObject({ processadas: 1, removidas: 1 });
  expect(await executarLimpezaFantasmas()).toMatchObject({ processadas: 0, removidas: 0 });
  await masterRequest('get', `/arenas/${ghost.lastID}`).expect(404);

  const payment = { id: 1001, status: 'approved', currency_id: 'BRL', collector_id: 123, transaction_amount: 100 };
  const ref = String(payment.id);
  const paidId = await invoice(2, ref);
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await liquidarFaturaSaaS(ref, payment)).toMatchObject({ sucesso: true, fatura_id: paidId });
  }
  expect(provider).not.toHaveBeenCalled();

  const { body: logs } = await masterRequest('get', '/auditoria').expect(200);
  const cleanup = logs.filter(log => log.evento === 'SaaS: Limpeza de Cadastro Fantasma');
  const settlement = logs.filter(log => log.evento === 'SaaS Billing: Fatura Liquidada');
  expect(cleanup).toMatchObject([{ tenant_id: ghost.lastID, arena_nome: 'Arena abandonada', usuario_nome: null }]);
  expect(settlement).toMatchObject([{ tenant_id: 2, arena_nome: 'Arena B', usuario_nome: null }]);
  const target = await masterRequest('get', '/arenas/2').expect(200);
  const foreign = await masterRequest('get', '/arenas/1').expect(200);
  expect(target.body.logs).toContainEqual(expect.objectContaining({ id: String(settlement[0].id), actor: 'Sistema' }));
  expect(foreign.body.logs).not.toContainEqual(expect.objectContaining({ id: String(settlement[0].id) }));
});
