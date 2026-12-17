const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { flows, suites } = require('./suites.cjs');

const root = path.resolve(__dirname, '..');
const selected = process.argv.slice(2);

function printFlows() {
  for (const [name, flow] of Object.entries(flows)) console.log(`${name}  ${flow.description}`);
}

function run() {
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !fs.existsSync(npmCli)) {
    console.error('Execute pela raiz com npm test.');
    return 1;
  }

  let exitCode = 0;
  for (const [name, suite] of Object.entries(suites)) {
    const matches = selected.map(flow => flows[flow][name]).filter(Boolean);
    if (selected.length && matches.length === 0) continue;
    const filters = [...new Set(matches.flat())].map(file => `/${file}.test.`);
    const args = filters.length ? ['--', ...filters] : [];
    console.log(`\nExecutando ${suite.name}...`);
    const result = spawnSync(process.execPath, [npmCli, 'run', suite.script, '--prefix', suite.directory, ...args], {
      cwd: root,
      env: { ...process.env, NODE_ENV: 'test', EMAIL_USER: '', EMAIL_PASS: '' },
      stdio: 'inherit',
      windowsHide: true
    });
    if (result.error) console.error(result.error.message);
    if (result.status !== 0) exitCode = 1;
  }
  return exitCode;
}

if (selected.length === 1 && selected[0] === '--listar') {
  printFlows();
} else {
  const invalid = selected.filter(name => !Object.hasOwn(flows, name));
  if (invalid.length) {
    console.error(`Fluxos desconhecidos: ${invalid.join(', ')}`);
    printFlows();
    process.exitCode = 1;
  } else {
    process.exitCode = run();
  }
}
