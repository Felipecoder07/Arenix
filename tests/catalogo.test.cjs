const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { flows, suites } = require('./suites.cjs');

const root = path.resolve(__dirname, '..');

test('cada fluxo aponta somente para suítes e arquivos de teste existentes', () => {
  const testRoots = { backend: 'backend/tests', painel: 'frontend/tests', portal: 'tela cliente/src' };
  const discovered = Object.fromEntries(Object.entries(testRoots).map(([name, directory]) => [name, new Set(
    fs.readdirSync(path.join(root, directory), { recursive: true })
      .filter(file => /\.test\.[jt]sx?$/.test(file))
      .map(file => path.basename(file).replace(/\.test\.[jt]sx?$/, ''))
  )]));

  for (const [flow, { description, ...groups }] of Object.entries(flows)) {
    assert.ok(description.length > 0);
    for (const [group, files] of Object.entries(groups)) {
      assert.ok(Object.hasOwn(suites, group), `Suíte ${group} desconhecida no fluxo ${flow}.`);
      for (const file of files) assert.ok(discovered[group]?.has(file), `Teste ${file} ausente no fluxo ${flow}.`);
    }
  }
});
