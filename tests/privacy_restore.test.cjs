const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { isolatedService, startIsolatedServer } = require('./fixtures/service.cjs');

const backend = createRequire(path.resolve(__dirname, '../backend/package.json'));
const sqlite = backend('sqlite3');
const bcrypt = backend('bcrypt');
const email = 'conta-restauracao@example.test';
const password = 'SomenteTeste!123';
const dbName = 'courtmanager.sqlite';
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1EkAAAAASUVORK5CYII=', 'base64');

async function database(filename, work) {
  const connection = await new Promise((resolve, reject) => {
    const db = new sqlite.Database(filename, sqlite.OPEN_READWRITE, error => error ? reject(error) : resolve(db));
  });
  try { return await work(Object.fromEntries(['run','get','exec'].map(method => [method,promisify(connection[method].bind(connection))]))); }
  finally { await promisify(connection.close.bind(connection))(); }
}

async function setup(t, role = 'Gerente', beforeAccount) {
  const fixture = await isolatedService(t);
  await fixture.run('backend/scripts/bootstrap_master.cjs');
  const source = path.join(fixture.env.APP_DATA_DIR,dbName);
  const encoded = await bcrypt.hash(password,4);
  await database(source,async db => {
    await db.exec(`INSERT INTO Arenas (id,nome,slug,status) VALUES (41,'Arena de teste','arena-privacidade',1);
      INSERT INTO Clientes(id,tenant_id,nome,email,avatar_url) VALUES (61,41,'Pessoa de teste','${email}','/uploads/fixture-avatar.png');`);
    await beforeAccount?.(fixture);
    await db.run('INSERT INTO Usuarios(id,tenant_id,nome,email,perfil,senha_hash) VALUES (42,41,?,?,?,?)', ['Pessoa de teste',email,role,encoded]);
    if (role === 'Cliente') {
      await db.run('INSERT INTO ClientMemberships(usuario_id,tenant_id,cliente_id,verified) VALUES (42,41,61,1)');
      await db.run(`INSERT INTO PrivacyPersonalUploads(digest,subject) SELECT ?,privacy_subject FROM Usuarios WHERE id=42`,
        [createHash('sha256').update('fixture-avatar.png').digest('hex')]);
    }
  });
  return { ...fixture, source };
}

function http(fixture, base, endpoint, body, session) {
  const headers = { Origin:fixture.origin };
  if (body) headers['Content-Type'] = 'application/json';
  if (session) { headers.Cookie = session.cookie; headers['x-csrf-token'] = session.csrf; }
  return fetch(base + endpoint,{ method:body ? 'POST' : 'GET',headers,body:body && JSON.stringify(body),signal:AbortSignal.timeout(6000) });
}

