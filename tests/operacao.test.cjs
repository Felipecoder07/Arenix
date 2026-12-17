const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { startSmtpInbox } = require('../backend/tests/helpers/smtpInbox.cjs');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { isolatedService, startIsolatedServer } = require('./fixtures/service.cjs');
const sqlite = createRequire(path.resolve(__dirname, '../backend/package.json'))('sqlite3');

const bootstrap = 'backend/scripts/bootstrap_master.cjs';
const backup = 'backend/scripts/backup_db.js';
const readiness = 'backend/scripts/check_local_readiness.js';
const fileDigest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function useDatabase(file, mode, action) {
  const db = await new Promise((resolve, reject) => {
    const connection = new sqlite.Database(file, mode, error => error ? reject(error) : resolve(connection));
  });
  try {
    return await action(Object.fromEntries(['exec', 'get', 'run'].map(method => [method, promisify(db[method].bind(db))])));
  } finally {
    await promisify(db.close.bind(db))();
  }
}

test('recusa backup sem banco, banco parcial e arquivo inválido', async t => {
  const fixture = await isolatedService(t);
  const dataFile = path.join(fixture.env.APP_DATA_DIR, 'courtmanager.sqlite');
  await assert.rejects(fixture.run(backup), { code: 1 });
  await assert.rejects(fs.stat(dataFile), { code: 'ENOENT' });
  await assert.rejects(fs.stat(fixture.env.BACKUP_DIR), { code: 'ENOENT' });

  await fs.mkdir(fixture.env.APP_DATA_DIR);
  await useDatabase(dataFile, sqlite.OPEN_READWRITE | sqlite.OPEN_CREATE,
    db => db.exec('CREATE TABLE Arenas(id INTEGER); CREATE TABLE Usuarios(id INTEGER);'));
  await assert.rejects(fixture.run(backup), { code: 1 });
  assert.deepEqual(await fs.readdir(fixture.env.BACKUP_DIR), []);

  await fs.writeFile(dataFile, 'banco inválido');
  await assert.rejects(fixture.run(backup), { code: 1 });
  assert.deepEqual(await fs.readdir(fixture.env.BACKUP_DIR), []);
});

test('readiness usa o diretório do serviço e identifica configuração de proxy inválida', async t => {
  const fixture = await isolatedService(t);
  await fixture.run(bootstrap);
  const result = JSON.parse((await fixture.run(readiness, {}, ['--service-env'])).stdout);
  assert.equal(result.databaseIntegrity, true);
  assert.equal(result.configuration.runtimeValidated, true);
  assert.equal(result.productionApproved, false);

  await assert.rejects(fixture.run(readiness, { TRUST_PROXY: 'proxy-invalido' }, ['--service-env']), error => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).configuration.runtimeValidated, false);
    return true;
  });
});

