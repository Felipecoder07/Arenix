const request = require('supertest');
const f = require('./helpers/securityFixture.cjs');
const { db, auth, actors, PASSWORD } = f;
const app = require('../src/app');
const dates = require('../src/utils/dateUtils');
const closing = require('../src/services/arenaClosureService');

const route = '/api/auth/conta';
const closeRoute = '/api/arenas/encerramento';
const preview = session => auth(request(app).get(route), session);
const send = (session, endpoint, body) => auth(request(app).post(route + endpoint), session).send(body);
const erase = (session, review, body = {}) => send(session, '/exclusao', { revisao: review, senha_atual: PASSWORD, ...body });
const offer = (session, to = actors.manager, arena_id = 1) => send(session, '/titularidade', { arena_id, destinatario_id: to, senha_atual: PASSWORD });
const decide = (session, id, acao, senha_atual = PASSWORD) => send(session, `/titularidade/${id}`, { acao, senha_atual });
const me = session => auth(request(app).get('/api/auth/me'), session);
const loginPersonal = async actor => {
  const res = await request(app).post(route + '/sessao').send({ email: `u${actor}@example.test`, senha: PASSWORD }).expect(200);
  const cookies = res.headers['set-cookie'].map(cookie => cookie.split(';')[0]);
  return { cookie: cookies.join('; '), csrf: cookies.find(cookie => cookie.startsWith('cm_csrf=')).split('=')[1] };
};
let owner;

beforeAll(f.initialize);
beforeEach(async () => {
  await db.runAsync('DELETE FROM FaturasSaaS');
  await f.seed();
  await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1),(2,4)');
  owner = await f.login(app);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(f.close);

it.each([actors.manager, actors.receptionist])('CONTA-01 equipe %s exclui apenas a própria identidade e encerra todas as sessões', async actor => {
  const session = await f.login(app, actor);
  const another = await f.login(app, actor);
  await db.runAsync('UPDATE Reservas SET criado_por=? WHERE id=1', [actor]);
  await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo,registrado_por) VALUES (1,2500,'Dinheiro',?)", [actor]);
  await db.runAsync("INSERT INTO ExternalIdentities(provider,subject,usuario_id) VALUES ('google','verified-staff',?)", [actor]);
  await require('../src/services/recoveryService').createChallenge(actor);
  const state = (await preview(session).expect(200)).body;
  expect(state.pode_excluir).toBe(true);
  const deleted = await erase(session, state.revisao).expect(200);
  expect(deleted.headers['set-cookie'].join()).toMatch(/cm_session=;/);
  await me(session).expect(401);
  await me(another).expect(401);
  await me(owner).expect(200);
  expect(await db.getAsync('SELECT criado_por FROM Reservas WHERE id=1')).toEqual({ criado_por: actor });
  expect(await db.getAsync('SELECT registrado_por,valor FROM Pagamentos WHERE reserva_id=1')).toEqual({ registrado_por:actor,valor:2500 });
  expect(await db.getAsync('SELECT ativo,nome,tenant_id,email FROM Usuarios WHERE id=?',[actor]))
    .toMatchObject({ ativo:0,nome:'Conta removida',tenant_id:null,email:expect.stringMatching(/@invalid\.local$/) });
  expect(await db.getAsync('SELECT 1 FROM ExternalIdentities WHERE usuario_id=?',[actor])).toBeUndefined();
  expect(await db.getAsync('SELECT 1 FROM RecoveryChallenges WHERE usuario_id=?',[actor])).toBeUndefined();
  const master = await f.login(app,actors.master);
  await auth(request(app).patch(`/api/saas/usuarios/${actor}/status`),master).send({ ativo:1 }).expect(409);
});

