const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { db } = fixture;
const sendEmail = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);

const sites = [];
const useBuiltSites = process.env.ARENIX_E2E_BUILDS === '1';
let app, browser, context, page;
async function serve(directory) {
  const root = path.resolve(__dirname, '../..', directory);
  const { createServer } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')).href);
  const { default: react } = await import(pathToFileURL(require.resolve('@vitejs/plugin-react', { paths: [root] })).href);
  const { default: tailwindConfig } = await import(pathToFileURL(path.join(root, 'tailwind.config.js')).href);
  const tailwind = require(require.resolve('tailwindcss', { paths: [root] }));
  let vite;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/uploads/')) app(req, res);
    else vite.middlewares(req, res);
  });
  vite = await createServer({ root, configFile: false, envFile: false, plugins: [react()],
    css: { postcss: { plugins: [tailwind({ ...tailwindConfig, content: [path.join(root, 'index.html').replaceAll('\\', '/'), path.join(root, 'src/**/*.{js,ts,jsx,tsx}').replaceAll('\\', '/')] })] } },
    server: { middlewareMode: true, hmr: { server }, host: '127.0.0.1' }, logLevel: 'error' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  sites.push({ vite, server, origin: 'http://127.0.0.1:' + server.address().port });
}
beforeAll(async () => {
  await fixture.initialize();
  if (useBuiltSites) {
    const server = http.createServer((req, res) => app(req, res));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    sites.push({ server, origin: 'http://127.0.0.1:' + server.address().port });
  } else {
    await serve('frontend');
    await serve('tela cliente');
  }
  process.env.CORS_ALLOWED_ORIGINS = sites.map(site => site.origin).join(',');
  app = require('../src/app');
  if (useBuiltSites) app.use(require('../src/middlewares/spaFallback'));
  const channel = process.env.SECURITY_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
  browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
}, 60000);
beforeEach(async () => {
  await fixture.seed();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('External requests disabled in E2E.')));
  context = await browser.newContext({ timezoneId: 'America/Sao_Paulo' });
  await context.route('**/*', route => sites.some(site => new URL(route.request().url()).origin === site.origin)
    ? route.continue() : route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  // The first navigation compiles both Vite applications on a cold cache. Keep
  // UI assertions at 15s, but allow that initial module compilation to finish.
  page.setDefaultNavigationTimeout(45000);
});
afterEach(async () => { await context?.close(); vi.unstubAllGlobals(); });
afterAll(async () => {
  await browser?.close();
  for (const { vite, server } of sites) {
    await vite?.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  await fixture.close();
}, 30000);

it('gestor entra pela tela, consulta clientes e sai com revogacao efetiva', async () => {
  const origin = sites[0].origin;
  await page.goto(origin + '/login');
  await page.getByLabel('E-mail', { exact: true }).fill('u1@example.test');
  await page.getByLabel('Senha', { exact: true }).fill('WrongPassword123!');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('alert').waitFor();
  expect((await context.cookies()).some(cookie => cookie.name === 'cm_session')).toBe(false);
  await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL('**/admin/dashboard');
  await page.getByRole('link', { name: 'Clientes', exact: true }).click();
  await page.getByText('Owner', { exact: true }).first().waitFor();
  expect(await page.getByText('Foreign', { exact: true }).count()).toBe(0);
  const cookie = (await context.cookies()).find(item => item.name === 'cm_session');
  expect(cookie.httpOnly).toBe(true);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await page.waitForURL('**/login');
  const replay = await context.request.get(origin + '/api/auth/me', { headers: { cookie: 'cm_session=' + cookie.value } });
  expect(replay.status()).toBe(401);
}, 60000);

it('mostra em reais o ticket, o saldo e o histórico de uma reserva de três horas no painel Clientes', async () => {
  const session = await fixture.login(app, fixture.actors.admin);
  const booking = await fixture.auth(request(app).post('/api/reservas'), session).send({
    cliente_id: 2,
    quadra_id: 1,
    data_reserva: '2099-12-20',
    hora_inicio: '10:00',
    hora_fim: '13:00',
  }).expect(201);
  expect(booking.body).toMatchObject({ valor_total: 300, status_pagamento: 'Pendente' });
  expect(await db.getAsync('SELECT valor_total FROM Reservas WHERE id=?', [booking.body.reserva_id]))
    .toEqual({ valor_total: 30000 });

  await page.goto(sites[0].origin + '/login');
  await page.getByLabel('E-mail', { exact: true }).fill(`u${fixture.actors.admin}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL('**/admin/dashboard');
  await page.getByRole('link', { name: 'Clientes', exact: true }).click();
  await page.locator('[data-pencil-name="Linha Cliente Third"]').click();
  const amountInReais = /^R\$\s*300,00$/;
  await page.locator('[data-pencil-name="Valor Perfil Ticket médio"]').filter({ hasText: amountInReais }).waitFor();

  await page.getByRole('button', { name: 'Abrir perfil completo' }).click();
  const profile = page.locator('[data-pencil-name="Modal Ver Cliente"]');
  await profile.locator('[data-pencil-name="Valor Mini Cliente Saldo"]').filter({ hasText: amountInReais }).waitFor();
  const history = profile.locator('[data-pencil-name="Histórico de Reservas Cliente"]');
  await history.getByText('20/12/2099 · 10:00', { exact: true }).waitFor();
  await history.getByText(amountInReais).waitFor();
  expect(await profile.getByText(/R\$\s*30\.?000,00/).count()).toBe(0);
}, 60000);

it('exporta as reservas do período para CSV pelo painel do gestor', async () => {
  const today = require('../src/utils/dateUtils').getTodayString('America/Sao_Paulo');
  await db.runAsync('UPDATE Reservas SET data_reserva=? WHERE id=1', [today]);

  const origin = sites[0].origin;
  await page.goto(origin + '/login');
  await page.getByLabel('E-mail', { exact: true }).fill(`u${fixture.actors.admin}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL('**/admin/dashboard');
  await page.goto(origin + '/admin/relatorios?aba=reservas');
  await page.getByRole('tabpanel').getByText('Owner', { exact: true }).waitFor();

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar relatório' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^relatorio_reservas_.*\.csv$/);
  const csv = await fs.readFile(await download.path(), 'utf8');
  expect(csv).toContain('"Data";"ID";"Cliente";"Quadra";"Horário";"Valor";"Status";"Pagamento";"Operador"');
  expect(csv).toMatch(/^.*;"#1";"Owner";"[^"]+";"10:00-11:00";"100\.00";"Pendente";"Pendente";.*$/m);
  expect(csv).not.toContain('Foreign');
}, 60000);

it('exibe o Pix por chave de R$ 300 na Agenda e só lança 30000 centavos após a conferência', async () => {
  const today = require('../src/utils/dateUtils').getTodayString('America/Sao_Paulo');
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const session = await fixture.login(app, fixture.actors.admin);
  const booking = await fixture.auth(request(app).post('/api/reservas'), session).send({
    cliente_id: 2,
    quadra_id: 1,
    data_reserva: tomorrow.toISOString().slice(0, 10),
    hora_inicio: '10:00',
    hora_fim: '13:00',
  }).expect(201);
  const id = booking.body.reserva_id;
  expect(booking.body.valor_total).toBe(300);

  await page.goto(sites[0].origin + '/login');
  await page.getByLabel('E-mail', { exact: true }).fill(`u${fixture.actors.admin}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL('**/admin/dashboard');
  await page.goto(sites[0].origin + '/admin/reservas');
  await page.getByTitle('Próximo dia').click();
  await page.getByRole('region', { name: 'Próxima reserva' }).getByRole('button', { name: 'Registrar pagamento' }).click();
  const modal = page.locator('.modal-overlay.open');
  expect(await modal.getByLabel('Valor a pagar *').inputValue()).toBe('300,00');
  await modal.getByLabel('Método de pagamento *').selectOption('Pix Online (Gateway)');
  const gateway = page.waitForResponse(response => response.url().endsWith('/gateway/cobranca'));
  await modal.getByRole('button', { name: 'Confirmar Pagamento', exact: true }).click();
  const charge = await gateway;
  expect(charge.ok()).toBe(true);
  expect(charge.request().postDataJSON()).toEqual({ reserva_id: id, metodo: 'Pix', valor: 300 });
  const body = await charge.json();
  expect(body.manual_confirmation).toBe(true);
  expect(require('../src/utils/pixPayload').lerValorPixEMVCentavos(body.copia_cola)).toBe(30000);
  await modal.getByAltText('QR Code Pix').waitFor();
  await modal.getByText(/^R\$\s*300,00$/).waitFor();
  expect(await db.allAsync('SELECT valor FROM Pagamentos WHERE reserva_id=?', [id])).toEqual([]);

  const pending = page.waitForResponse(response => response.url().endsWith('/api/pagamentos') && response.request().method() === 'POST');
  await modal.getByRole('button', { name: 'Confirmar no Caixa' }).click();
  const payment = await pending;
  expect(payment.status()).toBe(201);
  expect(payment.request().postDataJSON()).toEqual({ reserva_id: id, metodo: 'Pix', valor: 300 });
  expect(await db.allAsync('SELECT valor, metodo FROM Pagamentos WHERE reserva_id=?', [id])).toEqual([{ valor: 30000, metodo: 'Pix' }]);
  const activity = await context.request.get(sites[0].origin + '/api/reservas/atividade?apos=0');
  expect(activity.ok()).toBe(true);
  const { events } = await activity.json();
  expect(events.filter(event => event.reserva_id === id)).toMatchObject([
    { kind: 'booking' },
    { kind: 'payment', amount_cents: 30000, method: 'Pix' },
  ]);
}, 60000);

async function athleteLogin(url = sites.at(-1).origin + '/arena/arena-a') {
  await page.goto(url);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByPlaceholder('seu@email.com').fill('u2@example.test');
  await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(fixture.PASSWORD);
  await page.getByRole('button', { name: 'Entrar e Continuar' }).click();
  await page.getByRole('button', { name: 'Entrar e Continuar' }).waitFor({ state: 'hidden' });
}

it('recupera o acesso do atleta com o código do e-mail e entra com a nova senha', async () => {
  sendEmail.mockClear();
  const email = `u${fixture.actors.owner}@example.test`;
  const newPassword = 'NewAthleteFixture#2026';
  await page.goto(sites.at(-1).origin + '/arena/arena-a');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('button', { name: 'Esqueceu a senha?' }).click();
  await page.getByPlaceholder('seu@email.com').fill(email);
  await page.getByRole('button', { name: 'Enviar Código de Recuperação' }).click();
  await page.getByRole('heading', { name: 'Redefinir nova senha' }).waitFor();

  const [recipient, subject, message] = sendEmail.mock.lastCall;
  expect(recipient).toBe(email);
  expect(subject).toBe('Recuperação de acesso');
  const code = message.match(/\b\d{6}\b/)?.[0];
  expect(code).toBeDefined();
  await page.getByPlaceholder('Código de 6 dígitos').fill(code);
  await page.getByPlaceholder('Nova Senha (mín. 8 caracteres)').fill(newPassword);
  await page.getByRole('button', { name: 'Redefinir Senha e Entrar' }).click();
  await page.getByText(/Senha redefinida com sucesso/).waitFor();
  await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(newPassword);
  const loggingIn = page.waitForResponse(response => response.request().method() === 'POST'
    && response.url().endsWith('/api/public/tenant/arena-a/login'));
  await page.getByRole('button', { name: 'Entrar e Continuar' }).click();
  expect((await loggingIn).status()).toBe(200);
  await page.getByRole('button', { name: 'Entrar e Continuar' }).waitFor({ state: 'hidden' });
}, 60000);

async function athleteCheckout(url) {
  await athleteLogin(url);
  const dates = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Escolha a data' }) });
  await dates.getByRole('button').nth(1).click();
  await page.getByRole('button', { name: /^08:00/ }).click();
  const sport = page.getByRole('dialog').getByRole('button', { name: /Beach Tennis/ });
  const advance = page.getByRole('button', { name: 'Avançar', exact: true });
  await Promise.race([
    sport.waitFor({ state: 'visible' }),
    advance.waitFor({ state: 'visible' })
  ]);
  if (await sport.isVisible()) await sport.click();
  try {
    await advance.click();
  } catch (error) {
    throw new Error(error.message + '; body: ' + await page.locator('body').innerText());
  }
  await page.locator('input[type="tel"]').fill('11900000001');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/agendar') && response.request().method() === 'POST');
  await page.getByRole('button', { name: /^Pagar Pix/ }).click();
  const response = await responsePromise;
  const result = await response.json();
  expect(response.status(), result.error).toBe(201);
  await page.getByRole('heading', { name: 'Pagamento Pix' }).waitFor();
  expect(result.valor_total).toBe(100);
  const row = await db.getAsync('SELECT * FROM Reservas WHERE id=?', [result.reserva_id]);
  expect(row.tenant_id).toBe(1);
  expect(row.cliente_id).toBe(1);
  expect(row.valor_total).toBe(10000);
  return result;
}

async function enablePixGateway() {
  await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-ARENA-TOKEN', gateway_user_id='123' WHERE id=1");
  let status = 'pending';
  const provider = vi.fn(async (url, options = {}) => {
    if (url === 'https://api.mercadopago.com/v1/payments' && options.method === 'POST') {
      return { ok: true, json: async () => require('./helpers/pixProvider.cjs')(options) };
    }
    if (url === 'https://api.mercadopago.com/v1/payments/991') {
      const payment = { id: 991, status, transaction_amount: 100, currency_id: 'BRL', collector_id: '123' };
      return { ok: true, json: async () => payment };
    }
    if (url === 'https://api.mercadopago.com/v1/payments/991/refunds' && options.method === 'POST') {
      return { ok: true, json: async () => ({ id: 701, payment_id: 991, status: 'approved', amount: 100 }) };
    }
    throw new Error('Unexpected external request: ' + url);
  });
  vi.stubGlobal('fetch', provider);
  return { provider, approve: () => { status = 'approved'; } };
}

it('atleta entra, gera Pix pelo provedor e solicita cancelamento com cobranca pendente', async () => {
  await enablePixGateway();
  const result = await athleteCheckout();
  const denied = await browser.newContext();
  try {
    const response = await denied.request.get(sites.at(-1).origin + '/api/public/tenant/arena-a/status-reserva/' + result.reserva_id);
    expect([401, 403, 404]).toContain(response.status());
  } finally { await denied.close(); }
  const cancellation = page.waitForResponse(response => response.url().endsWith('/cancelar-pendente'));
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  expect((await cancellation).ok()).toBe(true);
  const row = await db.getAsync('SELECT status FROM Reservas WHERE id=?', [result.reserva_id]);
  expect(row.status).toBe('Cancelamento pendente');
  expect(await db.getAsync('SELECT reserva_id FROM BookingCancellations WHERE reserva_id=?', [result.reserva_id])).toBeTruthy();
  expect(await db.getAsync('SELECT COUNT(*) AS count FROM Pagamentos WHERE reserva_id=?', [result.reserva_id])).toEqual({ count: 0 });
}, 60000);

it('visitante conclui checkout sem conta e recebe acesso restrito somente ao grupo criado', async () => {
  await enablePixGateway();
  const origin = sites.at(-1).origin;
  await page.goto(origin + '/arena/arena-a');
  const dates = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Escolha a data' }) });
  await dates.getByRole('button').nth(1).click();
  await page.getByRole('button', { name: /^08:00/ }).click();
  const sport = page.getByRole('dialog').getByRole('button', { name: /Beach Tennis/ });
  const advance = page.getByRole('button', { name: 'Avançar', exact: true });
  await Promise.race([sport.waitFor({ state: 'visible' }), advance.waitFor({ state: 'visible' })]);
  if (await sport.isVisible()) await sport.click();
  await advance.click();

  await page.getByRole('button', { name: 'Continuar como visitante' }).click();
  await page.getByPlaceholder('Ex: João da Silva').fill('Visitante E2E');
  await page.getByPlaceholder('(00) 000000000').fill('11987654321');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/agendar') && response.request().method() === 'POST');
  await page.getByRole('button', { name: /^Pagar Pix/ }).click();
  const response = await responsePromise;
  const result = await response.json();
  expect(response.status(), result.error).toBe(201);
  await page.getByRole('heading', { name: 'Pagamento Pix' }).waitFor();

  const cookies = await context.cookies();
  const guestCookie = cookies.find(cookie => cookie.name === 'cm_guest');
  const guestCsrf = cookies.find(cookie => cookie.name === 'cm_guest_csrf');
  expect(guestCookie?.httpOnly).toBe(true);
  expect(guestCsrf?.httpOnly).toBe(false);
  expect(cookies.some(cookie => cookie.name === 'cm_session')).toBe(false);

  const booking = await db.getAsync('SELECT id,tenant_id,cliente_id,grupo_id,valor_total FROM Reservas WHERE id=?', [result.reserva_id]);
  const client = await db.getAsync('SELECT nome,ativo FROM Clientes WHERE id=?', [booking.cliente_id]);
  const contact = await db.getAsync('SELECT nome,telefone FROM BookingContacts WHERE tenant_id=? AND grupo_id=?', [booking.tenant_id, booking.grupo_id]);
  expect(booking).toMatchObject({ tenant_id: 1, valor_total: 10000 });
  expect(client).toEqual({ nome: 'Visitante', ativo: 0 });
  expect(contact).toEqual({ nome: 'Visitante E2E', telefone: '(11) 98765-4321' });
  expect(await db.getAsync('SELECT token_hash FROM GuestAccess WHERE tenant_id=? AND grupo_id=?', [booking.tenant_id, booking.grupo_id])).toBeTruthy();

  expect((await context.request.get(`${origin}/api/public/tenant/arena-a/status-reserva/${booking.id}`)).status()).toBe(200);
  expect((await context.request.get(`${origin}/api/public/tenant/arena-a/status-reserva/1`)).status()).toBe(404);
  const noCsrf = await context.request.post(`${origin}/api/public/tenant/arena-a/cancelar-pendente`, { data: { reserva_id: booking.id } });
  expect(noCsrf.status()).toBe(404);
  expect((await db.getAsync('SELECT status FROM Reservas WHERE id=?', [booking.id])).status).toBe('Pendente');

  const isolated = await browser.newContext();
  try {
    expect((await isolated.request.get(`${origin}/api/public/tenant/arena-a/status-reserva/${booking.id}`)).status()).toBe(404);
  } finally {
    await isolated.close();
  }

  const cancellation = page.waitForResponse(cancelResponse => cancelResponse.url().endsWith('/cancelar-pendente'));
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();
  expect((await cancellation).ok()).toBe(true);
  expect((await db.getAsync('SELECT status FROM Reservas WHERE id=?', [booking.id])).status).toBe('Cancelamento pendente');
}, 60000);

it('vai do link compartilhado pelo gestor aos avisos e à confirmação do Pix na Agenda sem recarregar', async () => {
  const { provider, approve } = await enablePixGateway();
  const panelOrigin = sites[0].origin;
  const portalOrigin = sites.at(-1).origin;
  const tenantUrl = portalOrigin + '/api/public/tenant/arena-a';
  const staff = await browser.newContext({ timezoneId: 'America/Sao_Paulo' });
  try {
    await staff.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: panelOrigin });
    await staff.route('**/*', route => new URL(route.request().url()).origin === panelOrigin ? route.continue() : route.abort());
    const agenda = await staff.newPage();
    await agenda.goto(panelOrigin + '/login');
    await agenda.getByLabel('E-mail', { exact: true }).fill(`u${fixture.actors.admin}@example.test`);
    await agenda.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
    await agenda.getByRole('button', { name: 'Entrar', exact: true }).click();
    await agenda.waitForURL('**/admin/dashboard');
    const activityReady = agenda.waitForResponse(response => response.url() === panelOrigin + '/api/reservas/atividade');
    await agenda.goto(panelOrigin + '/admin/reservas');
    expect((await activityReady).ok()).toBe(true);
    await agenda.getByRole('button', { name: 'Portal do Cliente', exact: true }).click();
    await agenda.getByRole('button', { name: 'Copiar', exact: true }).click();
    await agenda.getByRole('button', { name: 'Copiado!', exact: true }).waitFor();
    const sharedUrl = new URL(await agenda.evaluate(() => navigator.clipboard.readText()));
    expect(sharedUrl.pathname).toBe('/arena/arena-a');
    // Vite uses the public development port while the isolated test server chooses a random port.
    const expectedOrigin = new URL(panelOrigin);
    if (!useBuiltSites) expectedOrigin.port = '5176';
    expect(sharedUrl.origin).toBe(expectedOrigin.origin);

    const dashboard = await staff.newPage();
    const dashboardReady = dashboard.waitForResponse(response => response.url() === panelOrigin + '/api/reservas/atividade');
    await dashboard.goto(panelOrigin + '/admin/dashboard');
    expect((await dashboardReady).ok()).toBe(true);
    const url = useBuiltSites ? sharedUrl.href : new URL(sharedUrl.pathname, portalOrigin).href;
    const notices = agenda.getByLabel('Avisos de reservas e pagamentos');
    const baseline = await staff.request.get(panelOrigin + '/api/reservas/atividade');
    const { cursor } = await baseline.json();
    const documentLoads = [];
    agenda.on('domcontentloaded', () => documentLoads.push(agenda.url()));
    const id = await confirmAthletePix({ provider, approve, tenantUrl, url, beforeApproval: async reservationId => {
      await dashboard.bringToFront();
      await dashboard.getByLabel('Avisos de reservas e pagamentos').getByRole('link', { name: /^Nova reserva/ }).waitFor();
      expect(new URL(dashboard.url()).pathname).toBe('/admin/dashboard');
      await agenda.bringToFront();
      const notice = notices.getByRole('link', { name: /^Nova reserva/ });
      await notice.waitFor();
      expect(await notice.count()).toBe(1);
      await notice.click();
      const details = agenda.locator('.modal-overlay.open');
      await details.getByRole('heading', { name: `Reserva #${reservationId}` }).waitFor();
      await details.getByText('Pendente', { exact: true }).waitFor();
    } });

    await agenda.bringToFront();
    const paymentNotice = notices.getByRole('link', { name: /^Pix confirmado/ });
    await paymentNotice.waitFor();
    expect(await paymentNotice.count()).toBe(1);
    await paymentNotice.getByText(/R\$\s*100,00/).waitFor();
    const details = agenda.locator('.modal-overlay.open');
    await details.getByText('Pago', { exact: true }).waitFor();
    const { data_reserva } = await db.getAsync('SELECT data_reserva FROM Reservas WHERE id=?', [id]);
    const response = await staff.request.get(`${panelOrigin}/api/reservas/grade?data=${data_reserva}`);
    expect(response.status()).toBe(200);
    const { reservas } = await response.json();
    const booking = reservas.find(item => item.id === id);
    expect(booking).toMatchObject({ status: 'Confirmada', status_pagamento: 'Pago', valor_pago: 100, hora_inicio: '08:00' });
    const nextBooking = agenda.getByRole('region', { name: 'Próxima reserva' });
    await nextBooking.getByText(/^08:00 · /).waitFor();
    await nextBooking.getByText(`${booking.cliente_nome} · pago`, { exact: true }).waitFor();
    expect(documentLoads).toEqual([]);
    const activity = await staff.request.get(`${panelOrigin}/api/reservas/atividade?apos=${cursor}`);
    expect(await activity.json()).toMatchObject({ events: [
      { kind: 'booking', reserva_id: id },
      { kind: 'payment', reserva_id: id, amount_cents: 10000, method: 'Pix Online' },
    ] });
    const otherArena = await fixture.login(app, fixture.actors.otherManager);
    const otherActivity = await fixture.auth(request(app).get(`/api/reservas/atividade?apos=${cursor}`), otherArena);
    expect(otherActivity.status).toBe(200);
    expect(otherActivity.body.events).toEqual([]);
    expect((await context.request.get(`${portalOrigin}/api/reservas/atividade?apos=${cursor}`)).status()).toBe(403);
  } finally {
    await staff.close();
  }
}, 150000);

