const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { suites } = require('../tests/suites.cjs');
const coverage = require('./sonar-coverage.cjs');

const root = path.resolve(__dirname, '..');
const npmCli = process.env.npm_execpath;
if (!npmCli || !fs.existsSync(npmCli)) {
  console.error('Execute pela raiz: npm run validate (npm.cmd run validate no PowerShell).');
  process.exit(1);
}

const startedAt = new Date().toISOString();
const reportDir = path.join(root, 'artifacts', 'homologacao', startedAt.replace(/[:.]/g, '-'));
fs.mkdirSync(reportDir, { recursive: true });
const collectCoverage = process.argv.includes('--coverage');
if (collectCoverage) fs.rmSync(path.join(root, coverage.output), { force: true });
const testSteps = Object.values(suites).map(({ name, directory, script }) => [
  name, directory, script, collectCoverage && coverage.projects.includes(directory) ? coverage.coverageArgs : [],
]);
const steps = [
  ...testSteps,
  ['frontend-types', 'frontend', 'typecheck'],
  ['cliente-types', 'tela cliente', 'typecheck'],
  ['frontend-build', 'frontend', 'build'],
  ['cliente-build', 'tela cliente', 'build', ['--', '--base=/athlete/']],
  ['deploy-smoke', '.', 'test:deploy'],
  ['frontend-lint', 'frontend', 'lint'],
  ['cliente-lint', 'tela cliente', 'lint'],
  ['public-assets', '.', 'check:public']
];
let commit = 'indisponivel';
let dirty = null;
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0;
} catch { /* Permite executar também em pacote sem metadados Git. */ }

const source = require('../backend/scripts/homologacao_instance.cjs');
const sourceHashes = source.inventory(root);
const report = { startedAt, commit, dirty, node: process.version, sourceDigest: source.digest(JSON.stringify(sourceHashes)),
  sourceHashes, results: [], automatedPassed: false, productionApproved: false };
const summaryPath = path.join(reportDir, 'summary.json');
const saveReport = () => fs.writeFileSync(summaryPath, JSON.stringify(report, null, 2) + '\n');
saveReport();

for (const [name, project, script, args = []] of steps) {
  console.log(`Executando ${name}...`);
  const start = Date.now();
  const log = path.join(reportDir, `${name}.log`);
  const fd = fs.openSync(log, 'w');
  let result;
  try {
    result = spawnSync(process.execPath, [npmCli, 'run', script, '--prefix', project, ...args], {
      cwd: root,
      env: {
        ...process.env,
        FORCE_COLOR: '0',
        ...(testSteps.some(([step]) => step === name) ? { NODE_ENV: 'test', EMAIL_USER: '', EMAIL_PASS: '' } : {})
      },
      stdio: ['ignore', fd, fd],
      // Coverage adds process startup and remapping work, especially on Windows.
      timeout: (collectCoverage && coverage.projects.includes(project) && script === 'test' ? 20 : 10) * 60 * 1000,
      windowsHide: true
    });
  } finally {
    fs.closeSync(fd);
  }
  const passed = !result.error && result.status === 0;
  const record = { name, passed, exitCode: result.status, durationMs: Date.now() - start, log: path.basename(log) };
  if (result.error) record.error = result.error.message;
  report.results.push(record);
  saveReport();
  console.log(`${passed ? 'PASSOU' : 'FALHOU'}: ${name} (${Math.round(record.durationMs / 1000)}s)`);
}
report.finishedAt = new Date().toISOString();
report.sourceUnchanged = report.sourceDigest === source.digest(JSON.stringify(source.inventory(root)));
if (collectCoverage && report.results.every(result => result.passed) && report.sourceUnchanged) {
  try {
    report.coverage = coverage.mergeCoverage(root);
    report.results.push({ name: 'sonar-coverage', passed: true });
  } catch (error) {
    report.results.push({ name: 'sonar-coverage', passed: false, error: error.message });
    console.error(error.message);
  }
}
report.automatedPassed = report.results.every(result => result.passed) && report.sourceUnchanged;
if (!report.sourceUnchanged) console.log('Os arquivos mudaram durante a validação; execute novamente para validar a versão final.');
saveReport();
console.log(`Relatório: ${summaryPath}`);
console.log('A aprovação para produção também exige as evidências de docs/qualidade/HOMOLOGACAO.md.');
process.exitCode = report.automatedPassed ? 0 : 1;
