const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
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