test('GGL-05 bloqueia a identidade Google pendente, após reinício e após restaurar os backups', async t => {
  let withoutAccount;
  const fixture = await setup(t, 'Cliente', async isolated => {
    withoutAccount = await backup(isolated, 'antes-da-conta-google');
  });
  const subject = 'fixture-identidade-google-sujeito';
  const googleFixture = path.join(__dirname, 'fixtures', 'googleIdentity.cjs').split(path.sep).join('/');
  const google = {
    NODE_OPTIONS: `--require "${googleFixture}"`,
    GOOGLE_CLIENT_ID: 'fixture-google-operacao', GOOGLE_FIXTURE_SUBJECT: subject, GOOGLE_FIXTURE_EMAIL: email,
  };
  const endpoint = '/api/public/tenant/arena-privacidade';
  const tryGoogle = (base, credential, senha) => http(fixture, base, endpoint + '/google', { credential, senha });
  const counts = filename => database(filename, db => db.get(`SELECT
    (SELECT COUNT(*) FROM Usuarios) AS accounts, (SELECT COUNT(*) FROM Clientes) AS clients,
    (SELECT COUNT(*) FROM ClientMemberships) AS memberships, (SELECT COUNT(*) FROM AuthSessions) AS sessions,
    (SELECT COUNT(*) FROM ExternalIdentities) AS identities`));
  const expectBlocked = async (base, filename) => {
    const before = await counts(filename);
    const denied = await tryGoogle(base, 'fixture-google-renovado');
    const cookieIssued = denied.headers.getSetCookie().some(cookie => /^cm_(session|csrf)=[^;]/.test(cookie));
    assert.deepEqual({ status: denied.status, cookieIssued, counts: await counts(filename) },
      { status: 403, cookieIssued: false, counts: before });
  };

  let early;
  const journalKey = path.join(fixture.env.PRIVACY_JOURNAL_DIR, 'integrity.key');
  await startIsolatedServer(fixture, google, async base => {
    const linked = await tryGoogle(base, 'fixture-google-original', password);
    assert.equal(linked.status, 200);
    assert.equal((await linked.json()).usuario.id, 42);
    const session = await login(fixture, base);
    early = await backup(fixture, 'antes-google');
    await fs.rename(journalKey, journalKey + '.fixture');
    try {
      const deletion = await http(fixture, base, endpoint + '/excluir-conta', { senha: password }, session);
      assert.equal(deletion.status, 503);
      assert.equal((await http(fixture, base, '/api/auth/me', null, session)).status, 401);
      await expectBlocked(base, fixture.source);
    } finally {
      await fs.rename(journalKey + '.fixture', journalKey);
    }
  });

  let late;
  await startIsolatedServer(fixture, google, async base => {
    assert.deepEqual(await database(fixture.source, db => db.get('SELECT ativo,account_deleted_at IS NOT NULL AS deleted FROM Usuarios WHERE id=42')),
      { ativo: 0, deleted: 1 });
    late = await backup(fixture, 'depois-google');
    await t.test('recusa na base de origem após concluir a exclusão pendente', () => expectBlocked(base, fixture.source));
  });

  const { payload } = await database(path.join(fixture.env.PRIVACY_JOURNAL_DIR, 'privacy.sqlite'),
    db => db.get('SELECT payload FROM Events ORDER BY position DESC LIMIT 1'));
  for (const value of [subject, email, 'fixture-google-original', 'fixture-google-renovado']) assert.equal(payload.includes(value), false);

  for (const [label, copy] of [['anterior', early], ['posterior', late], ['sem a conta original', withoutAccount]]) {
    await t.test(`recusa no backup ${label} restaurado`, async () => {
      const directory = await restore(fixture, copy, 'google-restaurado-' + label);
      await startIsolatedServer(fixture, { ...google, APP_DATA_DIR: directory },
        base => expectBlocked(base, path.join(directory, dbName)));
    });
  }
  await t.test('reconstrói o bloqueio com checkpoint atual e índice local ausente', async () => {
    const directory = await restore(fixture, late, 'google-sem-indice-local');
    const filename = path.join(directory, dbName);
    await database(filename, db => db.run('DROP TABLE PrivacyDeniedGoogleIdentities'));
    await startIsolatedServer(fixture, { ...google, APP_DATA_DIR: directory }, base => expectBlocked(base, filename));
  });
});

async function login(fixture, base, endpoint = '/api/auth/login') {
  const res = await http(fixture,base,endpoint,{ email,senha:password });
  assert.equal(res.status,200);
  const pairs = res.headers.getSetCookie().map(cookie => cookie.split(';')[0]);
  return { cookie:pairs.join('; '),csrf:pairs.find(pair => pair.startsWith('cm_csrf=')).split('=')[1] };
}

async function eraseStaff(fixture, base, session) {
  const preview = await http(fixture,base,'/api/auth/conta',null,session);
  assert.equal(preview.status,200);
  const { revisao } = await preview.json();
  return http(fixture,base,'/api/auth/conta/exclusao',{ senha_atual:password,revisao },session);
}

async function backup(fixture, name) {
  const directory = path.join(fixture.cwd,`${name}-backup`);
  await fixture.run('backend/scripts/backup_db.js',{ BACKUP_DIR:directory });
  const [copy] = await fs.readdir(directory);
  return path.join(directory,copy);
}

async function restore(fixture, copy, name) {
  const dirname = path.join(fixture.cwd, name);
  await fs.mkdir(dirname);
  await fs.copyFile(copy,path.join(dirname,dbName));
  return dirname;
}

const assertNoBoot = (fixture, overrides) => assert.rejects(startIsolatedServer(fixture,overrides,() => {
  assert.fail('A instância indevidamente iniciou o servidor.');
}), /encerrou com código/);