it('CONTA-02 e CONTA-03 distingue administrador comum, titular e arena legada', async () => {
  await db.runAsync("UPDATE Usuarios SET perfil='Administrador' WHERE id=6");
  const admin = await f.login(app, actors.manager);
  expect((await preview(admin).expect(200)).body.pode_excluir).toBe(true);
  await auth(request(app).patch('/api/saas/usuarios/1/status'),await f.login(app,actors.master)).send({ativo:0}).expect(409);
  await db.runAsync('DELETE FROM ResponsaveisCadastroArena WHERE arena_id=1');
  const state = (await preview(admin).expect(200)).body;
  expect(state.impedimentos).toMatchObject([{ tipo:'titularidade_nao_verificada',arena_id:1 }]);
  await erase(admin,state.revisao).expect(409);
});

it.each([1,0])('CONTA-04 titular de arena com status %s e assinatura cancelada continua protegido', async status => {
  await db.runAsync("UPDATE Arenas SET status=?,assinatura_encerra_em='2000-01-01',assinatura_cancelada_em='2000-01-01T00:00:00Z' WHERE id=1", [status]);
  const state = (await preview(owner).expect(200)).body;
  expect(state.impedimentos).toMatchObject([{ arena_id:1,tipo:'transferir_ou_encerrar' }]);
  await erase(owner,state.revisao).expect(409);
});

it('CONTA-05, 06 e 37 mostram os impedimentos e liberam exclusão só após a conclusão', async () => {
  vi.spyOn(dates,'getTodayString').mockReturnValue('2030-01-12');
  await db.runAsync("UPDATE Arenas SET trial_expira_em='2030-01-20' WHERE id=1");
  await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES (1,2500,'Dinheiro')");
  await db.runAsync("UPDATE Reservas SET grupo_id='second-group' WHERE id=2");
  await db.runAsync("INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo) VALUES (2,'991',10000,'Pendente','Pix')");
  const { body: quote } = await auth(request(app).get(closeRoute),owner).expect(200);
  await auth(request(app).post(closeRoute),owner).send({ corte:quote.corte,revisao:quote.revisao,senha_atual:PASSWORD }).expect(200);
  let result = (await preview(owner).expect(200)).body;
  expect(result.impedimentos[0].detalhes).toEqual(expect.arrayContaining([
    { tipo:'data_corte',data:'2030-01-20' }, expect.objectContaining({ tipo:'devolucao_manual',reserva_id:1 }), { tipo:'pagamento',reserva_id:2 },
  ]));
  await auth(request(app).post(closeRoute+'/reservas/1/estorno'),owner).send({ senha_atual:PASSWORD,comprovante:'TESTE-123456' }).expect(200);
  await db.runAsync("UPDATE TransacoesGateway SET status='Expirado' WHERE gateway_ref='991'");
  await closing.processClosures(1);
  result = (await preview(owner).expect(200)).body;
  expect(result.impedimentos[0].detalhes).toEqual([{ tipo:'data_corte',data:'2030-01-20' }]);
  await erase(owner,result.revisao).expect(409);
  dates.getTodayString.mockReturnValue('2030-01-20');
  await closing.processClosures(1);
  expect((await closing.find(1)).finalizado_em).toBeTruthy();
  const restricted = await loginPersonal(actors.admin);
  await auth(request(app).get('/api/reservas/grade?data=2030-01-20'),restricted).expect(403);
  const ready = (await preview(restricted).expect(200)).body;
  expect(ready.pode_excluir).toBe(true);
  await erase(restricted,ready.revisao).expect(200);
  expect(await db.getAsync('SELECT status FROM Reservas WHERE id=1')).toEqual({ status:'Cancelada' });
});

it('CONTA-07 verifica todas as titularidades vinculadas ao ID da conta', async () => {
  await db.runAsync('UPDATE ResponsaveisCadastroArena SET usuario_id=1 WHERE arena_id=2');
  const original = (await preview(owner).expect(200)).body;
  expect(original.impedimentos.map(i=>i.arena_id)).toEqual([1,2]);
  await db.runAsync('UPDATE Arenas SET status=-1 WHERE id=1');
  const legacy = (await preview(owner).expect(200)).body;
  expect(legacy.impedimentos[0]).toMatchObject({ tipo:'remocao_legada',arena_id:1 });
  await db.runAsync(`INSERT INTO ArenaClosures(tenant_id,usuario_id,corte,solicitado_em,finalizado_em,revisao)
    VALUES (1,1,'2030-01-12','2030-01-12','2030-01-12','fixture')`);
  const state = (await preview(owner).expect(200)).body;
  expect(state.impedimentos.map(i=>i.arena_id)).toEqual([2]);
  await erase(owner,state.revisao).expect(409);
});

