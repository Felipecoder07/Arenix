const http = require('node:http');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { lookup, resolve4 } = require('node:dns/promises');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const webhookPath = '/api/pagamentos/gateway/webhook';

async function startSshTunnel(port) {
  const { stdout } = await promisify(execFile)('ssh-keyscan', ['-T', '7', '-t', 'ed25519', 'localhost.run'], { windowsHide: true, timeout: 10000 });
  const record = stdout.split(/\r?\n/).find(line => line.startsWith('localhost.run ssh-ed25519 '));
  const key = record?.split(/\s+/)[2];
  const fingerprint = key && createHash('sha256').update(Buffer.from(key, 'base64')).digest('base64').replace(/=+$/, '');
  if (fingerprint !== 'pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM') {
    throw Object.assign(new Error('SSH host fingerprint mismatch'), { code: 'TUNNEL_KEY_MISMATCH' });
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'arenix-test-tunnel-'));
  const knownHosts = path.join(directory, 'known_hosts');
  const dispose = async () => {
    await fs.unlink(knownHosts).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await fs.rmdir(directory);
  };
  try {
    await fs.writeFile(knownHosts, record + '\n');
    const child = spawn('ssh', ['-F', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'IdentityFile=none', '-o', 'IdentityAgent=none',
      '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHosts}`, '-o', 'HostKeyAlgorithms=ssh-ed25519',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=10', '-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run', '--', '--output', 'json'],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return { child, dispose, originPattern: /\b([a-z0-9-]+\.(?:lhr\.life|lhr\.rocks))\b/i };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function exposePaymentWebhook(app, { ssh = false } = {}) {
  const receipts = [];
  const tunnelStatus = { registered: false, edgeError: false, exited: false, requests: 0 };
  const server = http.createServer((req, res) => {
    tunnelStatus.requests++;
    res.setHeader('X-Arenix-Sandbox-Webhook', '1');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== webhookPath) return res.writeHead(404).end();
    if (!req.headers['x-signature'] || !req.headers['x-request-id']) return res.writeHead(403).end();
    req.url = url.pathname + url.search;
    res.once('finish', () => {
      const paymentId = String(url.searchParams.get('data.id') || req.body?.data?.id || '');
      receipts.push({
        status: res.statusCode,
        paymentId: /^\d{1,24}$/.test(paymentId) ? paymentId : null,
        hasIntentHint: url.searchParams.has('card_intent'),
      });
    });
    return app(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let tunnel;
  const close = async () => {
    tunnel?.child.kill();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await tunnel?.dispose?.();
  };
  try {
    const port = server.address().port;
    tunnel = ssh ? await startSshTunnel(port) : {
      child: spawn('cloudflared', ['tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
        { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }),
      originPattern: /\|\s+(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\s+\|/,
    };
    const origin = await new Promise((resolve, reject) => {
      let output = '';
      const fail = code => reject(Object.assign(new Error('Tunnel unavailable'), { code, tunnelOutput: output.slice(-2500) }));
      const timer = setTimeout(() => fail('TUNNEL_TIMEOUT'), 30000);
      const read = chunk => {
        output = (output + chunk).slice(-32768);
        if (output.includes('Registered tunnel connection')) tunnelStatus.registered = true;
        if (/Unable to establish connection|Failed to dial|connection refused|dial tcp/i.test(output)) tunnelStatus.edgeError = true;
        const found = output.match(tunnel.originPattern);
        if (found) { tunnelStatus.registered ||= ssh; clearTimeout(timer); resolve(ssh ? `https://${found[1]}` : found[1]); }
      };
      tunnel.child.stdout?.on('data', read);
      tunnel.child.stderr.on('data', read);
      tunnel.child.once('error', error => { clearTimeout(timer); reject(error); });
      tunnel.child.once('exit', () => {
        tunnelStatus.exited = true;
        clearTimeout(timer);
        fail('TUNNEL_EXITED');
      });
    });
    const dnsStatus = async () => {
      const host = new URL(origin).hostname;
      const results = await Promise.allSettled([lookup(host), resolve4(host)]);
      return results.map(result => result.status === 'fulfilled' ? 'resolved' : result.reason.code);
    };
    return { origin, localOrigin: `http://127.0.0.1:${port}`, receipts, close, tunnelStatus, dnsStatus };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { exposePaymentWebhook, webhookPath };
