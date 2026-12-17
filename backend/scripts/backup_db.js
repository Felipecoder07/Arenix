process.umask(0o077);
const fs = require('node:fs/promises');
const path = require('node:path');
const sqlite = require('sqlite3');
const { dataDir } = require('../src/config/runtimePaths');
const logger = require('../src/utils/safeLogger').forModule('backup_db');
const privacy = require('../src/services/privacyJournal');

function openReadOnly(filename) {
  return new Promise((resolve, reject) => {
    const db = new sqlite.Database(filename, sqlite.OPEN_READONLY, error => {
      if (error) reject(error);
      else resolve(db);
    });
  });
}

async function readDatabase(filename, action) {
  const db = await openReadOnly(filename);
  try {
    return await action(db);
  } finally {
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
  }
}

async function verifyBackup(filename) {
  await readDatabase(filename, async db => {
    const integrity = await new Promise((resolve, reject) => {
      db.all('PRAGMA integrity_check', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error('A cópia falhou na verificação de integridade.');
    }
    const requiredTables = ['Arenas', 'Usuarios', 'Reservas', 'FaturasSaaS', 'LogsAuditoria'];
    const placeholders = requiredTables.map(() => '?').join(', ');
    const tables = await new Promise((resolve, reject) => {
      db.get(`SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`,
        requiredTables, (error, row) => error ? reject(error) : resolve(row));
    });
    if (tables.total !== requiredTables.length) throw new Error('A cópia não contém as tabelas essenciais do Arenix.');
  });
}

async function markRestoreRequired(filename) {
  const db = await new Promise((resolve, reject) => {
    const handle = new sqlite.Database(filename, sqlite.OPEN_READWRITE, error => error ? reject(error) : resolve(handle));
  });
  try {
    const read = sql => new Promise((resolve, reject) => db.get(sql, (error, row) => error ? reject(error) : resolve(row)));
    const checkpoint = await read('SELECT * FROM PrivacyRestoreState WHERE id=1');
    const staged = await read('SELECT COUNT(*) AS total FROM PrivacyPending');
    if (checkpoint?.restore_required || staged.total) throw new Error('A base ainda tem restauração ou exclusão pendente.');
    await privacy.withJournal(async current => {
      privacy.checkCheckpoint(checkpoint, current);
      await new Promise((resolve, reject) => db.run('UPDATE PrivacyRestoreState SET restore_required=1 WHERE id=1', error => error ? reject(error) : resolve()));
    });
  } finally {
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
  }
}

async function backupDb() {
  const source = path.join(dataDir(), 'courtmanager.sqlite');
  const backupDir = process.env.BACKUP_DIR ? path.resolve(process.env.BACKUP_DIR) : path.resolve(__dirname, '../../data/backups');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  let staging;
  let temporaryFile;

  try {
    await readDatabase(source, async db => {
      db.configure('busyTimeout', 30000);
      await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
      staging = await fs.mkdtemp(path.join(backupDir, '.backup-'));
      temporaryFile = path.join(staging, 'database.sqlite');
      await new Promise((resolve, reject) => {
        db.run('VACUUM INTO ?', [temporaryFile], error => error ? reject(error) : resolve());
      });
    });

    await verifyBackup(temporaryFile);
    await markRestoreRequired(temporaryFile);
    await fs.chmod(temporaryFile, 0o600);
    const suffix = path.basename(staging).slice('.backup-'.length);
    const backupFile = path.join(backupDir, `backup_${timestamp}_${suffix}.sqlite`);
    await fs.rename(temporaryFile, backupFile);
    logger.log(`Backup criado e verificado: ${backupFile}`);
  } finally {
    if (temporaryFile) await fs.rm(temporaryFile, { force: true });
    if (staging) await fs.rmdir(staging);
  }
}

backupDb().catch(error => {
  logger.error(`Falha ao criar backup: ${error.message}`);
  process.exitCode = 1;
});
