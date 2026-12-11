const logger = require('./utils/safeLogger').forModule('server_startup');
require('dotenv').config();
require('./config/envValidation').validateEnvironment();
if (process.env.NODE_ENV === 'production') process.umask(0o077);
const app = require('./app');
const db = require('./config/database');
const initDb = require('./config/init_db');
const { ensureSecuritySchema } = require('./config/securitySchema');
const { startSaaSCron } = require('./jobs/cronSaaS');
const PORT = process.env.PORT || 3000;
const HOST = process.env.LISTEN_HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
app.use(require('./middlewares/spaFallback'));

async function start() {
  await db.ready;
  await initDb();
  await ensureSecuritySchema(db);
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
}

start().catch(error => {
  console.error('Falha ao iniciar o servidor Arenix.');
  logger.error(error);
  process.exit(1);
});