async function confirmAthletePix({ provider, approve, tenantUrl, url, beforeApproval }) {
  // Pause polling so the webhook has to settle the payment before the browser sees it.
  const pollRoute = '**/status-reserva/**';
  await page.route(pollRoute, route => route.abort());
  const result = await athleteCheckout(url);
  const id = result.reserva_id;
  expect(result).toMatchObject({ gateway_ref: '991', copia_cola: 'fixture-pix', manual_confirmation: false });
  await page.getByAltText('QR Code Pix').waitFor();
  expect(provider.mock.calls.filter(([url, options]) => url.endsWith('/payments') && options.method === 'POST')).toHaveLength(1);
  expect(JSON.parse(provider.mock.calls[0][1].body)).toMatchObject({ transaction_amount: 100 });

  const statusUrl = `${tenantUrl}/status-reserva/${id}`;
  const pending = await context.request.get(statusUrl);
  expect(pending.status()).toBe(200);
  expect(await pending.json()).toMatchObject({ status: 'Pendente', status_pagamento: 'Pendente' });
  expect((await fixture.signedWebhook(app, 991, { secret: 'fixture-invalid-signature' })).status).toBe(403);
  expect(await db.getAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', [result.gateway_ref])).toBeUndefined();

  await beforeApproval(id);
  approve();
  expect((await fixture.signedWebhook(app, 991)).status).toBe(200);
  expect(await db.getAsync('SELECT status, status_pagamento FROM Reservas WHERE id=?', [id]))
    .toEqual({ status: 'Confirmada', status_pagamento: 'Pago' });
  expect((await fixture.signedWebhook(app, 991)).status).toBe(200);
  expect(await db.allAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', ['991']))
    .toEqual([{ amount_cents: 10000 }]);
  expect(await db.allAsync('SELECT reserva_id, amount_cents FROM PaymentAllocations WHERE gateway_ref=?', ['991']))
    .toEqual([{ reserva_id: id, amount_cents: 10000 }]);
  expect(await db.allAsync('SELECT valor, metodo FROM Pagamentos WHERE reserva_id=?', [id]))
    .toEqual([{ valor: 10000, metodo: 'Pix Online' }]);

  const settled = await context.request.get(statusUrl);
  expect(settled.status()).toBe(200);
  expect(await settled.json()).toEqual({ reserva_id: id, status: 'Confirmada', status_pagamento: 'Pago' });
  const slot = await db.getAsync('SELECT data_reserva, hora_inicio, quadra_id FROM Reservas WHERE id=?', [id]);
  const availability = await context.request.get(`${tenantUrl}/disponibilidade?data=${slot.data_reserva}&quadra_id=${slot.quadra_id}`);
  expect(availability.status()).toBe(200);
  const { quadras } = await availability.json();
  const court = quadras.find(court => court.quadra_id === slot.quadra_id);
  expect(court.slots).toContainEqual(expect.objectContaining({ hora_inicio: slot.hora_inicio, status: 'ocupado' }));

  await page.unroute(pollRoute);
  await page.getByRole('heading', { name: 'Reserva Garantida!' }).waitFor();
  await page.getByRole('button', { name: 'Ver Minhas Reservas', exact: true }).click();
  await page.getByRole('button', { name: `Comprovante #${id}`, exact: true }).waitFor();
  await page.getByText('Confirmada · Pago', { exact: true }).waitFor();
  expect(await db.getAsync('SELECT reserva_id FROM BookingCancellations WHERE reserva_id=?', [id])).toBeUndefined();
  return id;
}

it('atleta cancela pelo portal uma reserva paga, confirma o estorno e libera o horário', async () => {
  const { provider, approve } = await enablePixGateway();
  const bookingDate = '2099-12-01';
  await db.runAsync('UPDATE Reservas SET grupo_id=NULL WHERE id=1');
  const owner = await fixture.login(app, fixture.actors.owner);
  const charge = await fixture.auth(request(app).post('/api/pagamentos/gateway/cobranca'), owner)
    .send({ reserva_id: 1, metodo: 'Pix' }).expect(200);
  expect(charge.body.gateway_ref).toBe('991');
  approve();
  expect((await fixture.signedWebhook(app, 991)).status).toBe(200);

  await athleteLogin();
  await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
  const card = page.locator('div.rounded-2xl.border').filter({
    has: page.getByRole('button', { name: 'Comprovante #1', exact: true }),
  });
  await card.getByText('Confirmada · Pago', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Cancelar Reserva', exact: true }).click();
  const canceled = page.waitForResponse(response => response.url().endsWith('/cancelar-reserva/1') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Confirmar Cancelamento', exact: true }).click();
  expect((await canceled).status()).toBe(200);
  await card.getByText('Cancelada', { exact: true }).waitFor();
  const refunds = provider.mock.calls.filter(([url, options]) => url.endsWith('/991/refunds') && options.method === 'POST');
  expect(refunds).toHaveLength(1);
  expect(JSON.parse(refunds[0][1].body)).toEqual({ amount: 100 });
  expect((await fixture.signedWebhook(app, 991)).status).toBe(200);
  expect(await db.allAsync('SELECT valor, metodo FROM Pagamentos WHERE reserva_id=1 ORDER BY id'))
    .toEqual([{ valor: 10000, metodo: 'Pix Online' }, { valor: -10000, metodo: 'Estorno' }]);
  expect(await db.getAsync('SELECT status FROM TransacoesGateway WHERE gateway_ref=?', ['991'])).toEqual({ status: 'Estornado' });

  const availability = await context.request.get(`${sites.at(-1).origin}/api/public/tenant/arena-a/disponibilidade?data=${bookingDate}&quadra_id=1`);
  expect(availability.status()).toBe(200);
  const { quadras } = await availability.json();
  expect(quadras[0].slots).toContainEqual(expect.objectContaining({ hora_inicio: '10:00', status: 'disponivel' }));
  expect(quadras[0].slots).toContainEqual(expect.objectContaining({ hora_inicio: '11:00', status: 'ocupado' }));
}, 60000);
