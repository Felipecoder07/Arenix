const fs = require('node:fs/promises');
const path = require('node:path');

const runExpandedMatrix = process.env.ARENIX_QA_MATRIX === '1' || Boolean(process.env.ARENIX_QA_ARTIFACTS_DIR);

function evidencePath(name) {
  const directory = process.env.ARENIX_QA_ARTIFACTS_DIR;
  return directory ? path.resolve(directory, name) : undefined;
}

async function captureScenario(page, task, suite) {
  if (!page || page.isClosed() || !task.suite?.name.includes('matriz ampliada')) return;
  const name = task.name.normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const file = evidencePath(`${suite}-${name}.png`);
  if (!file) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, timeout: 10000 });
}

module.exports = { captureScenario, evidencePath, runExpandedMatrix };
