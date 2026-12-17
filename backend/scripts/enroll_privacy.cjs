require('dotenv').config();
if (process.env.NODE_ENV === 'production') process.umask(0o077);
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dataDir } = require('../src/config/runtimePaths');

async function main() {
  // Require the operator to name the current verified source explicitly.
  const filename = path.join(dataDir(), 'courtmanager.sqlite');
  if (process.argv[2] !== '--current-database' || process.argv[3] !== filename || process.argv.length !== 4) {
    throw new Error('Informe --current-database com o caminho absoluto da base vigente verificada.');
  }
  await fs.access(filename);
  const db = require('../src/config/database');
  try {
    await db.ready;
    const integrity = await db.getAsync('PRAGMA integrity_check');
    if (integrity.integrity_check !== 'ok') throw new Error('A base vigente falhou na verificação de integridade.');
    await require('../src/config/securitySchema').ensureSecuritySchema(db);
    if (await db.getAsync('SELECT 1 FROM PrivacyRestoreState')) throw new Error('Esta base já possui registro independente.');
    const lineage = randomUUID();
    const signature = await require('../src/services/privacyJournal').initialize(lineage);
    await db.runAsync('INSERT INTO PrivacyRestoreState(id,lineage,signature) VALUES (1,?,?)', [lineage,signature]);
    console.log('Registro de privacidade vinculado à base vigente.');
  } finally {
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
