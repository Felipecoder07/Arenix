// Read-only local evidence. Does not start the application, run jobs or call providers.
const fs = require('node:fs');
const path = require('node:path');
const sqlite = require('sqlite3');
const dotenv = require('dotenv');
const { collectReport, requiresReview } = require('./report_inconsistencies');
const { rotateStoredSecrets } = require('../src/services/secretRotationService');
const { dataDir } = require('../src/config/runtimePaths');
const { validateEnvironment } = require('../src/config/envValidation');

function deploymentConfiguration() {
  const render = process.env.RENDER === 'true';
  const renderOrigin = render && process.env.RENDER_EXTERNAL_URL;
  const missingProductionVariables = ['JWT_SECRET', ...(!render ? ['TRUST_PROXY'] : [])]
    .filter(key => !process.env[key]);
  if (!process.env.FRONTEND_URL && !process.env.APP_URL && !renderOrigin) missingProductionVariables.push('FRONTEND_URL');
  if (!process.env.CORS_ALLOWED_ORIGINS && !renderOrigin) missingProductionVariables.push('CORS_ALLOWED_ORIGINS');
  const productionMode = process.env.NODE_ENV === 'production';
  let runtimeValidated = null;
  if (productionMode) {
    try {
      validateEnvironment();
      runtimeValidated = true;
    } catch {
      runtimeValidated = false;
    }
  }
  return { productionMode, missingProductionVariables, runtimeValidated };
}

async function main() {
  const backend = path.resolve(__dirname, '..');
  const envFile = path.join(backend, '.env');
  const useLocalEnv = !process.argv.includes('--service-env');
  const configured = useLocalEnv && fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};
  for (const [key, value] of Object.entries(configured)) if (process.env[key] === undefined) process.env[key] = value;
  const filename = fs.realpathSync(path.join(dataDir(), 'courtmanager.sqlite'));
  const db = await new Promise((resolve, reject) => {
    const connection = new sqlite.Database(filename, sqlite.OPEN_READONLY, error => error ? reject(error) : resolve(connection));
  });
  db.allAsync = (sql, values = []) => new Promise((resolve, reject) => db.all(sql, values, (error, rows) => error ? reject(error) : resolve(rows)));
  try {
    const integrity = await db.allAsync('PRAGMA integrity_check');
    const inconsistencies = await collectReport(db);
    let encryption;
    try {
      const result = await rotateStoredSecrets(db);
      encryption = { readable: true, scanned: result.scanned, pendingMigration: result.changed };
    } catch {
      encryption = { readable: false, pendingMigration: null };
    }
    const queues = {};
    for (const [table, date] of [['PaymentIntents', 'updated'], ['RefundIntents', 'created']]) {
      queues[table] = await db.allAsync(`SELECT state,COUNT(*) AS count,MIN(${date}) AS oldest FROM ${table} GROUP BY state`);
    }
    queues.SecurityOutbox = await db.allAsync('SELECT sent,COUNT(*) AS count,MIN(created) AS oldest FROM SecurityOutbox GROUP BY sent');
    const configuration = deploymentConfiguration();
    const report = {
      checkedAt: new Date().toISOString(), mode: 'read_only_no_network',
      databaseIntegrity: integrity.length === 1 && integrity[0].integrity_check === 'ok',
      reviewRequired: requiresReview(inconsistencies),
      counts: Object.fromEntries(Object.entries(inconsistencies).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length])),
      encryption, queues,
      configuration,
      externalValidation: 'pending', deploymentValidation: 'pending', productionApproved: false,
    };
    console.log(JSON.stringify(report, null, 2));
    if (!report.databaseIntegrity || report.reviewRequired || !encryption.readable || encryption.pendingMigration ||
        configuration.runtimeValidated === false) process.exitCode = 1;
  } finally { await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve())); }
}
main().catch(() => { console.error('Verificacao local nao concluida. Confira acesso, esquema e configuracao; nenhum segredo foi registrado.'); process.exitCode = 1; });
