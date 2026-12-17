const { spawn, execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const root = path.resolve(__dirname, '../..');
const exec = promisify(execFile);

async function isolatedService(t) {
  const temp = await fs.realpath(os.tmpdir());
  const cwd = await fs.mkdtemp(path.join(temp, 'arenix-operacao-'));
  t.after(async () => {
    const target = await fs.realpath(cwd);
    if (path.dirname(target) !== temp || !path.basename(target).startsWith('arenix-operacao-')) {
      throw new Error('Diretório de teste inválido.');
    }
    await fs.rm(target, { recursive: true, force: true });
  });

  const origin = 'https://arenix-operacao.example.test';
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SystemRoot|WINDIR|TEMP|TMP|TMPDIR)$/i.test(key)));
  Object.assign(env, {
    NODE_ENV: 'production', PORT: '0', LISTEN_HOST: '127.0.0.1', TRUST_PROXY: '127.0.0.1/32',
    APP_DATA_DIR: path.join(cwd, 'banco'), UPLOADS_DIR: path.join(cwd, 'uploads'), BACKUP_DIR: path.join(cwd, 'backups'),
    PRIVACY_JOURNAL_DIR: path.join(cwd, 'privacy'),
    FRONTEND_URL: origin, CORS_ALLOWED_ORIGINS: origin, JWT_SECRET: randomBytes(32).toString('hex'),
    SECRETS_ACTIVE_KEY_ID: 'fixture', SECRETS_KEYRING: JSON.stringify({ fixture: randomBytes(32).toString('hex') }),
    BOOTSTRAP_MASTER_EMAIL: 'master-operacao@example.test', BOOTSTRAP_MASTER_PASSWORD: randomBytes(16).toString('hex'),
    EMAIL_HOST: '', EMAIL_USER: '', EMAIL_PASS: ''
  });

  const runNode = (args, overrides) => exec(process.execPath, args, {
    cwd, env: { ...env, ...overrides }, windowsHide: true, timeout: 20000
  });
  const run = async (command, overrides, args = []) => {
    const result = await runNode([path.join(root, command), ...args], overrides);
    if (command === 'backend/scripts/bootstrap_master.cjs' && /created/.test(result.stdout)) {
      const source = path.join(overrides?.APP_DATA_DIR || env.APP_DATA_DIR, 'courtmanager.sqlite');
      await runNode([path.join(root, 'backend/scripts/enroll_privacy.cjs'), '--current-database', source], overrides);
    }
    return result;
  };
  const encryptFixture = async value => (await runNode([
    '-e', 'process.stdout.write(require(process.argv[1]).encrypt(process.argv[2]))',
    path.join(root, 'backend/src/utils/secretEncryption.js'), value
  ])).stdout;

  return { cwd, env, origin, run, encryptFixture };
}

async function startIsolatedServer(fixture, overrides, action) {
  const server = spawn(process.execPath, [path.join(root, 'backend/src/server.js')], {
    cwd: fixture.cwd, env: { ...fixture.env, ...overrides }, windowsHide: true
  });
  const completed = new Promise(resolve => server.once('close', resolve));
  server.stderr.resume();
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Servidor isolado não iniciou.')), 15000);
      const fail = error => { clearTimeout(timeout); reject(error); };
      server.once('error', fail);
      server.once('exit', code => fail(new Error(`Servidor isolado encerrou com código ${code}.`)));
      let stdout = '';
      server.stdout.on('data', chunk => {
        stdout += chunk;
        const match = stdout.match(/Servidor iniciado na porta (\d+)/);
        if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
      });
    });
    return await action(`http://127.0.0.1:${port}`);
  } finally {
    server.kill();
    await completed;
  }
}

module.exports = { isolatedService, startIsolatedServer };