test('REST-04 e REST-13 bloqueiam restauração sem registro, com registro divergente ou com registro truncado', async t => {
  const fixture = await setup(t);
  const copy = await backup(fixture,'anterior');
  await startIsolatedServer(fixture,{},async base => assert.equal((await eraseStaff(fixture,base,await login(fixture,base))).status,200));
  const target = await restore(fixture,copy,'restaurado');
  await assertNoBoot(fixture,{ APP_DATA_DIR:target,PRIVACY_JOURNAL_DIR:path.join(fixture.cwd,'registro-ausente') });
  const alternate = path.join(fixture.cwd,'registro-adulterado');
  await fs.mkdir(alternate);
  const sourceJournal = fixture.env.PRIVACY_JOURNAL_DIR;
  for (const filename of ['privacy.sqlite','integrity.key','witness.json']) await fs.copyFile(path.join(sourceJournal,filename),path.join(alternate,filename));
  await database(path.join(alternate,'privacy.sqlite'),db => db.run("UPDATE Events SET payload='{}'"));
  await assertNoBoot(fixture,{ APP_DATA_DIR:target,PRIVACY_JOURNAL_DIR:alternate });
  await database(path.join(alternate,'privacy.sqlite'),db => db.run('DELETE FROM Events'));
  await assertNoBoot(fixture,{ APP_DATA_DIR:target,PRIVACY_JOURNAL_DIR:alternate });
  const checkpoint = await database(path.join(target,dbName),db=>db.get('SELECT signature FROM PrivacyRestoreState'));
  await database(path.join(alternate,'privacy.sqlite'),db=>db.run('UPDATE Head SET position=0,signature=?',[checkpoint.signature]));
  await assertNoBoot(fixture,{ APP_DATA_DIR:target,PRIVACY_JOURNAL_DIR:alternate });
  await startIsolatedServer(fixture,{ APP_DATA_DIR:target },async base => {
    assert.equal((await http(fixture,base,'/api/health')).status,200);
    assert.equal((await http(fixture,base,'/api/auth/login',{email,senha:password})).status,401);
  });
});

test('REST-05 não confirma exclusão sem registro e retoma o trabalho depois do reinício', async t => {
  const fixture = await setup(t);
  const key = path.join(fixture.env.PRIVACY_JOURNAL_DIR,'integrity.key');
  await startIsolatedServer(fixture,{},async base => {
    const session = await login(fixture,base);
    await fs.rename(key,`${key}.fixture`);
    try {
      assert.equal((await eraseStaff(fixture,base,session)).status,503);
      assert.equal((await http(fixture,base,'/api/auth/me',null,session)).status,401);
      assert.deepEqual(await database(fixture.source,db=>db.get('SELECT ativo,account_deleted_at FROM Usuarios WHERE id=42')),{ ativo:0,account_deleted_at:null });
      await assert.rejects(fixture.run('backend/scripts/backup_db.js'),{ code:1 });
    } finally { await fs.rename(`${key}.fixture`,key); }
  });
  for (let index=0;index<2;index++) await startIsolatedServer(fixture,{},async base => {
    assert.equal((await http(fixture,base,'/api/auth/login',{email,senha:password})).status,401);
    assert.ok((await database(fixture.source,db=>db.get('SELECT account_deleted_at FROM Usuarios WHERE id=42'))).account_deleted_at);
  });
  assert.deepEqual(await database(path.join(fixture.env.PRIVACY_JOURNAL_DIR,'privacy.sqlite'),db=>db.get('SELECT COUNT(*) AS total FROM Events')),{ total:1 });
});

test('REST-06 e REST-07 não liberam uma segunda instância nem atribuem uma exclusão pelo ID numérico', async t => {
  const fixture = await setup(t);
  const unrelated = await isolatedService(t);
  await unrelated.run('backend/scripts/bootstrap_master.cjs');
  const copy = await backup(fixture,'prévio');
  const target = await restore(fixture,copy,'isolado');
  await startIsolatedServer(fixture,{},async base => {
    await assertNoBoot(fixture,{ APP_DATA_DIR:target });
    assert.equal((await eraseStaff(fixture,base,await login(fixture,base))).status,200);
  });
  await assertNoBoot(fixture,{ APP_DATA_DIR:target,PRIVACY_JOURNAL_DIR:unrelated.env.PRIVACY_JOURNAL_DIR });
  // Representa uma identidade independente importada com o mesmo ID local.
  await database(path.join(target,dbName),db=>db.run('UPDATE Usuarios SET privacy_subject=lower(hex(randomblob(24))) WHERE id=42'));
  await startIsolatedServer(fixture,{ APP_DATA_DIR:target },async base => {
    assert.ok((await login(fixture,base)).cookie);
    assert.deepEqual(await database(path.join(target,dbName),db=>db.get('SELECT ativo,account_deleted_at FROM Usuarios WHERE id=42')),
      { ativo:1,account_deleted_at:null });
  });
});