test('restaura backup, upload, segredo cifrado e login Master com a origem intacta', async t => {
  const fixture = await isolatedService(t);
  const output = await fixture.run(bootstrap);
  assert.match(output.stdout, /created/);
  const source = path.join(fixture.env.APP_DATA_DIR, 'courtmanager.sqlite');
  const encrypted = await fixture.encryptFixture('credencial-ficticia-de-restauracao');
  await useDatabase(source, sqlite.OPEN_READWRITE,
    db => db.run('INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES (?,?)', ['mp_client_secret', encrypted]));
  const before = await fileDigest(source);

  await Promise.all([fixture.run(backup), fixture.run(backup)]);
  assert.equal(await fileDigest(source), before);
  const copies = await fs.readdir(fixture.env.BACKUP_DIR);
  assert.equal(copies.length, 2);
  for (const file of copies) {
    assert.match(file, /^backup_.*\.sqlite$/);
    const integrity = await useDatabase(path.join(fixture.env.BACKUP_DIR, file), sqlite.OPEN_READONLY,
      db => db.get('PRAGMA integrity_check'));
    assert.equal(integrity.integrity_check, 'ok');
  }

  const restore = path.join(fixture.cwd, 'restaurado');
  const uploads = path.join(fixture.cwd, 'uploads-restaurados');
  await Promise.all([fs.mkdir(restore), fs.mkdir(uploads), fs.mkdir(fixture.env.UPLOADS_DIR)]);
  await fs.copyFile(path.join(fixture.env.BACKUP_DIR, copies[0]), path.join(restore, 'courtmanager.sqlite'));
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1EkAAAAASUVORK5CYII=', 'base64');
  const originalImage = path.join(fixture.env.UPLOADS_DIR, 'arena.png');
  await fs.writeFile(originalImage, image);
  await fs.copyFile(originalImage, path.join(uploads, 'arena.png'));

  const restoredConfig = { APP_DATA_DIR: restore, UPLOADS_DIR: uploads };
  const checked = JSON.parse((await fixture.run(readiness, restoredConfig, ['--service-env'])).stdout);
  assert.deepEqual(checked.encryption, { readable: true, scanned: 1, pendingMigration: 0 });

  await startIsolatedServer(fixture, restoredConfig, async base => {
    const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, 'OK');
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Origin: fixture.origin },
      body: JSON.stringify({ email: fixture.env.BOOTSTRAP_MASTER_EMAIL, senha: fixture.env.BOOTSTRAP_MASTER_PASSWORD })
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).usuario.perfil, 'SuperAdmin');
    const session = login.headers.getSetCookie().find(cookie => cookie.startsWith('cm_session='));
    assert.match(session, /HttpOnly/i);
    assert.match(session, /Secure/i);
    const upload = await fetch(`${base}/uploads/arena.png`, { signal: AbortSignal.timeout(5000) });
    assert.equal(upload.status, 200);
    assert.deepEqual(Buffer.from(await upload.arrayBuffer()), image);
  });
});

test('serviço reinicia sobre a mesma base e mantém o provisionamento e a saúde', async t => {
  const fixture = await isolatedService(t);
  await fixture.run(bootstrap);
  const dataFile = path.join(fixture.env.APP_DATA_DIR, 'courtmanager.sqlite');
  const master = () => useDatabase(dataFile, sqlite.OPEN_READONLY,
    db => db.get("SELECT id, email FROM Usuarios WHERE perfil='SuperAdmin'"));
  const original = await master();
  for (let attempt = 0; attempt < 2; attempt++) {
    await startIsolatedServer(fixture, {}, async base => {
      assert.equal((await fetch(base + '/api/health', { signal: AbortSignal.timeout(5000) })).status, 200);
      assert.deepEqual(await master(), original);
    });
  }
});

test('rotação via CLI valida a cópia, muda a chave e fica idempotente', async t => {
  const fixture = await isolatedService(t);
  await fixture.run(bootstrap);
  const source = path.join(fixture.env.APP_DATA_DIR, 'courtmanager.sqlite');
  const value = await fixture.encryptFixture('credencial-ficticia-para-rotacao');
  await useDatabase(source, sqlite.OPEN_READWRITE, db => db.run(
    "INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES ('mp_client_secret',?)", [value],
  ));
  await fixture.run(backup);
  const [name] = await fs.readdir(fixture.env.BACKUP_DIR);
  const copy = path.join(fixture.env.BACKUP_DIR, name);
  const originalHash = await fileDigest(source);
  const copyHash = await fileDigest(copy);
  const keys = { ...JSON.parse(fixture.env.SECRETS_KEYRING), next: randomBytes(32).toString('hex') };
  const environment = { SECRETS_KEYRING: JSON.stringify(keys), SECRETS_ACTIVE_KEY_ID: 'next' };
  const rotate = apply => fixture.run('backend/scripts/rotate_secrets.js', environment, ['--db', copy, ...(apply ? ['--apply'] : [])]);
  await rotate(false);
  assert.equal(await fileDigest(copy), copyHash);
  await rotate(true);
  const encrypted = () => useDatabase(copy, sqlite.OPEN_READONLY,
    db => db.get("SELECT valor FROM ConfiguracoesSaaS WHERE chave='mp_client_secret'"));
  const rotated = await encrypted();
  assert.notEqual(rotated.valor, value);
  await rotate(true);
  assert.deepEqual(await encrypted(), rotated);
  assert.equal(await fileDigest(source), originalHash);
});

