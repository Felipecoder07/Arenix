const logger = require('./utils/safeLogger').forModule('server_startup');
require('dotenv').config();
require('./config/envValidation').validateEnvironment();
if (process.env.NODE_ENV === 'production') process.umask(0o077);
const app = require('./app');
const db = require('./config/database');
const initDb = require('./config/init_db');
const { ensureSecuritySchema } = require('./config/securitySchema');
const { startSaaSCron } = require('./jobs/cronSaaS');
const privacyJournal = require('./services/privacyJournal');
const privacy = require('./services/privacyDeletion');
const PORT = process.env.PORT || 3000;
const HOST = process.env.LISTEN_HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
app.use(require('./middlewares/spaFallback'));

async function start() {
  const release = await privacyJournal.acquireRuntime();
  try {
    await db.ready;
    await initDb();
    await ensureSecuritySchema(db);
    await privacy.flush({ startup: true });
    const server = await new Promise((resolve, reject) => {
      const listener = app.listen(PORT, HOST, error => error ? reject(error) : resolve(listener));
    });
    try {
      startSaaSCron();
    } catch (error) {
      server.close();
      throw error;
    }
    console.log(`Servidor iniciado na porta ${server.address().port || PORT} (${HOST})`);
  } catch (error) {
    await release();
    throw error;
  }
}

start().catch(error => {
  console.error('Falha ao iniciar o servidor Arenix.');
  if (error instanceof privacyJournal.PrivacyRestoreError) console.error(error.message);
  else if (['ENOENT','EACCES','SQLITE_CANTOPEN','SQLITE_BUSY'].includes(error.code)) {
    console.error('Confira a base, a disponibilidade do registro de privacidade e se outra instância está em execução.');
  }
  logger.error(error);
  process.exit(1);
});
