const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isolatedService, startIsolatedServer } = require('./fixtures/service.cjs');

function entrypoint(html, assetsPrefix) {
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)].map(match => match[1]);
  const entry = sources.find(source => source.startsWith(assetsPrefix));
  assert.ok(entry, `Build não inclui entrada em ${assetsPrefix}`);
  return entry;
}

test('build real serve painel, link canônico do atleta e ativos pela mesma origem', async t => {
  const fixture = await isolatedService(t);
  await fixture.run('backend/scripts/bootstrap_master.cjs');
  await startIsolatedServer(fixture, {}, async base => {
    const get = pathname => fetch(`${base}${pathname}`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });

    const panel = await get('/master-login');
    const canonical = await get('/arena/arena-teste');
    const athlete = await get('/athlete/arena/arena-teste');
    const simplified = await get('/v/arena-teste');
    for (const page of [panel, canonical, athlete, simplified]) {
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /^text\/html/);
    }

    const panelSource = entrypoint(await panel.text(), '/assets/');
    const athleteSource = entrypoint(await canonical.text(), '/athlete/assets/');
    assert.equal(entrypoint(await athlete.text(), '/athlete/assets/'), athleteSource);
    assert.equal(entrypoint(await simplified.text(), '/assets/'), panelSource);

    for (const entry of [panelSource, athleteSource]) {
      const response = await get(entry);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /javascript/);
      await response.arrayBuffer();
    }
    assert.equal((await get('/athlete/assets/arquivo-ausente-arenix.js')).status, 404);
    assert.equal((await get('/assets/arquivo-ausente-arenix.js')).status, 404);
  });
});
