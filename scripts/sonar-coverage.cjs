const fs = require('node:fs');
const path = require('node:path');

const projects = ['backend', 'frontend', 'tela cliente'];
const output = 'artifacts/sonar-coverage/lcov.info';
const coverageArgs = [
  '--', '--coverage.enabled=true', '--coverage.provider=v8', '--coverage.reporter=lcovonly',
  '--coverage.include=src/**/*.{js,cjs,mjs,ts,tsx,jsx}',
  '--coverage.exclude=**/*.{test,spec}.{js,cjs,mjs,ts,tsx,jsx}',
  '--coverage.exclude=**/src/test/**', '--coverage.exclude=**/*.d.ts',
];

function mergeCoverage(root) {
  const records = new Map();
  const counts = {};
  for (const project of projects) {
    const directory = path.join(root, project);
    const contents = fs.readFileSync(path.join(directory, 'coverage', 'lcov.info'), 'utf8');
    const blocks = contents.split(/^end_of_record\r?$/m);
    if (blocks.pop().trim()) throw new Error(`LCOV incompleto em ${project}.`);
    let files = 0;
    let hits = 0;
    for (const block of blocks) {
      const lines = block.trim().split(/\r?\n/);
      const sources = lines.filter(line => line.startsWith('SF:'));
      if (sources.length !== 1) throw new Error(`Registro LCOV inválido em ${project}.`);
      const file = path.resolve(directory, sources[0].slice(3));
      const source = path.relative(directory, file).split(path.sep).join('/');
      if (!source.startsWith('src/') || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Arquivo LCOV fora dos fontes ou ausente em ${project}: ${source}`);
      }
      const key = `${project}/${source}`;
      if (records.has(key)) throw new Error(`Arquivo duplicado no LCOV: ${key}`);
      const lineHits = lines.filter(line => /^DA:\d+,[1-9]\d*(?:,.*)?$/.test(line)).length;
      hits += lineHits;
      files += 1;
      records.set(key, lines.map(line => line.startsWith('SF:') ? `SF:${key}` : line).join('\n') + '\nend_of_record');
    }
    if (!files || !hits) throw new Error(`Nenhuma linha executada no LCOV de ${project}.`);
    counts[project] = { files, coveredLines: hits };
  }
  const reportPath = path.join(root, output);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, [...records.values()].join('\n') + '\n');
  return { path: output, projects: counts };
}

module.exports = { projects, output, coverageArgs, mergeCoverage };
