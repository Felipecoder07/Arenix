const fs = require('node:fs/promises');
const path = require('node:path');
const { createHmac, randomBytes } = require('node:crypto');
const { promisify } = require('node:util');
const sqlite = require('sqlite3');
const { dataDir, uploadsDir } = require('../config/runtimePaths');

class PrivacyRestoreError extends Error {}

function within(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function directory({ create = false } = {}) {
  const configured = process.env.PRIVACY_JOURNAL_DIR;
  if (!configured || !path.isAbsolute(configured)) throw new PrivacyRestoreError('Configure PRIVACY_JOURNAL_DIR com um caminho absoluto privado.');
  const forbidden = [dataDir(), uploadsDir(), path.resolve(__dirname, '../../../frontend/dist'),
    path.resolve(__dirname, '../../../tela cliente/dist'), process.env.BACKUP_DIR || path.resolve(__dirname, '../../../data/backups')];
  if (forbidden.some(dir => within(path.resolve(dir), configured) || within(configured, path.resolve(dir)))) {
    throw new PrivacyRestoreError('O registro de privacidade deve ficar separado da base, dos uploads, dos backups e dos arquivos públicos.');
  }
  if (create) await fs.mkdir(configured, { recursive: true, mode: 0o700 });
  const resolved = await fs.realpath(configured);
  for (const dir of forbidden) {
    const actual = await fs.realpath(dir).catch(error => { if (error.code !== 'ENOENT') throw error; return path.resolve(dir); });
    if (within(actual, resolved) || within(resolved, actual)) throw new PrivacyRestoreError('O registro de privacidade está em um caminho incompatível.');
  }
  return resolved;
}

async function open(filename, bits = sqlite.OPEN_READWRITE) {
  const handle = await new Promise((resolve, reject) => {
    const connection = new sqlite.Database(filename, bits, error => error ? reject(error) : resolve(connection));
  });
  // A stale restore cannot run beside the active Arenix instance using this journal.
  handle.configure('busyTimeout', 5000);
  return Object.fromEntries(['run', 'get', 'all', 'close'].map(method => [method, promisify(handle[method].bind(handle))]));
}

const file = dir => path.join(dir, 'privacy.sqlite');
const keyFile = dir => path.join(dir, 'integrity.key');
const witnessFile = dir => path.join(dir, 'witness.json');
const sign = (key, data) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
const genesis = (key, lineage) => sign(key, [lineage, 0]);
let googleIdentityKey = process.env.NODE_ENV === 'test' ? randomBytes(32) : undefined;

async function readIntegrityKey(dir) {
  const key = await fs.readFile(keyFile(dir));
  if (key.length !== 32) throw new PrivacyRestoreError('Chave de integridade do registro inválida.');
  return key;
}

function googleIdentityDigest(subject) {
  if (!googleIdentityKey) throw new PrivacyRestoreError('Chave de privacidade das identidades Google indisponível.');
  return `v1:${sign(googleIdentityKey, ['google', subject])}`;
}

async function durableWrite(filename, value) {
  const handle = await fs.open(filename, 'wx', 0o600);
  try { await handle.writeFile(value); await handle.sync(); }
  finally { await handle.close(); }
}

async function sealWitness(dir, head) {
  const temporary = path.join(dir, `witness-${randomBytes(16).toString('hex')}.tmp`);
  try {
    const { lineage, position, signature } = head;
    await durableWrite(temporary, JSON.stringify({ lineage, position, signature }));
    await fs.rename(temporary, witnessFile(dir));
    if (process.platform !== 'win32') {
      const folder = await fs.open(dir, 'r');
      try { await folder.sync(); } finally { await folder.close(); }
    }
  } finally { await fs.rm(temporary, { force: true }); }
}

async function initialize(lineage) {
  const dir = await directory({ create: true });
  try {
    await fs.access(file(dir));
    throw new PrivacyRestoreError('Já existe um registro de privacidade neste caminho.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const key = randomBytes(32);
  await durableWrite(keyFile(dir), key);
  await fs.writeFile(file(dir), '', { flag: 'wx', mode: 0o600 });
  const connection = await open(file(dir));
  try {
    await connection.run('PRAGMA synchronous=FULL');
    await connection.run('BEGIN IMMEDIATE');
    await connection.run('CREATE TABLE Head(id INTEGER PRIMARY KEY CHECK(id=1), lineage TEXT NOT NULL, position INTEGER NOT NULL, signature TEXT NOT NULL)');
    await connection.run('CREATE TABLE Events(position INTEGER PRIMARY KEY, subject TEXT UNIQUE NOT NULL, payload TEXT NOT NULL, signature TEXT NOT NULL)');
    await connection.run('INSERT INTO Head VALUES (1,?,0,?)', [lineage, genesis(key, lineage)]);
    await connection.run('COMMIT');
  } finally { await connection.close(); }
  await sealWitness(dir, { lineage, position:0, signature:genesis(key,lineage) });
  return genesis(key, lineage);
}

async function withJournal(action, { seal = false } = {}) {
  const dir = await directory();
  const key = await readIntegrityKey(dir);
  const connection = await open(file(dir));
  try {
    await connection.run('PRAGMA synchronous=FULL');
    await connection.run('BEGIN IMMEDIATE');
    try {
      const head = await connection.get('SELECT * FROM Head WHERE id=1');
      if (!head) throw new PrivacyRestoreError('Registro de privacidade sem origem.');
      const events = await connection.all('SELECT position,subject,payload,signature FROM Events ORDER BY position');
      const first = genesis(key, head.lineage);
      let previous = first;
      for (const [index, event] of events.entries()) {
        if (event.position !== index + 1 || sign(key, [head.lineage, event.position, previous, event.subject, event.payload]) !== event.signature) {
          throw new PrivacyRestoreError('Sequência ou integridade do registro de privacidade inválida.');
        }
        previous = event.signature;
      }
      if (head.position !== events.length || previous !== head.signature) throw new PrivacyRestoreError('Registro de privacidade incompleto.');
      let witness;
      try { witness = JSON.parse(await fs.readFile(witnessFile(dir), 'utf8')); }
      catch { throw new PrivacyRestoreError('Marcador independente de progresso ausente ou inválido.'); }
      if (!witness || witness.lineage !== head.lineage || !Number.isSafeInteger(witness.position) || witness.position < 0 ||
          witness.position > head.position || witness.signature !== (witness.position ? events[witness.position - 1]?.signature : first)) {
        throw new PrivacyRestoreError('O registro está atrás do progresso confirmado ou diverge da origem registrada.');
      }
      async function append(subject, payload) {
        const existing = events.find(event => event.subject === subject);
        if (existing) {
          if (existing.payload !== payload) throw new PrivacyRestoreError('Evento de privacidade divergente para a mesma identidade.');
          return;
        }
        const position = head.position + 1;
        const signature = sign(key, [head.lineage, position, head.signature, subject, payload]);
        await connection.run('INSERT INTO Events VALUES (?,?,?,?)', [position, subject, payload, signature]);
        await connection.run('UPDATE Head SET position=?,signature=? WHERE id=1', [position, signature]);
        events.push({ position, subject, payload, signature });
        Object.assign(head, { position, signature });
      }
      const result = await action({ head, events, genesis: first, append });
      await connection.run('COMMIT');
      // Only the process holding the runtime lease seals the latest position.
      if (seal && witness.position !== head.position) await sealWitness(dir, head);
      return result;
    } catch (error) {
      await connection.run('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally { await connection.close(); }
}

async function acquireRuntime() {
  const dir = await directory();
  const key = await readIntegrityKey(dir);
  const lease = await open(path.join(dir, 'runtime.sqlite'), sqlite.OPEN_READWRITE | sqlite.OPEN_CREATE);
  try {
    await lease.run('BEGIN IMMEDIATE');
    // Keep the separate derivation key available while a deletion waits for the journal.
    googleIdentityKey = createHmac('sha256', key).update('arenix:privacy:google-identity-key:v1').digest();
    return async () => {
      googleIdentityKey = undefined;
      try { await lease.run('ROLLBACK'); } finally { await lease.close(); }
    };
  } catch (error) {
    await lease.close();
    throw error;
  }
}

function checkCheckpoint(state, journal) {
  if (!state || state.lineage !== journal.head.lineage || state.position > journal.head.position ||
      state.signature !== (state.position ? journal.events[state.position - 1]?.signature : journal.genesis)) {
    throw new PrivacyRestoreError('A base e o registro de privacidade não têm um ponto de recuperação verificável.');
  }
}

module.exports = { initialize, withJournal, acquireRuntime, checkCheckpoint, googleIdentityDigest, PrivacyRestoreError };