it('CONTA-08 e 13 exige aceite, troca titularidade e libera a exclusão anterior', async () => {
  const manager = await f.login(app,actors.manager);
  const { body } = await offer(owner).expect(200);
  const id = body.transferencias[0].id;
  expect((await db.getAsync('SELECT usuario_id FROM ResponsaveisCadastroArena WHERE arena_id=1')).usuario_id).toBe(1);
  await decide(manager,id,'aceitar','errada').expect(403);
  await decide(await f.login(app,actors.otherAdmin),id,'aceitar').expect(404);
  expect((await decide(manager,id,'aceitar').expect(200)).body).toEqual({ novo_login:true });
  await me(manager).expect(401);
  const newOwner = await f.login(app,actors.manager);
  expect((await preview(newOwner).expect(200)).body.pode_excluir).toBe(false);
  await auth(request(app).get(closeRoute),owner).expect(403);
  await decide(newOwner,id,'aceitar').expect(404);
  const state = (await preview(owner).expect(200)).body;
  await erase(owner,state.revisao).expect(200);
  await auth(request(app).get(closeRoute),newOwner).expect(200);
});

it.each([actors.otherManager,actors.receptionist,actors.admin,actors.owner])('CONTA-09 rejeita destinatário inelegível %s', async target => {
  await offer(owner,target).expect(400);
  expect(await db.getAsync('SELECT 1 FROM ArenaOwnershipTransfers')).toBeUndefined();
});

it('CONTA-10 permite recusar ou cancelar e invalida ofertas substituídas ou vencidas', async () => {
  const manager = await f.login(app,actors.manager);
  const first = (await offer(owner).expect(200)).body.transferencias[0].id;
  const second = (await offer(owner).expect(200)).body.transferencias[0].id;
  await decide(manager,first,'aceitar').expect(404);
  await decide(manager,second,'recusar').expect(200);
  const next = (await offer(owner).expect(200)).body.transferencias[0].id;
  await decide(owner,next,'cancelar').expect(200);
  const next2 = (await offer(owner).expect(200)).body.transferencias[0].id;
  await db.runAsync('UPDATE ArenaOwnershipTransfers SET expires=0 WHERE id=?',[next2]);
  await decide(manager,next2,'aceitar').expect(404);
});

it('CONTA-11 e 12 revalida o papel e impede aceite depois de iniciar o encerramento', async () => {
  const id = (await offer(owner).expect(200)).body.transferencias[0].id;
  await db.runAsync("UPDATE Usuarios SET perfil='Recepcionista' WHERE id=6");
  await decide(await f.login(app,actors.manager),id,'aceitar').expect(409);
  await db.runAsync("UPDATE Usuarios SET perfil='Gerente' WHERE id=6");
  const manager = await f.login(app,actors.manager);
  await auth(request(app).post('/api/usuarios/transferir-administracao'),owner).send({usuario_id:6,senha_atual:PASSWORD}).expect(409);
  const { body } = await auth(request(app).get(closeRoute),owner).expect(200);
  await auth(request(app).post(closeRoute),owner).send({ corte:body.corte,revisao:body.revisao,senha_atual:PASSWORD }).expect(200);
  await decide(manager,id,'aceitar').expect(404);
});

it('CONTA-14 a 16 e 27 remove acesso à arena preservando a conta pessoal e outros vínculos', async () => {
  const employee = await f.login(app,actors.manager);
  await db.runAsync("INSERT INTO Clientes(id,tenant_id,nome) VALUES (4,2,'Vínculo pessoal de teste')");
  await db.runAsync('INSERT INTO ClientMemberships(usuario_id,tenant_id,cliente_id,verified) VALUES (6,2,4,1)');
  await auth(request(app).delete('/api/usuarios/1'),owner).expect(400);
  await auth(request(app).delete('/api/usuarios/9'),owner).expect(404);
  await auth(request(app).delete('/api/usuarios/6'),owner).expect(200);
  await me(employee).expect(401);
  const own = await loginPersonal(actors.manager);
  await me(own).expect(403);
  const access = (await preview(own).expect(200)).body;
  expect(access.equipe).toBeNull();
  expect(access.vinculos_cliente).toMatchObject([{id:2}]);
  await erase(own,access.revisao).expect(200);
});