test('REST-02, 03, 10 e 12 restauram atleta apagado, bloqueiam seu avatar e mantêm mídia e equipe legítimas', async t => {
  const fixture = await setup(t,'Cliente');
  await fs.mkdir(fixture.env.UPLOADS_DIR,{recursive:true});
  await fs.writeFile(path.join(fixture.env.UPLOADS_DIR,'fixture-avatar.png'),picture);
  await fs.writeFile(path.join(fixture.env.UPLOADS_DIR,'arena_capa_41_foto.png'),picture);
  let early,late,masterCookie;
  await startIsolatedServer(fixture,{},async base => {
    const session = await login(fixture,base);
    const master = await http(fixture,base,'/api/auth/login',{ email:fixture.env.BOOTSTRAP_MASTER_EMAIL,senha:fixture.env.BOOTSTRAP_MASTER_PASSWORD });
    masterCookie = master.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    assert.equal((await http(fixture,base,'/uploads/fixture-avatar.png')).status,200);
    early = await backup(fixture,'antes');
    assert.equal((await http(fixture,base,'/api/public/tenant/arena-privacidade/excluir-conta',{senha:password},session)).status,200);
    assert.equal((await http(fixture,base,'/uploads/fixture-avatar.png')).status,404);
    late = await backup(fixture,'depois');
  });
  for (const [name,copy] of [['antes',early],['depois',late]]) {
    const target = await restore(fixture,copy,`recuperado-${name}`);
    for (let restart=0;restart<2;restart++) await startIsolatedServer(fixture,{APP_DATA_DIR:target},async base => {
      assert.equal((await http(fixture,base,'/uploads/fixture-avatar.png')).status,404);
      assert.equal((await http(fixture,base,'/uploads/arena_capa_41_foto.png')).status,200);
      assert.equal((await http(fixture,base,'/api/auth/me',null,{cookie:masterCookie})).status,401);
      assert.equal((await http(fixture,base,'/api/auth/login',{email:fixture.env.BOOTSTRAP_MASTER_EMAIL,senha:fixture.env.BOOTSTRAP_MASTER_PASSWORD})).status,200);
      assert.equal((await http(fixture,base,'/api/auth/login',{email,senha:password})).status,401);
    });
    assert.deepEqual(await database(path.join(target,dbName),db=>db.get('SELECT COUNT(*) AS total FROM PrivacyDeniedUploads')),{total:1});
  }
});

for (const [description,change] of [
  ['transferência de titularidade',"INSERT INTO Usuarios(id,tenant_id,nome,email,perfil,senha_hash) VALUES (43,41,'Novo titular','novo@example.test','Administrador','fixture'); INSERT INTO ResponsaveisCadastroArena VALUES (41,43);"],
  ['encerramento definitivo',"INSERT INTO ArenaClosures(tenant_id,usuario_id,corte,solicitado_em,finalizado_em,revisao) VALUES (41,42,'2001-01-01','2001-01-01','2001-01-01','fixture'); UPDATE Arenas SET status=0 WHERE id=41;"],
]) {
  test(`REST-08/09 bloqueia cópia anterior a ${description} sem reconciliação comprovada`, async t => {
    const fixture = await setup(t);
    const copy = await backup(fixture,'desatualizado');
    await database(fixture.source,db=>db.exec(change));
    await startIsolatedServer(fixture,{},async base => assert.equal((await eraseStaff(fixture,base,await login(fixture,base,'/api/auth/conta/sessao'))).status,200));
    const target = await restore(fixture,copy,'copia-isolada');
    await assertNoBoot(fixture,{ APP_DATA_DIR:target });
    assert.deepEqual(await database(path.join(target,dbName),db=>db.get('SELECT restore_required FROM PrivacyRestoreState')),{ restore_required:1 });
  });
}