async function captureSmtp(t) {
  const inbox = await startSmtpInbox();
  t.after(inbox.close);
  return inbox;
}

test('cron do serviço entrega comunicado agendado em SMTP local e recuperação usa a origem configurada', {
  timeout: 100000,
}, async t => {
  const fixture = await isolatedService(t);
  const smtp = await captureSmtp(t);
  await fixture.run(bootstrap);
  const smtpEnv = {
    EMAIL_HOST: '127.0.0.1', EMAIL_PORT: String(smtp.port),
    EMAIL_USER: 'arenix-smtp@example.test', EMAIL_PASS: 'fixture-smtp',
  };
  const dataFile = path.join(fixture.env.APP_DATA_DIR, 'courtmanager.sqlite');
  const target = 'gestor-smtp@example.test';
  await useDatabase(dataFile, sqlite.OPEN_READWRITE, async db => {
    await db.run("INSERT INTO Arenas(id,nome,slug,status) VALUES (41,'Arena SMTP','arena-smtp',1)");
    await db.run("INSERT INTO Usuarios(nome,email,perfil,tenant_id,senha_hash,ativo) VALUES ('Gestor SMTP',?,'Administrador',41,'fixture',1)", [target]);
  });
  await startIsolatedServer(fixture, smtpEnv, async base => {
    const send = async (route, body, headers = {}) => fetch(base + route, {
      method: 'POST', headers: { Origin: fixture.origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(7000),
    });
    const session = await send('/api/auth/login', {
      email: fixture.env.BOOTSTRAP_MASTER_EMAIL, senha: fixture.env.BOOTSTRAP_MASTER_PASSWORD,
    });
    assert.equal(session.status, 200);
    const cookies = session.headers.getSetCookie().map(line => line.split(';')[0]);
    const auth = { Cookie: cookies.join('; '), 'x-csrf-token': cookies.find(cookie => cookie.startsWith('cm_csrf=')).split('=')[1] };
    const announcement = await send('/api/saas/comunicados', {
      channel: 'email', audience: '41', message: 'Comunicado agendado de teste',
      scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    }, auth);
    assert.equal(announcement.status, 200);
    const { id } = await announcement.json();
    assert.equal((await send('/api/auth/forgot-password', { email: fixture.env.BOOTSTRAP_MASTER_EMAIL })).status, 200);
    const waitFor = async (check, timeout) => {
      const until = Date.now() + timeout;
      do {
        const value = await check();
        if (value) return value;
        await delay(250);
      } while (Date.now() < until);
      assert.fail('Entrega SMTP de teste não observada.');
    };
    const reset = await waitFor(() => smtp.messages.find(item => item.recipient === fixture.env.BOOTSTRAP_MASTER_EMAIL), 8000);
    const resetUrl = reset.body.replace(/=\n/g, '').replace(/=3D/g, '=').match(/https:\/\/[^\s]+\/redefinir-senha\?token=[A-Za-z0-9_-]+&master=1/)?.[0];
    assert.ok(resetUrl);
    assert.equal(new URL(resetUrl).origin, fixture.origin);
    assert.equal(smtp.messages.filter(item => item.recipient === target).length, 0);
    await useDatabase(dataFile, sqlite.OPEN_READWRITE, db => db.run(
      "UPDATE ComunicadosSaaS SET agendado_em=datetime('now','-1 minute') WHERE id=?", [id],
    ));
    await waitFor(async () => {
      const delivery = await useDatabase(dataFile, sqlite.OPEN_READONLY, db => db.get(
        'SELECT estado FROM ComunicadoEntregas WHERE comunicado_id=? AND email=?', [id, target],
      ));
      return delivery?.estado === 'enviado';
    }, 70000);
    const deliveries = smtp.messages.filter(item => item.recipient === target);
    assert.equal(deliveries.length, 1);
    assert.match(deliveries[0].body, /Comunicado agendado de teste/);
  });
});
