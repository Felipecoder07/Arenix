const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { mergeCoverage, output, projects } = require('../scripts/sonar-coverage.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arenix-coverage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writeReport = (project, source, hits) => {
    const report = `TN:\nSF:${source}\nDA:1,${hits}\nLF:1\nLH:${Number(hits > 0)}\nend_of_record\n`;
    fs.writeFileSync(path.join(root, project, 'coverage', 'lcov.info'), report);
  };
  for (const project of projects) {
    fs.mkdirSync(path.join(root, project, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, project, 'coverage'));
    fs.writeFileSync(path.join(root, project, 'src', 'sample.js'), 'module.exports = 1;\n');
    writeReport(project, 'src/sample.js', 1);
  }
  return { root, writeReport };
}

test('normaliza os três LCOVs, inclusive o caminho com espaço e um caminho absoluto', t => {
  const { root, writeReport } = fixture(t);
  writeReport('tela cliente', path.join(root, 'tela cliente', 'src', 'sample.js'), 2);
  const merged = mergeCoverage(root);
  assert.deepEqual(Object.keys(merged.projects), projects);
  assert.ok(Object.values(merged.projects).every(project => project.coveredLines === 1));
  const body = fs.readFileSync(path.join(root, output), 'utf8');
  assert.deepEqual(body.match(/^SF:.*$/gm), projects.map(project => `SF:${project}/src/sample.js`));
});

test('recusa relatório com zero linhas cobertas em um dos projetos', t => {
  const { root, writeReport } = fixture(t);
  writeReport('frontend', 'src/sample.js', 0);
  assert.throws(() => mergeCoverage(root), /Nenhuma linha executada/);
});

test('recusa referência a um arquivo fora do projeto ou a um arquivo ausente', t => {
  const { root, writeReport } = fixture(t);
  writeReport('frontend', '../backend/src/sample.js', 1);
  assert.throws(() => mergeCoverage(root), /fora dos fontes ou ausente/);
  writeReport('frontend', 'src/ausente.js', 1);
  assert.throws(() => mergeCoverage(root), /fora dos fontes ou ausente/);
});

test('recusa LCOV ausente ou truncado', t => {
  const { root } = fixture(t);
  const portalReport = path.join(root, 'tela cliente', 'coverage', 'lcov.info');
  fs.unlinkSync(portalReport);
  assert.throws(() => mergeCoverage(root), { code: 'ENOENT' });
  fs.writeFileSync(portalReport, 'SF:src/sample.js\nDA:1,1\n');
  assert.throws(() => mergeCoverage(root), /LCOV incompleto/);
});