it('CONTA-17, 19 e 21 rejeita prova inválida, CSRF ausente, outro perfil e prévia antiga', async () => {
  const staff = await f.login(app,actors.manager);
  const state = (await preview(staff).expect(200)).body;
  await request(app).post(route+'/exclusao').set('Cookie',staff.cookie).send({ senha_atual:PASSWORD,revisao:state.revisao }).expect(403);
  for (const bad of ['', 'x'.repeat(73), 'errada']) await erase(staff,state.revisao,{ senha_atual:bad }).expect(403);
  await preview(await f.login(app,actors.owner)).expect(403);
  await preview(await f.login(app,actors.master)).expect(403);
  await db.runAsync("INSERT INTO Clientes(id,tenant_id,nome) VALUES (4,2,'Vínculo pessoal de teste')");
  await db.runAsync('INSERT INTO ClientMemberships(usuario_id,tenant_id,cliente_id,verified) VALUES (6,2,4,1)');
  await erase(staff,state.revisao).expect(409);
  await me(staff).expect(200);
});

it('CONTA-23 e 24 mantém a conta bloqueada se o processamento falhar e conclui na retentativa', async () => {
  const staff = await f.login(app,actors.manager);
  const state = (await preview(staff).expect(200)).body;
  const auditCount = () => db.getAsync("SELECT COUNT(*) AS total FROM LogsAuditoria WHERE evento='Conta de gestão excluída' AND usuario_id=6");
  const previousCount = (await auditCount()).total;
  const run = db.runAsync.bind(db);
  const failure = vi.spyOn(db,'runAsync').mockImplementation((sql,args) => args?.includes('Conta de gestão excluída')
    ? Promise.reject(new Error('falha de auditoria')) : run(sql,args));
  await erase(staff,state.revisao).expect(503);
  await me(staff).expect(401);
  expect(await db.getAsync('SELECT account_deleted_at FROM Usuarios WHERE id=6')).toEqual({ account_deleted_at:null });
  expect((await auditCount()).total).toBe(previousCount);
  failure.mockRestore();
  const { flush } = require('../src/services/privacyDeletion');
  await Promise.all([flush(),flush()]);
  expect((await auditCount()).total).toBe(previousCount + 1);
  expect(await db.getAsync('SELECT 1 FROM PrivacyPending')).toBeUndefined();
  await me(staff).expect(401);
});

it('CONTA-26 e 31 reutiliza o endereço apenas em uma identidade nova, sem restaurar a equipe anterior', async () => {
  const staff = await f.login(app,actors.manager);
  const state = (await preview(staff).expect(200)).body;
  const challenge = await require('../src/services/recoveryService').createChallenge(actors.manager);
  await erase(staff,state.revisao).expect(200);
  await request(app).post('/api/auth/reset-password').send({token:challenge,novaSenha:'SenhaNova123!'}).expect(400);
  await request(app).post(route+'/sessao').send({email:'u6@example.test',senha:PASSWORD}).expect(401);
  const created = await request(app).post('/api/auth/register').send({nome:'Nova conta',email:'u6@example.test',senha:PASSWORD,perfil:'Cliente'}).expect(201);
  expect(created.body.id).not.toBe(actors.manager);
  const user = await db.getAsync('SELECT perfil,tenant_id FROM Usuarios WHERE id=?',[created.body.id]);
  expect(user).toEqual({perfil:'Cliente',tenant_id:null});
  expect(await db.getAsync('SELECT 1 FROM ClientMemberships WHERE usuario_id=?',[created.body.id])).toBeUndefined();
});
