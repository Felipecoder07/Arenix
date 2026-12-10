const path = require("node:path");
const fs = require("node:fs");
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
const athleteIndex = path.resolve(__dirname, '../../tela cliente/dist/index.html');
const panelIndex = path.resolve(__dirname, '../../frontend/dist/index.html');

// SPA Fallback - redireciona qualquer rota de página para o index.html do React
app.use((req, res, next) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
    if (/^\/(?:athlete\/)?arena\/[A-Za-z0-9-]+\/?$/.test(req.path) || /^\/athlete\/?$/.test(req.path)) {
      if (fs.existsSync(athleteIndex)) return res.sendFile(athleteIndex);
      return res.sendStatus(503);
    }
    if (req.path.startsWith('/athlete/') || req.path.startsWith('/assets/')) return res.sendStatus(404);
    if (fs.existsSync(panelIndex)) {
      return res.sendFile(panelIndex);
    }
  }
  next();
});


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
