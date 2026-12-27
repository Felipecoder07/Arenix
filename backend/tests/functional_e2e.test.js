const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const request = require('supertest');
const fixture = require('./helpers/securityFixture.cjs');
const { captureScenario, evidencePath, runExpandedMatrix } = require('./helpers/qaBrowserArtifacts.cjs');
const { startSmtpInbox } = require('./helpers/smtpInbox.cjs');
const { db } = fixture;

const sites = [];
const useBuiltSites = process.env.ARENIX_E2E_BUILDS === '1';
const watchBrowser = process.env.ARENIX_E2E_VISIBLE === '1';
let app, browser, context, page, smtp, sendEmail, deliverEmail, testUploads;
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
    define: directory === 'tela cliente' ? {
      'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify('fixture-google-client'),
      'import.meta.env.VITE_ENABLE_PUBLIC_BOOKING_CARD': JSON.stringify('true'),
    } : {},
    css: { postcss: { plugins: [tailwind({ ...tailwindConfig, content: [path.join(root, 'index.html').replaceAll('\\', '/'), path.join(root, 'src/**/*.{js,ts,jsx,tsx}').replaceAll('\\', '/')] })] } },
    server: { middlewareMode: true, hmr: { server }, host: '127.0.0.1' }, logLevel: 'error' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  sites.push({ vite, server, origin: 'http://127.0.0.1:' + server.address().port });
}
async function configureQaMail() {
  if (!runExpandedMatrix) {
    sendEmail = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);
    return;
  }
  smtp = await startSmtpInbox();
  vi.stubEnv('EMAIL_HOST', '127.0.0.1');
  vi.stubEnv('EMAIL_PORT', String(smtp.port));
  vi.stubEnv('EMAIL_USER', 'arenix-qa@example.test');
  vi.stubEnv('EMAIL_PASS', 'fixture-smtp');
  const nodemailer = require('nodemailer');
  const blockExternalSmtp = nodemailer.createTransport.getMockImplementation();
  nodemailer.createTransport.mockRestore();
  try {
    const emailService = require('../src/services/emailService');
    deliverEmail = emailService.sendEmail;
    sendEmail = vi.spyOn(emailService, 'sendEmail').mockResolvedValue(true);
  } finally {
    vi.spyOn(nodemailer, 'createTransport').mockImplementation(blockExternalSmtp);
  }
}

beforeAll(async () => {
  await configureQaMail();
  if (runExpandedMatrix) {
    testUploads = await fs.mkdtemp(path.join(os.tmpdir(), 'arenix-e2e-uploads-'));
    vi.stubEnv('UPLOADS_DIR', testUploads);
  }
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
  browser = await chromium.launch({
    headless: !watchBrowser, slowMo: watchBrowser ? 200 : 0, ...(channel ? { channel } : {}),
    ...(watchBrowser ? { args: ['--start-maximized'] } : {}),
  });
}, 60000);
beforeEach(async ({ task }) => {
  if (watchBrowser) console.log(`Iniciando no navegador: ${task.name}`);
  await fixture.seed();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('External requests disabled in E2E.')));
  const clientMobile = /^(QA-15|ENC-10 portal móvel|RT-04 exige senha no portal)/.test(task.name);
  context = await browser.newContext({
    timezoneId: 'America/Sao_Paulo',
    ...(clientMobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : watchBrowser ? { viewport: null } : {}),
  });
  await context.route('**/*', route => sites.some(site => new URL(route.request().url()).origin === site.origin)
    ? route.continue() : route.abort());
  page = await context.newPage();
  if (watchBrowser && !clientMobile) {
    const display = await context.newCDPSession(page);
    try {
      const { windowId } = await display.send('Browser.getWindowForTarget');
      await display.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    } finally { await display.detach(); }
  }
  page.setDefaultTimeout(15000);
  // The first navigation compiles both Vite applications on a cold cache. Keep
  // UI assertions at 15s, but allow that initial module compilation to finish.
  page.setDefaultNavigationTimeout(45000);
});
afterEach(async ({ task }) => {
  try {
    await captureScenario(page, task, 'arena');
  } finally {
    await context?.close();
    vi.unstubAllGlobals();
  }
});
afterAll(async () => {
  await browser?.close();
  for (const { vite, server } of sites) {
    await vite?.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  await fixture.close();
  await smtp?.close();
  if (testUploads && path.dirname(testUploads) === path.resolve(os.tmpdir()) &&
      path.basename(testUploads).startsWith('arenix-e2e-uploads-')) {
    await fs.rm(testUploads, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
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

async function athleteLogin(url = sites.at(-1).origin + '/arena/arena-a', tab = page, actor = fixture.actors.owner) {
  await tab.goto(url);
  await tab.getByRole('button', { name: 'Entrar', exact: true }).click();
  await tab.getByPlaceholder('seu@email.com').fill(`u${actor}@example.test`);
  await tab.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(fixture.PASSWORD);
  await tab.getByRole('button', { name: 'Entrar e Continuar' }).click();
  await tab.getByRole('button', { name: 'Entrar e Continuar' }).waitFor({ state: 'hidden' });
}

async function loginStaff(actor = fixture.actors.admin, tab = page) {
  await tab.goto(sites[0].origin + '/login');
  await tab.getByLabel('E-mail', { exact: true }).fill(`u${actor}@example.test`);
  await tab.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
  await tab.getByRole('button', { name: 'Entrar', exact: true }).click();
  await tab.waitForURL('**/admin/dashboard');
}

async function openManagerScreen(screen) {
  await loginStaff();
  await page.getByRole('link', { name: screen, exact: true }).click();
}

describe('rodada complementar', () => {
  it('landing mantém os planos e permite navegar pelo rodapé com teclado e mouse', async () => {
    const origin = sites[0].origin;
    await page.goto(origin);
    const footer = page.locator('footer');
    const link = name => footer.getByRole('link', { name, exact: true });
    await page.locator('#precos .pc-name').nth(2).waitFor();
    expect(await page.getByText('Não foi possível verificar a oferta de cadastro.', { exact: false }).count()).toBe(0);
    await link('Funcionalidades').click();
    await page.waitForURL(origin + '/#recursos');
    await link('Funcionalidades').focus();
    await page.keyboard.press('Tab');
    expect(await link('Preços').evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await page.waitForURL(origin + '/#precos');
    for (const name of ['Suporte técnico', 'Vendas']) {
      const contact = link(name);
      expect(new URL(await contact.getAttribute('href')).hostname).toBe('wa.me');
      expect(await contact.getAttribute('target')).toBe('_blank');
      expect(await contact.getAttribute('rel')).toContain('noopener');
    }
    await link('Preços').focus();
    await page.keyboard.press('Tab');
    expect(await link('Entrar como Arena').evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await page.waitForURL(origin + '/login');
    await page.goto(origin);
    await link('Criar conta').click();
    await page.waitForURL(origin + '/cadastro');
  }, 60000);

  it('falha no pré-carregamento preserva o relatório ativo e permite nova consulta', async () => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const occupancy = '**/api/relatorios/ocupacao?*';
    await page.route(occupancy, route => route.abort(), { times: 1 });
    const failed = page.waitForEvent('requestfailed', req => req.url().includes('/api/relatorios/ocupacao?'));
    await openManagerScreen('Relatórios');
    await failed;
    const panel = page.getByRole('tabpanel', { name: 'Faturamento' });
    await panel.waitFor();
    expect(await panel.getAttribute('aria-busy')).toBe('false');
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().includes('/api/relatorios/ocupacao?')),
      page.getByRole('tab', { name: 'Ocupação', exact: true }).click(),
    ]);
    expect(response.status()).toBe(200);
    await page.getByRole('tabpanel', { name: 'Ocupação' }).waitFor();
    await page.locator('#report-content[aria-busy="false"]').waitFor();
    expect(errors).toEqual([]);
  }, 60000);

  it('relatório repete a página e os filtros que falharam', async () => {
    await loginStaff();
    let failed = 0;
    await page.route('**/api/relatorios/reservas?*', route => {
      const params = new URL(route.request().url()).searchParams;
      const number = Number(params.get('pagina'));
      if (number === 2 && failed < 2) {
        failed += 1;
        return failed === 1
          ? route.fulfill({ status: 503, json: { error: 'Relatório temporariamente indisponível.' } })
          : route.fulfill({ status: 503, contentType: 'text/html', body: '<p>Serviço indisponível</p>' });
      }
      return route.fulfill({ json: { reservas: [], paginacao: { pagina: number, total: 51, totalPaginas: 2 } } });
    });
    await page.goto(sites[0].origin + '/admin/relatorios?aba=reservas');
    const quadra = page.locator('#rel-quadra');
    const isReport = res => new URL(res.url()).pathname === '/api/relatorios/reservas';
    await page.getByText('Página 1 de 2', { exact: true }).waitFor();
    await quadra.selectOption('1');
    await Promise.all([
      page.waitForResponse(res => isReport(res) && new URL(res.url()).searchParams.get('quadra_id') === '1'),
      page.getByRole('button', { name: 'Gerar Relatório', exact: true }).click(),
    ]);
    await quadra.selectOption('');
    const [failure] = await Promise.all([
      page.waitForResponse(res => isReport(res) && res.status() === 503),
      page.getByRole('button', { name: 'Próxima', exact: true }).click(),
    ]);
    const [retried] = await Promise.all([
      page.waitForResponse(isReport),
      page.getByRole('button', { name: 'Tentar novamente', exact: true }).click(),
    ]);
    expect(new URL(retried.url()).search).toBe(new URL(failure.url()).search);
    await page.getByText('Não foi possível gerar o relatório.', { exact: true }).waitFor();
    const [recovered] = await Promise.all([
      page.waitForResponse(isReport),
      page.getByRole('button', { name: 'Tentar novamente', exact: true }).click(),
    ]);
    expect(new URL(recovered.url()).search).toBe(new URL(failure.url()).search);
    await page.getByText('Página 2 de 2', { exact: true }).waitFor();
    expect(await quadra.inputValue()).toBe('');
    expect(await page.getByRole('button', { name: 'Exportar relatório' }).isEnabled()).toBe(true);
  }, 60000);

  it('landing explica quando o catálogo não tem planos online para o ciclo', async () => {
    await page.route('**/api/auth/planos', route => route.fulfill({ json: [{
      id: 1, nome: 'Basic', max_quadras: 2, max_usuarios: 3, valor_mensal: 80, valor_anual: 0,
    }] }));
    await page.goto(sites[0].origin);
    const pricing = page.locator('#precos');
    await pricing.getByText('Básico', { exact: true }).waitFor();
    await pricing.getByRole('button', { name: 'Anual', exact: true }).click();
    expect(await pricing.getByText('Não há planos com contratação online neste ciclo.', { exact: true }).count()).toBe(1);
    await pricing.getByRole('button', { name: 'Falar com vendas', exact: true }).waitFor();
    await pricing.getByRole('button', { name: 'Mensal', exact: true }).click();
    await pricing.getByText('Básico', { exact: true }).waitFor();
  }, 60000);

  it('landing recupera catálogo e oferta separadamente e mantém o ciclo anual', async () => {
    let plansRequests = 0;
    let offerRequests = 0;
    let plansUnavailable = true;
    let offerUnavailable = true;
    await page.route('**/api/auth/planos', route => {
      plansRequests += 1;
      return plansUnavailable ? route.fulfill({ status: 503 }) : route.fulfill({ json: [{
        id: 1, nome: 'Basic', max_quadras: 2, max_usuarios: 3, valor_mensal: 80, valor_anual: 64,
      }] });
    });
    await page.route('**/api/auth/cadastro-comercial', route => {
      offerRequests += 1;
      return offerUnavailable ? route.fulfill({ status: 503 }) : route.fulfill({ json: {
        habilitado: true, trial_dias: 14, termos_url: null, privacidade_url: null,
      } });
    });
    await page.goto(sites[0].origin);
    const pricing = page.locator('#precos');
    await pricing.getByRole('alert').waitFor();
    await page.getByText('Não foi possível verificar a oferta de cadastro.', { exact: true }).waitFor();
    await pricing.getByRole('button', { name: /^Anual/ }).click();
    const originalOfferRequests = offerRequests;
    plansUnavailable = false;
    await pricing.getByRole('button', { name: 'Tentar carregar os planos novamente' }).click();
    await pricing.getByText('Básico', { exact: true }).waitFor();
    expect(await pricing.getByRole('button', { name: /^Anual/ }).getAttribute('aria-pressed')).toBe('true');
    expect(offerRequests).toBe(originalOfferRequests);
    const requestsAfterPlansRetry = plansRequests;
    offerUnavailable = false;
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
    await page.getByRole('button', { name: 'Testar 14 dias grátis' }).waitFor();
    expect(plansRequests).toBe(requestsAfterPlansRetry);
    expect(await pricing.getByRole('button', { name: /^Anual/ }).getAttribute('aria-pressed')).toBe('true');
  }, 60000);

  it.each([
    ['Faturamento', 'faturamento'],
    ['Ocupação', 'ocupacao'],
    ['Inadimplência', 'inadimplencia'],
    ['Cancelamentos', 'cancelamentos'],
    ['Formas de Pag.', 'formas-pagamento'],
    ['Horários', 'horarios-pico'],
    ['Top Clientes', 'top-clientes'],
  ])('gestor consulta e exporta o relatório %s', async (label, endpoint) => {
    await openManagerScreen('Relatórios');
    const tab = page.getByRole('tab', { name: label, exact: true });
    await tab.click();
    expect(await tab.getAttribute('aria-selected')).toBe('true');
    const exportButton = page.getByRole('button', { name: 'Exportar relatório' });
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^relatorio_${endpoint}_.*\\.csv$`));
    expect((await fs.readFile(await download.path(), 'utf8')).trim().length).toBeGreaterThan(0);
  }, 60000);

  it('gestor exporta o CSV do Caixa com valor e saldo da própria arena', async () => {
    await openManagerScreen('Pagamentos');
    await page.getByText('Owner', { exact: true }).first().waitFor();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar CSV', exact: true }).click(),
    ]);
    const csv = await fs.readFile(await download.path(), 'utf8');
    expect(download.suggestedFilename()).toMatch(/^pagamentos_.*\.csv$/);
    expect(csv).toContain('"Valor Total";"Pago";"Saldo"');
    expect(csv).toContain('"Status";"Desconto"');
    expect(csv).toContain('"Owner";"Court A"');
    expect(csv).not.toContain('"Foreign"');
  }, 60000);

  it('gestor salva a preferência de e-mail e a encontra após recarregar', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Notificações', exact: true }).click();
    const preference = page.getByRole('switch', { name: /confirmação de reserva por e-mail/ });
    const current = await preference.getAttribute('aria-checked');
    expect(['true', 'false']).toContain(current);
    await preference.click();
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/minha') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar notificações', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    await page.reload();
    expect(await preference.getAttribute('aria-checked')).toBe(current === 'true' ? 'false' : 'true');
  }, 60000);

  it('cliente atualiza o nome no perfil do portal e consulta o valor persistido', async () => {
    await athleteLogin();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    // O nome inicial vem da sessão; o CPF é preenchido somente após carregar o perfil.
    await expect.poll(() => page.getByPlaceholder('000.000.000-00').inputValue(), { timeout: 10000 })
      .toBe('11111111111');
    const name = 'Atleta Perfil Atualizado';
    await page.getByPlaceholder('Seu Nome Completo').fill(name);
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/arena-a/meu-perfil') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar Dados Pessoais' }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    expect(saved.request().postDataJSON()).toMatchObject({ nome: name });
    await page.getByText('Dados pessoais atualizados!').waitFor();
    expect(await db.getAsync('SELECT nome FROM Clientes WHERE id=1 AND tenant_id=1')).toEqual({ nome: name });
    await page.reload();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    await expect.poll(() => page.getByPlaceholder('Seu Nome Completo').inputValue(), { timeout: 10000 })
      .toBe(name);
  }, 60000);
});

describe('rodada de gestão', () => {
  it('gestor cria quadra com modalidade e preço e confirma no portal', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Nova quadra', exact: true }).click();
    const name = 'Quadra Teste de Cadastro';
    await page.getByPlaceholder('Ex: Quadra 1, areia...').fill(name);
    await page.getByPlaceholder('Nova modalidade...').fill('Padel');
    await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
    const prices = await page.getByRole('textbox', { name: /^Preço por hora de / }).all();
    expect(prices.length).toBeGreaterThan(0);
    for (const price of prices) await price.fill('150,00');
    const [created] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/quadras') && res.request().method() === 'POST'),
      page.getByRole('button', { name: 'Salvar alterações', exact: true }).click(),
    ]);
    expect(created.ok()).toBe(true);
    await page.getByText(name, { exact: true }).waitFor();
    expect(await db.getAsync('SELECT preco_base FROM Quadras WHERE nome = ?', [name])).toEqual({ preco_base: 15000 });
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    await page.getByText(name, { exact: true }).first().waitFor();
  }, 60000);

  it('gestor arquiva e reativa cliente mantendo as reservas', async () => {
    await openManagerScreen('Clientes');
    const row = page.locator('[data-pencil-name="Linha Cliente Owner"]');
    const open = () => row.getByRole('button', { name: 'Ver', exact: true }).click();
    await open();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Arquivar', exact: true }).click();
    await page.getByText('Cliente arquivado. Histórico preservado.', { exact: true }).waitFor();
    await row.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /Arquivados/ }).click();
    await open();
    await page.getByRole('button', { name: 'Reativar', exact: true }).click();
    await page.getByText('Cliente reativado com sucesso!', { exact: true }).waitFor();
    expect(await db.getAsync('SELECT ativo FROM Clientes WHERE id = 1')).toEqual({ ativo: 1 });
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM Reservas WHERE cliente_id = 1')).toEqual({ total: 2 });
  }, 60000);

  it('RT-04 exige senha no portal e exclui a conta somente após confirmar a senha correta', async () => {
    await athleteLogin();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    const trigger = page.getByRole('button', { name: 'Excluir Minha Conta (LGPD)', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Excluir Conta (LGPD)' });
    const password = dialog.getByLabel('Senha atual');
    const submit = dialog.getByRole('button', { name: 'Confirmar Exclusão' });
    const origin = sites.at(-1).origin;
    const tenant = origin + '/api/public/tenant/arena-a';
    const endpoint = tenant + '/excluir-conta';
    const requests = [];
    page.on('request', request => {
      if (request.url() === endpoint && request.method() === 'POST') requests.push(request);
    });
    const session = await fixture.login(app, fixture.actors.owner);
    const confirm = async () => {
      const response = page.waitForResponse(res => res.url() === endpoint && res.request().method() === 'POST');
      await submit.click();
      return response;
    };
    const bookings = await db.allAsync('SELECT id, cliente_id, status FROM Reservas WHERE tenant_id=1 ORDER BY id');

    await trigger.click();
    await password.waitFor();
    expect(await password.evaluate(input => document.activeElement === input)).toBe(true);
    expect(await submit.isDisabled()).toBe(true);
    await password.fill('Senha de teste para descartar');
    await password.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await trigger.click();
    expect(await password.inputValue()).toBe('');
    await password.fill('Outra senha para descartar');
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(requests).toHaveLength(0);

    await trigger.click();
    const capture = evidencePath('rt-04-senha-atual.png');
    if (capture) await dialog.screenshot({ path: capture });
    await page.route(endpoint, route => route.abort(), { times: 1 });
    await password.fill(fixture.PASSWORD);
    await submit.click();
    await dialog.getByRole('alert').getByText('Falha de conexão com o servidor.').waitFor();
    expect(await submit.isEnabled()).toBe(true);
    expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id=?', [fixture.actors.owner])).toEqual({ ativo: 1 });

    await password.fill('Senha incorreta da fixture');
    const denied = await confirm();
    expect(denied.status()).toBe(403);
    await dialog.getByRole('alert').getByText(/Senha incorreta/).waitFor();
    expect(await password.inputValue()).toBe('');
    expect((await context.request.get(tenant + '/meu-perfil')).status()).toBe(200);
    const deniedCapture = evidencePath('rt-04-senha-incorreta.png');
    if (deniedCapture) await dialog.screenshot({ path: deniedCapture });

    await password.fill(fixture.PASSWORD);
    await page.route(endpoint, async route => {
      await submit.and(page.locator('button:disabled')).waitFor();
      await submit.evaluate(button => button.click());
      await route.continue();
    }, { times: 1 });
    const deleted = await confirm();
    expect(deleted.status()).toBe(200);
    expect(deleted.request().postDataJSON()).toEqual({ senha: fixture.PASSWORD });
    await page.getByRole('status').getByText('Sua conta foi excluída.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Entrar', exact: true }).waitFor();
    expect(requests).toHaveLength(3);
    expect(await page.evaluate(() => localStorage.getItem('athlete_profile'))).toBeNull();
    expect((await context.request.get(tenant + '/meu-perfil')).status()).toBe(401);
    await fixture.auth(request(app).get('/api/public/tenant/arena-a/meu-perfil'), session).expect(401);
    const deniedLogin = await context.request.post(tenant + '/login', {
      data: { email: `u${fixture.actors.owner}@example.test`, senha: fixture.PASSWORD },
    });
    expect(deniedLogin.status()).toBe(401);
    expect(await db.getAsync('SELECT nome,email,telefone,cpf,ativo FROM Clientes WHERE id=1'))
      .toEqual({ nome: 'Conta removida', email: null, telefone: null, cpf: null, ativo: 0 });
    expect(await db.allAsync('SELECT id, cliente_id, status FROM Reservas WHERE tenant_id=1 ORDER BY id')).toEqual(bookings);
    const successCapture = evidencePath('rt-04-conta-excluida.png');
    if (successCapture) await page.screenshot({ path: successCapture });
  }, 90000);

  it('RT-04 encaminha ao login quando a sessão expira antes da exclusão', async () => {
    await athleteLogin();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    await page.getByRole('button', { name: 'Excluir Minha Conta (LGPD)' }).click();
    const dialog = page.getByRole('dialog', { name: 'Excluir Conta (LGPD)' });
    await dialog.getByLabel('Senha atual').fill(fixture.PASSWORD);
    await db.runAsync('UPDATE AuthSessions SET expires=0 WHERE usuario_id=?', [fixture.actors.owner]);
    const response = page.waitForResponse(res => res.url().endsWith('/arena-a/excluir-conta') && res.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Confirmar Exclusão' }).click();
    expect((await response).status()).toBe(401);
    await page.getByRole('button', { name: 'Entrar e Continuar' }).waitFor();
    expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id=?', [fixture.actors.owner])).toEqual({ ativo: 1 });
  }, 60000);
});

describe('rodada da Agenda', () => {
  async function openTomorrowOnAgenda() {
    await openManagerScreen('Reservas');
    await page.getByTitle('Próximo dia').click();
  }

  async function expectPublicSlot(date, hour, status) {
    const portal = sites.at(-1).origin;
    const availability = await context.request.get(
      `${portal}/api/public/tenant/arena-a/disponibilidade?data=${date}&quadra_id=1`,
    );
    expect(availability.ok()).toBe(true);
    const { quadras } = await availability.json();
    expect(quadras.find(court => court.quadra_id === 1)?.slots)
      .toContainEqual(expect.objectContaining({ hora_inicio: hour, status }));
  }

  it('gestor faz uma reserva manual para um cliente cadastrado', async () => {
    await openTomorrowOnAgenda();
    await page.getByRole('button', { name: 'Nova reserva', exact: true }).click();
    const form = page.locator('[data-pencil-name="Modal Nova Reserva"]');
    await form.getByPlaceholder('Buscar atleta por nome ou WhatsApp...').fill('Owner');
    await form.getByText('Owner', { exact: true }).click();
    await form.locator('[data-pencil-name="Select Quadra"] select').selectOption('1');
    await form.locator('[data-pencil-name="Select Modalidade"] select').selectOption({ index: 1 });
    await form.locator('[data-pencil-name="Select Inicio"] select').selectOption('10:00');
    await form.locator('[data-pencil-name="Select Fim"] select').selectOption('11:00');
    const [booked] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/reservas') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Confirmar Reserva', exact: true }).click(),
    ]);
    expect(booked.status()).toBe(201);
    const { reserva_id } = await booked.json();
    const stored = await db.getAsync('SELECT * FROM Reservas WHERE id = ?', [reserva_id]);
    expect(stored).toMatchObject({ quadra_id: 1, cliente_id: 1, hora_inicio: '10:00', hora_fim: '11:00' });
    await expectPublicSlot(stored.data_reserva, '10:00', 'ocupado');
  }, 60000);

  it('gestor bloqueia horário na Agenda e o portal o marca como ocupado', async () => {
    await openTomorrowOnAgenda();
    await page.getByRole('button', { name: 'Bloquear quadra', exact: true }).click();
    await page.locator('#bq-quadra').selectOption('1');
    await page.locator('#bq-inicio').selectOption('14:00');
    await page.locator('#bq-fim').selectOption('15:00');
    const reason = 'Manutenção de teste';
    await page.getByPlaceholder('Ex: Torneio Interno, Manutenção da Rede, Aulão...').fill(reason);
    const [blocked] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/reservas/bloqueios') && res.request().method() === 'POST'),
      page.getByRole('button', { name: 'Confirmar bloqueio', exact: true }).click(),
    ]);
    expect(blocked.ok()).toBe(true);
    await page.getByText('Quadra bloqueada com sucesso!', { exact: true }).waitFor();
    const stored = await db.getAsync('SELECT data_bloqueio FROM Bloqueios WHERE motivo = ?', [reason]);
    await expectPublicSlot(stored.data_bloqueio, '14:00', 'ocupado');
  }, 60000);

  it('gestor libera uma hora do bloqueio e depois o restante do período', async () => {
    const day = new Date(`${require('../src/utils/dateUtils').getTodayString()}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + 1);
    const date = day.toISOString().slice(0, 10);
    const session = await fixture.login(app);
    const reason = 'Bloqueio para liberar';
    await fixture.auth(request(app).post('/api/reservas/bloqueios'), session)
      .send({ quadra_id: 1, data_bloqueio: date, hora_inicio: '14:00', hora_fim: '16:00', motivo: reason })
      .expect(201);
    await openTomorrowOnAgenda();
    await page.getByTitle(`${reason} · 14:00 às 16:00`).first().click();
    await page.getByRole('button', { name: 'Liberar das 14:00 às 15:00', exact: true }).click();
    await page.getByText('Bloqueio removido com sucesso!', { exact: true }).waitFor();
    await expectPublicSlot(date, '14:00', 'disponivel');
    await expectPublicSlot(date, '15:00', 'ocupado');
    await page.getByTitle(`${reason} · 15:00 às 16:00`).click();
    await page.getByRole('button', { name: /Desbloquear todo o período/ }).click();
    await page.getByTitle(`${reason} · 15:00 às 16:00`).waitFor({ state: 'hidden' });
    await expectPublicSlot(date, '15:00', 'disponivel');
  }, 60000);
});

describe('rodada de acesso e assinatura', () => {
  it('CONTA-34 exclui a conta de equipe no painel do gestor e mantém a arena ativa', async () => {
    await loginStaff(fixture.actors.manager);
    await page.getByRole('link', { name: 'Minha conta', exact: true }).click();
    await page.getByRole('button', { name: 'Excluir minha conta', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Excluir minha conta' });
    const preview = evidencePath('conta-34-equipe-confirmacao.png');
    if (preview) await dialog.screenshot({ path: preview });
    await dialog.getByRole('button', { name: 'Voltar' }).click();
    expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id=6')).toEqual({ ativo:1 });
    await page.getByRole('button', { name: 'Excluir minha conta', exact: true }).click();
    await dialog.getByLabel('Senha atual').fill('senha incorreta');
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await dialog.getByRole('alert').waitFor();
    await dialog.getByLabel('Senha atual').fill(fixture.PASSWORD);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await page.getByText('Sua conta foi excluída e suas sessões foram encerradas.', { exact: true }).waitFor();
    expect(await db.getAsync('SELECT status FROM Arenas WHERE id=1')).toEqual({ status:1 });
    expect((await context.request.get(sites[0].origin + '/api/auth/me')).status()).toBe(401);
    const capture = evidencePath('conta-34-equipe-excluida.png');
    if (capture) await page.screenshot({ path: capture });
  }, 60000);

  it('CONTA-34 transfere com aceite e permite ao titular anterior excluir a conta', async () => {
    await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1)');
    await openManagerScreen('Minha conta');
    const deleteButton = page.getByRole('button', { name: 'Excluir minha conta', exact: true });
    await page.getByText('Transfira a titularidade ou conclua o encerramento da arena.', { exact: false }).waitFor();
    expect(await deleteButton.isDisabled()).toBe(true);
    await page.getByLabel('Novo titular de Arena A').selectOption(String(fixture.actors.manager));
    await page.getByRole('button', { name: 'Solicitar transferência', exact: true }).click();
    async function confirm(name) {
      const dialog = page.getByRole('dialog', { name });
      await dialog.getByLabel('Senha atual').fill(fixture.PASSWORD);
      await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    }
    await confirm('Solicitar transferência');
    await page.getByText('Aguardando aceite de User6', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    async function accountLogin(actor) {
      await page.getByLabel('E-mail', { exact: true }).fill(`u${actor}@example.test`);
      await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
      await page.getByRole('button', { name: 'Entrar em Minha conta' }).click();
    }
    await accountLogin(fixture.actors.manager);
    await page.getByRole('button', { name: 'Aceitar titularidade' }).click();
    await confirm('Aceitar titularidade');
    await page.getByText('Titularidade aceita. Entre novamente para acessar como administrador.').waitFor();
    await accountLogin(fixture.actors.admin);
    await deleteButton.click();
    await confirm('Excluir minha conta');
    await page.getByText('Sua conta foi excluída e suas sessões foram encerradas.', { exact: true }).waitFor();
    expect(await db.getAsync('SELECT usuario_id FROM ResponsaveisCadastroArena WHERE arena_id=1')).toEqual({ usuario_id:6 });
    const capture = evidencePath('conta-34-titular-anterior-excluido.png');
    if (capture) await page.screenshot({ path: capture });
  }, 90000);

  it('CONTA-37 atualiza os impedimentos e libera a exclusão após o encerramento definitivo', async () => {
    await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1)');
    const hoje = require('../src/utils/dateUtils').getTodayString();
    const data = require('../src/services/saasCalendarService').adicionarDias(hoje, 10);
    await db.runAsync('UPDATE Arenas SET trial_expira_em=? WHERE id=1', [data]);
    await db.runAsync("INSERT INTO Pagamentos(reserva_id,valor,metodo) VALUES (1,2500,'Dinheiro')");
    const admin = await fixture.login(app);
    const endpoint = '/api/arenas/encerramento';
    const { body } = await fixture.auth(request(app).get(endpoint),admin).expect(200);
    await fixture.auth(request(app).post(endpoint),admin).send({ corte:body.corte,revisao:body.revisao,senha_atual:fixture.PASSWORD }).expect(200);
    await openManagerScreen('Minha conta');
    await page.getByText('Aguarde a data de corte', { exact: false }).waitFor();
    await page.getByText('Devolução manual pendente', { exact: false }).waitFor();
    expect(await page.getByRole('button', { name:'Excluir minha conta', exact:true }).isDisabled()).toBe(true);
    const capture = evidencePath('conta-37-impedimentos.png');
    if (capture) await page.screenshot({ path: capture });
    await fixture.auth(request(app).post(endpoint + '/reservas/1/estorno'),admin).send({
      senha_atual:fixture.PASSWORD,comprovante:'REFERENCIA-1234',
    }).expect(200);
    await page.getByRole('button', { name:'Atualizar situação' }).click();
    await page.getByText('Devolução manual pendente', { exact: false }).waitFor({ state:'hidden' });
    await page.getByText('Aguarde a data de corte', { exact: false }).waitFor();
    const clock = vi.spyOn(require('../src/utils/dateUtils'),'getTodayString').mockReturnValue(data);
    try {
      await require('../src/services/arenaClosureService').processClosures(1);
      await page.getByRole('button', { name:'Atualizar situação' }).click();
      const remove = page.getByRole('button', { name:'Excluir minha conta', exact:true });
      await remove.click();
      const dialog = page.getByRole('dialog', { name:'Excluir minha conta' });
      await dialog.getByLabel('Senha atual').fill(fixture.PASSWORD);
      await dialog.getByRole('button', { name:'Confirmar', exact:true }).click();
      await page.getByText('Sua conta foi excluída e suas sessões foram encerradas.').waitFor();
      const done = evidencePath('conta-37-exclusao-apos-encerramento.png');
      if (done) await page.screenshot({ path: done });
    } finally { clock.mockRestore(); }
  }, 90000);

  it('ENC-10 encerra a arena no painel do gestor em desktop e preserva o histórico', async () => {
    await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1)');
    const dates = require('../src/utils/dateUtils');
    const { adicionarDias } = require('../src/services/saasCalendarService');
    const cutoff = adicionarDias(dates.getTodayString(), 10);
    await db.runAsync('UPDATE Arenas SET trial_expira_em=? WHERE id=1', [cutoff]);
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Arena', exact: true }).click();
    await page.getByRole('button', { name: 'Encerrar arena', exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Encerramento da arena', exact: true }) });
    await expect.poll(() => dialog.getByLabel('Data de encerramento').inputValue()).toBe(cutoff);
    const initial = evidencePath('enc-10-gestor-desktop-previa.png');
    if (initial) await dialog.screenshot({ path: initial });
    await dialog.getByLabel('Senha atual').fill(fixture.PASSWORD);
    await dialog.getByRole('button', { name: 'Confirmar encerramento' }).click();
    await dialog.getByText('Encerramento solicitado', { exact: false }).waitFor();
    const tenant = sites.at(-1).origin + '/api/public/tenant/arena-a';
    expect((await context.request.get(tenant)).status()).toBe(403);
    const clock = vi.spyOn(dates, 'getTodayString').mockReturnValue(cutoff);
    try {
      await require('../src/services/arenaClosureService').processClosures(1);
      await page.goto(sites[0].origin + '/admin/assinatura');
      await page.getByRole('button', { name: 'Acompanhar encerramento' }).click();
      await dialog.getByText('Arena encerrada', { exact: false }).waitFor();
      const download = page.waitForEvent('download');
      await dialog.getByRole('link', { name: 'Baixar histórico' }).click();
      expect((await download).suggestedFilename()).toBe('historico-arena.json');
      const completed = evidencePath('enc-10-gestor-desktop-conclusao.png');
      if (completed) await dialog.screenshot({ path: completed });
    } finally { clock.mockRestore(); }
  }, 90000);

  it('ENC-10 portal móvel da Tela Cliente informa que os agendamentos foram encerrados', async () => {
    const path = '/api/arenas/encerramento';
    await db.runAsync('INSERT INTO ResponsaveisCadastroArena(arena_id,usuario_id) VALUES (1,1)');
    const admin = await fixture.login(app);
    const { body } = await fixture.auth(request(app).get(path), admin).expect(200);
    await fixture.auth(request(app).post(path), admin).send({
      corte: body.corte, revisao: body.revisao, senha_atual: fixture.PASSWORD,
    }).expect(200);
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    await page.getByRole('heading', { name: 'Agendamentos Suspensos' }).waitFor();
    await page.getByText('Os agendamentos desta arena estão encerrados.', { exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Avançar', exact: true }).count()).toBe(0);
    const capture = evidencePath('enc-10-tela-cliente-mobile.png');
    if (capture) await page.screenshot({ path: capture });
  }, 60000);

  it('cancelamento da assinatura preserva a vigência, retira a renovação e mantém o histórico', async () => {
    const dates = require('../src/utils/dateUtils');
    const { adicionarDias } = require('../src/services/saasCalendarService');
    const hoje = dates.getTodayString();
    const fim = adicionarDias(hoje, 10);
    const plan = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Basic'");
    await db.runAsync('UPDATE Arenas SET plano_id=?, trial_expira_em=NULL WHERE id=1', [plan.id]);
    const invoices = await db.allAsync(`INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,ciclo,status,data_vencimento,periodo_fim)
      VALUES (1,?,4999,'mensal','Paga',?,?),(1,?,4999,'mensal','Pendente',?,?) RETURNING id`,
    [plan.id, adicionarDias(hoje, -20), fim, plan.id, fim, adicionarDias(fim, 30)]);
    await openManagerScreen('Assinatura');
    await page.getByRole('button', { name: 'Cancelar assinatura', exact: true }).click();
    const confirmation = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Cancelar assinatura' }) });
    const password = confirmation.getByLabel('Senha atual');
    const confirm = confirmation.getByRole('button', { name: 'Confirmar cancelamento' });
    await confirmation.getByText('Faturas que serão canceladas', { exact: true }).waitFor();
    await confirmation.getByText(fim.split('-').reverse().join('/'), { exact: true }).waitFor();
    expect(await confirm.isDisabled()).toBe(true);
    const previewCapture = evidencePath('cancelamento-previa.png');
    if (previewCapture) await confirmation.screenshot({ path: previewCapture });
    await password.fill('Senha incorreta da fixture');
    await confirm.click();
    await confirmation.getByRole('alert').waitFor();
    await password.fill(fixture.PASSWORD);
    await confirm.click();
    await page.getByText('Renovação cancelada', { exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Trocar plano', exact: true }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Pagar antecipado', exact: true }).count()).toBe(0);
    expect(await db.getAsync('SELECT assinatura_encerra_em, status FROM Arenas WHERE id=1'))
      .toEqual({ assinatura_encerra_em: fim, status: 1 });
    expect((await context.request.get(sites.at(-1).origin + '/api/public/tenant/arena-a')).status()).toBe(200);
    const savedCapture = evidencePath('renovacao-cancelada.png');
    if (savedCapture) await page.screenshot({ path: savedCapture });
    const clock = vi.spyOn(dates, 'getTodayString').mockReturnValue(fim);
    try {
      await page.reload();
      await page.getByText('Renovação cancelada', { exact: true }).waitFor();
      expect((await context.request.get(sites.at(-1).origin + '/api/public/tenant/arena-a')).status()).toBe(403);
      expect((await context.request.get(sites[0].origin + '/api/tenant/assinatura/faturas')).status()).toBe(200);
      expect(await page.getByRole('button', { name: 'Recibo', exact: true }).count()).toBeGreaterThan(0);
    } finally {
      clock.mockRestore();
      await db.runAsync('DELETE FROM FaturasSaaS WHERE id IN (?,?)', invoices.map(fatura => fatura.id));
    }
  }, 90000);

  it.each(['mensal', 'anual'])('pagamento %s antes do cancelamento mantém a Agenda até o fim da vigência', async (cycle) => {
    const dates = require('../src/utils/dateUtils');
    const { adicionarDias } = require('../src/services/saasCalendarService');
    const today = dates.getTodayString();
    const lastDay = dates.calcularProximaDataVencimento(today, Number(today.slice(8)), cycle);
    const origin = sites[0].origin;
    const publicTenant = sites.at(-1).origin + '/api/public/tenant/arena-a';
    const basic = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Basic'");
    await db.runAsync('UPDATE Arenas SET plano_id=?,ciclo_cobranca=?,trial_expira_em=? WHERE id=1', [basic.id, cycle, today]);
    await db.runAsync("UPDATE ConfiguracoesSaaS SET valor='' WHERE chave='mp_master_access_token'");
    const existingInvoices = await db.allAsync('SELECT id FROM FaturasSaaS WHERE tenant_id=1');
    const existingIds = new Set(existingInvoices.map(invoice => invoice.id));
    let clock;
    try {
      await openManagerScreen('Assinatura');
      const [charge] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/adiantar-fatura')),
        page.getByRole('button', { name: 'Pagar mensalidade', exact: true }).click(),
      ]);
      const chargeBody = await charge.json();
      expect(charge.status(), JSON.stringify(chargeBody.error)).toBe(200);
      const { fatura_id: invoiceId } = chargeBody;
      await page.getByAltText('QR Code Pix').waitFor();
      const csrf = (await context.cookies()).find(cookie => cookie.name === 'cm_csrf');
      const payment = await context.request.post(`${origin}/api/tenant/assinatura/faturas/${invoiceId}/simular-pagamento`, {
        headers: { 'x-csrf-token': csrf.value },
      });
      expect(payment.ok()).toBe(true);
      await page.getByText('Pagamento Confirmado!', { exact: true }).waitFor();
      const invoice = await db.getAsync('SELECT status,ciclo,data_vencimento,periodo_fim FROM FaturasSaaS WHERE id=?', [invoiceId]);
      expect(invoice).toEqual({ status: 'Paga', ciclo: cycle, data_vencimento: today, periodo_fim: lastDay });
      const paidCapture = evidencePath(`${cycle}-pix-confirmado.png`);
      if (paidCapture) await page.screenshot({ path: paidCapture });

      await page.reload();
      await page.getByRole('button', { name: 'Cancelar assinatura', exact: true }).click();
      const confirmation = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Cancelar assinatura' }) });
      await confirmation.getByText(lastDay.split('-').reverse().join('/'), { exact: true }).waitFor();
      await confirmation.getByLabel('Senha atual').fill(fixture.PASSWORD);
      const [canceled] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/assinatura/cancelamento') && res.request().method() === 'POST'),
        confirmation.getByRole('button', { name: 'Confirmar cancelamento' }).click(),
      ]);
      expect(canceled.ok()).toBe(true);
      expect(await canceled.json()).toMatchObject({ encerra_em: lastDay, efeito_imediato: false });
      await page.getByText('Renovação cancelada', { exact: true }).waitFor();
      const cancellationCapture = evidencePath(`${cycle}-renovacao-cancelada.png`);
      if (cancellationCapture) await page.screenshot({ path: cancellationCapture });
      expect((await context.request.get(publicTenant)).status()).toBe(200);

      await page.getByRole('button', { name: 'Sair', exact: true }).click();
      await page.waitForURL('**/login');
      await openManagerScreen('Reservas');
      await page.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
      const agendaAt = date => context.request.get(`${origin}/api/reservas/grade?data=${date}`);
      expect((await agendaAt(today)).status()).toBe(200);
      const agendaCapture = evidencePath(`${cycle}-agenda-apos-novo-login.png`);
      if (agendaCapture) await page.screenshot({ path: agendaCapture });

      const lastCoveredDay = adicionarDias(lastDay, -1);
      clock = vi.spyOn(dates, 'getTodayString').mockReturnValue(lastCoveredDay);
      await require('../src/jobs/cronSaaS').gerarFaturasVencidas(lastCoveredDay);
      await require('../src/jobs/bloqueioInadimplencia').executarBloqueioInadimplencia();
      expect((await agendaAt(lastCoveredDay)).status()).toBe(200);
      expect((await context.request.get(publicTenant)).status()).toBe(200);
      clock.mockReturnValue(lastDay);
      expect((await agendaAt(lastDay)).status()).toBe(403);
      expect((await context.request.get(publicTenant)).status()).toBe(403);
      const history = await context.request.get(`${origin}/api/tenant/assinatura/faturas`);
      expect(history.status()).toBe(200);
      expect(await db.getAsync('SELECT status FROM FaturasSaaS WHERE id=?', [invoiceId])).toEqual({ status: 'Paga' });
      const log = evidencePath(`${cycle}-vigencia.json`);
      if (log) await fs.writeFile(log, JSON.stringify({ invoice, lastCoveredDay, endDate: lastDay }, null, 2));
    } finally {
      clock?.mockRestore();
      const invoices = await db.allAsync('SELECT id FROM FaturasSaaS WHERE tenant_id=1');
      for (const invoice of invoices.filter(({ id }) => !existingIds.has(id))) {
        await db.runAsync('DELETE FROM FaturasSaaS WHERE id=?', [invoice.id]);
      }
    }
  }, 90000);

  it('recepção abre a Agenda e é redirecionada ao tentar acessar Assinatura', async () => {
    const origin = sites[0].origin;
    await loginStaff(fixture.actors.receptionist);
    await page.getByRole('link', { name: 'Reservas', exact: true }).click();
    await page.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
    await page.goto(origin + '/admin/assinatura');
    await page.waitForURL('**/admin/dashboard');
    const subscription = await context.request.get(origin + '/api/tenant/assinatura/plano');
    expect(subscription.status()).toBe(403);
  }, 60000);

  it('gerente entra em Relatórios, mas Auditoria fica restrita à administração', async () => {
    await loginStaff(fixture.actors.manager);
    await page.getByRole('link', { name: 'Relatórios', exact: true }).click();
    await page.getByRole('heading', { name: 'Relatórios', exact: true }).waitFor();
    await page.goto(sites[0].origin + '/admin/auditoria');
    await page.waitForURL('**/admin/dashboard');
  }, 60000);

  it('cliente cria conta no portal e sai pela tela de perfil', async () => {
    const origin = sites.at(-1).origin;
    await page.goto(origin + '/arena/arena-a');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByRole('button', { name: 'Criar conta grátis', exact: true }).click();
    await page.getByPlaceholder('Seu Nome Completo').fill('Atleta de Cadastro');
    await page.getByPlaceholder('WhatsApp (00) 900000000').fill('11912345678');
    await page.getByPlaceholder('seu@email.com').fill('novo-atleta@example.test');
    await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(fixture.PASSWORD);
    const [registration] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/arena-a/cadastro')),
      page.getByRole('button', { name: 'Criar Conta e Continuar' }).click(),
    ]);
    expect(registration.ok()).toBe(true);
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    await page.getByRole('button', { name: 'Sair da Minha Conta', exact: true }).click();
    await page.getByRole('button', { name: 'Entrar', exact: true }).waitFor();
    expect((await context.request.get(origin + '/api/public/tenant/arena-a/meu-perfil')).status()).toBe(401);
  }, 60000);

  it.each(['anual', 'mensal'])('QA-ASS-01 gestor troca para o plano Pro %s após Pix simulado e consulta o recibo', async (cycle) => {
    const basic = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome = 'Basic'");
    const pro = await db.getAsync("SELECT id, valor_anual, valor_mensal FROM PlanosSaaS WHERE nome = 'Pro'");
    const hoje = require('../src/utils/dateUtils').getTodayString();
    const { adicionarDias } = require('../src/services/saasCalendarService');
    const renovacao = adicionarDias(hoje, 15);
    const total = cycle === 'anual' ? pro.valor_anual * 12 - Math.round(basic.valor_mensal / 2)
      : Math.round((pro.valor_mensal - basic.valor_mensal) / 2);
    await db.runAsync("UPDATE Arenas SET plano_id = ?, ciclo_cobranca = 'mensal', dia_vencimento=? WHERE id = 1", [basic.id, Number(renovacao.slice(8))]);
    await db.runAsync("UPDATE ConfiguracoesSaaS SET valor = '' WHERE chave = 'mp_master_access_token'");
    await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id,plano_id,valor,ciclo,status,data_vencimento,periodo_fim)
      VALUES (1,?,?,'mensal','Paga',?,?)`, [basic.id, basic.valor_mensal, adicionarDias(hoje, -15), renovacao]);
    try {
      await openManagerScreen('Assinatura');
      await page.getByRole('button', { name: /Trocar plano/ }).click();
      if (cycle === 'anual') await page.getByRole('button', { name: 'Anual 12 meses' }).click();
      await page.locator('[data-pencil-name="Botão Refinado Pro"]').click();
      const [charge] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/solicitar-upgrade')),
        page.getByRole('button', { name: 'Confirmar e gerar Pix' }).click(),
      ]);
      expect(charge.request().postDataJSON()).toMatchObject({
        plano_id: pro.id, ciclo: cycle, valor_confirmado_centavos: total,
      });
      expect(charge.ok()).toBe(true);
      const { fatura_id, tipo, credito_centavos } = await charge.json();
      expect(tipo).toBe(cycle === 'anual' ? 'novo_ciclo' : 'proporcional');
      expect(credito_centavos).toBe(cycle === 'anual' ? Math.round(basic.valor_mensal / 2) : 0);
      await page.getByAltText('QR Code Pix').waitFor();
      expect(await db.getAsync('SELECT plano_id FROM Arenas WHERE id = 1')).toEqual({ plano_id: basic.id });
      const csrf = (await context.cookies()).find(cookie => cookie.name === 'cm_csrf');
      const paid = await context.request.post(`${sites[0].origin}/api/tenant/assinatura/faturas/${fatura_id}/simular-pagamento`, {
        headers: { 'x-csrf-token': csrf.value },
      });
      expect(paid.ok()).toBe(true);
      await page.getByText('Pagamento Confirmado!', { exact: true }).waitFor();
      expect(await db.getAsync('SELECT plano_id, ciclo_cobranca FROM Arenas WHERE id = 1'))
        .toEqual({ plano_id: pro.id, ciclo_cobranca: cycle });
      if (cycle === 'mensal') {
        expect(await db.getAsync('SELECT periodo_fim FROM FaturasSaaS WHERE id=?', [fatura_id]))
          .toEqual({ periodo_fim: renovacao });
        expect(await db.getAsync('SELECT dia_vencimento FROM Arenas WHERE id=1'))
          .toEqual({ dia_vencimento: Number(renovacao.slice(8)) });
      }
      await page.reload();
      await page.getByTitle('Ver Recibo').first().click();
      await page.getByRole('heading', { name: 'Recibo de Pagamento' }).waitFor();
      await page.evaluate(() => {
        window.print = () => document.body.setAttribute('data-receipt-printed', 'true');
      });
      await page.getByRole('button', { name: 'Imprimir Recibo', exact: true }).click();
      expect(await page.locator('body').getAttribute('data-receipt-printed')).toBe('true');
    } finally {
      await db.runAsync('UPDATE Arenas SET fatura_plano_pendente_id = NULL WHERE id = 1');
      await db.runAsync('DELETE FROM FaturasSaaS WHERE tenant_id = 1');
    }
  }, 60000);
});

describe('rodada de configuração e Caixa', () => {
  it('gestor salva nome e endereço da arena e confere os dados no portal', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Arena', exact: true }).click();
    const name = 'Arena A com cadastro atualizado';
    const address = 'Rua Quadra de Teste, 25';
    await page.getByLabel('Nome da arena *').fill(name);
    await page.getByLabel('Endereço', { exact: true }).fill(address);
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/minha') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar configurações', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    await page.reload();
    await expect.poll(() => page.getByLabel('Nome da arena *').inputValue()).toBe(name);
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.getByText(address, { exact: true }).waitFor();
  }, 60000);

  it('gestor registra dois pagamentos manuais e confere a quitação no Caixa', async () => {
    await openManagerScreen('Pagamentos');
    const register = page.locator('[data-pencil-name="Registrar Melhorado #1"]');
    for (const [amount, cents] of [['40,00', 4000], ['60,00', 6000]]) {
      await register.click();
      await page.getByLabel('Valor a pagar *').fill(amount);
      await page.getByLabel('Método *').selectOption('Dinheiro');
      const [paid] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/pagamentos') && res.request().method() === 'POST'),
        page.getByRole('button', { name: 'Salvar Pagamento', exact: true }).click(),
      ]);
      expect(paid.status()).toBe(201);
      expect(await db.getAsync('SELECT valor FROM Pagamentos WHERE reserva_id = 1 ORDER BY id DESC LIMIT 1'))
        .toEqual({ valor: cents });
      await page.getByRole('heading', { name: 'Registrar Pagamento' }).waitFor({ state: 'hidden' });
    }
    expect(await db.getAsync('SELECT status_pagamento FROM Reservas WHERE id = 1')).toEqual({ status_pagamento: 'Pago' });
    await page.getByRole('button', { name: /^Pagos \(/ }).click();
    await page.locator('[data-pencil-name="Estornar Melhorado #1"]').waitFor();
  }, 60000);
});

describe('cenários locais restantes', () => {
  it('cliente muda a senha pelo perfil e entra novamente com a senha nova', async () => {
    const newPassword = 'AtletaNovaSenha#2026';
    await athleteLogin();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
    await page.getByLabel('Senha atual', { exact: true }).fill(fixture.PASSWORD);
    await page.getByPlaceholder('Mínimo 8 caracteres').fill(newPassword);
    await page.getByPlaceholder('Repita a nova senha').fill(newPassword);
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/arena-a/meu-perfil') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Atualizar Senha', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    await page.getByText('Senha alterada com sucesso!', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Sair da Minha Conta', exact: true }).click();
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByPlaceholder('seu@email.com').fill('u2@example.test');
    await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(newPassword);
    await page.getByRole('button', { name: 'Entrar e Continuar', exact: true }).click();
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).waitFor();
  }, 60000);

  it('cliente de uma arena abre o portal legado e encontra o link de novo agendamento', async () => {
    await athleteLogin();
    const panel = sites[0].origin;
    await page.goto(panel + '/portal/novo-agendamento');
    await page.getByRole('heading', { name: 'Nova reserva', exact: true }).waitFor();
    const link = page.getByRole('link', { name: 'Abrir reservas da arena', exact: true });
    expect(new URL(await link.getAttribute('href'), panel).pathname).toBe('/arena/arena-a');
    await page.getByRole('link', { name: 'Voltar às minhas reservas' }).click();
    await page.waitForURL('**/portal');
    await page.getByRole('heading', { name: /Minhas Reservas/i }).waitFor();
  }, 60000);

  it('gestor cria, edita e remove um motivo de cancelamento local', async () => {
    await openManagerScreen('Configurações');
    await page.locator('[data-pencil-name="Aba Configurações Motivos de cancelamento"]').click();
    const field = page.getByPlaceholder('Ex: Problema com transporte');
    const name = 'Evento interno de teste';
    const changed = 'Evento interno revisado';
    await page.getByRole('button', { name: 'Adicionar motivo', exact: true }).click();
    await field.fill(name);
    await field.locator('xpath=ancestor::form').getByRole('button', { name: 'Adicionar motivo', exact: true }).click();
    await page.locator(`[data-pencil-name="Editar ${name}"]`).click();
    await field.fill(changed);
    await field.locator('xpath=ancestor::form').getByRole('button', { name: 'Salvar alterações', exact: true }).click();
    const remove = page.locator(`[data-pencil-name="Remover ${changed}"]`);
    page.once('dialog', dialog => dialog.accept());
    const [deleted] = await Promise.all([
      page.waitForResponse(res => res.url().includes('/api/motivos/') && res.request().method() === 'DELETE'),
      remove.click(),
    ]);
    expect(deleted.ok()).toBe(true);
    await remove.waitFor({ state: 'hidden' });
  }, 60000);

  it.each([
    { total: 14, consumidos: 0, percentual: 0 },
    { total: 14, consumidos: 7, percentual: 50 },
    { total: 21, consumidos: 7, percentual: 33 },
    { total: 30, consumidos: 0, percentual: 0 },
    { total: 14, consumidos: 13, percentual: 93 },
    { total: 14, consumidos: 14, percentual: null },
    { total: null, consumidos: 0, percentual: null },
  ])('RT-03 progresso correto para trial de $total dias com $consumidos consumidos', async caso => {
    const dates = require('../src/utils/dateUtils');
    const { adicionarDias } = require('../src/services/saasCalendarService');
    const hoje = dates.getTodayString();
    const restantes = (caso.total ?? 14) - caso.consumidos;
    const inicio = caso.total === null ? null : adicionarDias(hoje, -caso.consumidos);
    const fim = adicionarDias(hoje, restantes);
    await db.runAsync('UPDATE Arenas SET plano_id=1, criado_em=?, trial_expira_em=? WHERE id=1', [inicio, fim]);
    await loginStaff();
    const [response] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === '/api/tenant/assinatura/plano', { timeout: 30000 }),
      page.getByRole('link', { name: 'Assinatura', exact: true }).click(),
    ]);
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({
      em_trial: restantes > 0,
      dias_restantes_trial: restantes,
      dias_totais_trial: caso.total,
      trial_expira_em: fim,
    });
    const trial = page.getByText(/TRIAL ATIVO.*DIAS? RESTANTES?/i);
    const progresso = page.getByRole('progressbar', { name: 'Trial consumido' });
    if (restantes > 0) {
      await trial.waitFor();
      expect(await trial.innerText()).toMatch(new RegExp(`\\b${restantes} DIAS? RESTANTES?`));
      expect(await page.locator('[data-pencil-name="Valor Fim do trial"]').innerText())
        .toBe(fim.split('-').reverse().join('/'));
    } else {
      await page.locator('[data-pencil-name="Painel do Plano Atual"]').waitFor();
      expect(await trial.count()).toBe(0);
    }
    if (caso.percentual === null) {
      expect(await progresso.count()).toBe(0);
    } else {
      expect(await progresso.getAttribute('aria-valuenow')).toBe(String(caso.percentual));
      expect(await page.locator('[data-pencil-name="Valor Trial Progresso"]').innerText()).toBe(`${caso.percentual}%`);
      expect(await progresso.locator('[data-pencil-name="Preenchimento Trial"]').evaluate(el => el.style.width))
        .toBe(`${caso.percentual}%`);
      const screenshot = evidencePath(`rt-03-trial-${caso.total}-consumidos-${caso.consumidos}.png`);
      if (screenshot) {
        await progresso.scrollIntoViewIfNeeded();
        await page.screenshot({ path: screenshot });
      }
    }
  }, 60000);

  it('cliente abre o comprovante da reserva paga e aciona a impressão', async () => {
    const { provider, approve } = await enablePixGateway();
    const portal = sites.at(-1).origin;
    const id = await confirmAthletePix({
      provider, approve, tenantUrl: portal + '/api/public/tenant/arena-a',
      url: portal + '/arena/arena-a', beforeApproval: async () => {},
    });
    await page.getByRole('button', { name: `Comprovante #${id}`, exact: true }).click();
    await page.getByText('VALOR TOTAL:', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute('data-receipt-printed', 'true');
    });
    await page.getByRole('button', { name: 'Imprimir / PDF', exact: true }).click();
    expect(await page.locator('body').getAttribute('data-receipt-printed')).toBe('true');
  }, 90000);

  it('gestor edita, desativa, reativa e arquiva quadra com histórico', async () => {
    await openManagerScreen('Configurações');
    const name = 'Court A atualizada';
    const row = label => page.getByText(label, { exact: true }).locator('../..');
    await row('Court A').getByRole('button', { name: 'Editar', exact: true }).click();
    await page.getByPlaceholder('Ex: Quadra 1, areia...').fill(name);
    await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
    for (const [label, status] of [['Desativar', 'Inativa'], ['Ativar', 'Ativa']]) {
      const [changed] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/quadras/1/status') && res.request().method() === 'PATCH'),
        row(name).getByRole('button', { name: label, exact: true }).click(),
      ]);
      expect(changed.ok()).toBe(true);
      expect(await db.getAsync('SELECT status FROM Quadras WHERE id = 1')).toEqual({ status });
    }
    await row(name).getByRole('button', { name: 'Editar', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    const [deleted] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/quadras/1') && res.request().method() === 'DELETE'),
      page.getByRole('button', { name: 'Excluir', exact: true }).click(),
    ]);
    expect(deleted.ok()).toBe(true);
    expect(await deleted.json()).toMatchObject({ action: 'soft_deleted', reservas_preservadas: 2 });
    await row(name).waitFor({ state: 'hidden' });
  }, 60000);

  it('verifica se a oferta do plano Pro acompanha o catálogo e chega ao checkout', async () => {
    const origin = sites[0].origin;
    const pro = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome = 'Pro'");
    await db.runAsync('UPDATE PlanosSaaS SET valor_mensal = 12345 WHERE id = ?', [pro.id]);
    try {
      await page.goto(origin);
      const card = page.locator('.pricing-card').filter({ has: page.getByText('Pro', { exact: true }) });
      await page.getByRole('button', { name: 'Mensal', exact: true }).click();
      const pricing = await context.request.get(origin + '/api/auth/planos');
      expect((await pricing.json()).find(plan => plan.id === pro.id).valor_mensal).toBe(123.45);
      await card.getByText(/123,45/).waitFor();
      await card.getByRole('button', { name: 'Começar grátis', exact: true }).click();
      await page.waitForURL(url => url.pathname === '/cadastro');
      expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({ plano: String(pro.id), ciclo: 'mensal' });
      await page.getByText(/Pro mensal.*123,45/).waitFor();
    } finally {
      await db.runAsync('UPDATE PlanosSaaS SET valor_mensal = ? WHERE id = ?', [pro.valor_mensal, pro.id]);
    }
  }, 60000);

  it('cadastro genérico de cliente aceita conta nova e rejeita duplicidade', async () => {
    const origin = sites[0].origin;
    await page.goto(origin);
    const results = await page.evaluate(async ({ email, password }) => {
      const register = async () => fetch('/api/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Conta genérica de teste', email, senha: password, perfil: 'Cliente' }),
      });
      const first = await register();
      const repeated = await register();
      const login = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, senha: password }),
      });
      return { registration: first.status, duplicate: repeated.status, login: login.status, profile: (await login.json()).usuario?.perfil };
    }, { email: 'cadastro-generico@example.test', password: fixture.PASSWORD });
    expect(results).toEqual({ registration: 201, duplicate: 400, login: 200, profile: 'Cliente' });
  }, 60000);

  it('administrador abre o detalhe de auditoria e exporta registros da arena', async () => {
    const detail = 'Alteração de teste para auditoria';
    const afterUtcMidnight = 'Registro local de auditoria às 21h';
    const nextLocalDay = 'Registro da meia-noite local seguinte';
    const otherDetail = 'Registro exclusivo da outra arena';
    await db.runAsync(`INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, detalhes, criado_em) VALUES
      (1, 1, 'Status de Quadra', ?, '2025-12-16 23:59:59'),
      (1, 1, 'Pagamento Registrado', ?, '2025-12-17 00:00:00'),
      (1, 1, 'Status de Quadra', ?, '2025-12-17 03:00:00'),
      (2, 4, 'Status de Quadra', ?, '2025-12-17 00:15:00')`, [detail, afterUtcMidnight, nextLocalDay, otherDetail]);
    await page.clock.setFixedTime(new Date('2025-12-16T22:00:00-03:00'));
    await openManagerScreen('Auditoria');
    expect(await page.getByLabel('Data final', { exact: true }).inputValue()).toBe('2025-12-16');
    const day = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/auditoria' && url.searchParams.get('data_inicio') === '2025-12-16'
        && url.searchParams.get('data_fim') === '2025-12-16';
    });
    await page.getByLabel('Data inicial', { exact: true }).fill('2025-12-16');
    const response = await day;
    expect(response.ok()).toBe(true);
    expect(new URL(response.url()).searchParams.get('fuso_horario')).toBe('America/Sao_Paulo');
    const body = await response.json();
    expect(body.logs.map(log => log.detalhes)).toEqual(expect.arrayContaining([detail, afterUtcMidnight]));
    expect(body.logs.some(log => log.detalhes === nextLocalDay || log.detalhes === otherDetail)).toBe(false);
    expect(body.estatisticas.financeiro).toBe(1);
    await page.getByTitle('Clique para ver os detalhes').filter({ hasText: afterUtcMidnight }).click();
    await page.getByRole('heading', { name: 'Detalhes do Registro de Auditoria', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Fechar Detalhes', exact: true }).click();
    const capture = evidencePath('auditoria-dia-local.png');
    if (capture) await page.screenshot({ path: capture });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar CSV', exact: true }).click(),
    ]);
    const csv = await fs.readFile(await download.path(), 'utf8');
    expect(csv).toContain(detail);
    expect(csv).toContain(afterUtcMidnight);
    expect(csv).not.toContain(nextLocalDay);
    expect(csv).not.toContain(otherDetail);

    const nextRow = page.getByTitle('Clique para ver os detalhes').filter({ hasText: nextLocalDay });
    const previousRow = page.getByTitle('Clique para ver os detalhes').filter({ hasText: afterUtcMidnight });
    await page.getByLabel('Data final', { exact: true }).fill('2025-12-17');
    await nextRow.waitFor();
    await page.getByLabel('Data inicial', { exact: true }).fill('2025-12-17');
    await previousRow.waitFor({ state: 'hidden' });
    await nextRow.waitFor();
    const nextCapture = evidencePath('auditoria-dia-local-seguinte.png');
    if (nextCapture) await page.screenshot({ path: nextCapture });
  }, 60000);

  it('gestor adianta mensalidade e reutiliza a fatura pendente na segunda tentativa', async () => {
    await db.runAsync("UPDATE Arenas SET plano_id = 1, ciclo_cobranca = 'mensal' WHERE id = 1");
    await db.runAsync("UPDATE ConfiguracoesSaaS SET valor = '' WHERE chave = 'mp_master_access_token'");
    try {
      await openManagerScreen('Assinatura');
      const chargeButton = page.getByRole('button', { name: 'Pagar mensalidade', exact: true });
      const openPix = async () => {
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url().endsWith('/adiantar-fatura')),
          chargeButton.click(),
        ]);
        expect(response.ok()).toBe(true);
        await page.getByAltText('QR Code Pix').waitFor();
        return response.json();
      };
      const first = await openPix();
      await page.reload();
      const retry = await openPix();
      expect(retry.fatura_id).toBe(first.fatura_id);
      expect(await db.getAsync('SELECT COUNT(*) AS total FROM FaturasSaaS WHERE tenant_id = 1'))
        .toEqual({ total: 1 });
    } finally {
      await db.runAsync('DELETE FROM FaturasSaaS WHERE tenant_id = 1');
    }
  }, 60000);
});

describe('cenários de equipe e fronteiras', () => {
  it('Dashboard do gestor conta a reserva do dia da própria arena', async () => {
    const today = require('../src/utils/dateUtils').getTodayString();
    await db.runAsync('UPDATE Reservas SET data_reserva = ? WHERE id IN (1, 3)', [today]);
    const dashboard = page.waitForResponse(res => res.url().endsWith('/api/dashboard/resumo'));
    await loginStaff();
    const response = await dashboard;
    expect(response.ok()).toBe(true);
    expect((await response.json()).reservasDia).toBe(1);
    const card = page.getByText('RESERVAS DO DIA', { exact: true }).locator('..');
    await card.getByText('1', { exact: true }).waitFor();
  }, 60000);

  it('administrador transfere a gestão para o gerente e a sessão anterior termina', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Usuários', exact: true }).click();
    await page.getByRole('button', { name: 'Transferir administração', exact: true }).click();
    await page.getByLabel('Novo Administrador').selectOption(String(fixture.actors.manager));
    await page.getByLabel('Sua senha atual').fill(fixture.PASSWORD);
    const [transfer] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/usuarios/transferir-administracao')),
      page.getByRole('button', { name: 'Confirmar transferência', exact: true }).click(),
    ]);
    expect(transfer.ok()).toBe(true);
    await page.waitForURL('**/login');
    expect(await db.getAsync('SELECT perfil FROM Usuarios WHERE id = ?', [fixture.actors.manager]))
      .toEqual({ perfil: 'Administrador' });
    expect((await context.request.get(sites[0].origin + '/api/auth/me')).status()).toBe(401);
  }, 60000);

  it('relatórios mudam de aba pelo teclado e mantêm o foco na aba seguinte', async () => {
    await openManagerScreen('Relatórios');
    const first = page.getByRole('tab', { name: 'Faturamento', exact: true });
    await first.focus();
    await first.press('ArrowRight');
    const next = page.getByRole('tab', { name: 'Ocupação', exact: true });
    expect(await next.getAttribute('aria-selected')).toBe('true');
    expect(await next.evaluate(el => el === document.activeElement)).toBe(true);
  }, 60000);

  it('gestor desconecta a conta de gateway de teste com confirmação de senha', async () => {
    const testToken = require('../src/utils/security').encrypt('PIX_ARTEFATO_TESTE');
    await db.runAsync('UPDATE Arenas SET gateway_access_token = ?, gateway_user_id = ? WHERE id = 1', [testToken, '123']);
    await openManagerScreen('Configurações');
    await page.locator('[data-pencil-name="Aba Configurações Pagamentos"]').click();
    await page.getByText('Mercado Pago conectado', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Desconectar', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Desconectar Mercado Pago' });
    await dialog.getByPlaceholder('Senha atual').fill(fixture.PASSWORD);
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/oauth/desconectar')),
      dialog.getByRole('button', { name: 'Desconectar', exact: true }).click(),
    ]);
    expect(response.ok()).toBe(true);
    await page.getByText('Pendente · Não conectado', { exact: true }).waitFor();
    expect(await db.getAsync('SELECT gateway_access_token, gateway_user_id FROM Arenas WHERE id = 1'))
      .toEqual({ gateway_access_token: null, gateway_user_id: null });
  }, 60000);

  it('a primeira mensalidade nasce no fim do trial e a arena inadimplente vai para Assinatura', async () => {
    const dates = require('../src/utils/dateUtils');
    const calendar = require('../src/services/saasCalendarService');
    const today = dates.getTodayString();
    const expires = calendar.adicionarDias(today, -10);
    await db.runAsync("UPDATE Arenas SET plano_id = 1, trial_expira_em = ?, ciclo_cobranca = 'mensal' WHERE id = 1", [expires]);
    try {
      const { gerarFaturasVencidas } = require('../src/jobs/cronSaaS');
      expect((await gerarFaturasVencidas(calendar.adicionarDias(expires, -1))).geradas).toBe(0);
      expect((await gerarFaturasVencidas(expires)).geradas).toBe(1);
      expect(await db.getAsync('SELECT data_vencimento FROM FaturasSaaS WHERE tenant_id = 1')).toEqual({ data_vencimento: expires });
      const { executarBloqueioInadimplencia } = require('../src/jobs/bloqueioInadimplencia');
      expect((await executarBloqueioInadimplencia()).bloqueadas).toBe(1);
      const origin = sites[0].origin;
      await page.goto(origin + '/login');
      await page.getByLabel('E-mail', { exact: true }).fill('u1@example.test');
      await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await page.waitForURL('**/admin/assinatura');
      const portal = sites.at(-1).origin;
      const publicArena = await context.request.get(portal + '/api/public/tenant/arena-a');
      expect(publicArena.status()).toBe(403);
      expect(await publicArena.json()).toMatchObject({ blocked: true });
    } finally {
      await db.runAsync('DELETE FROM FaturasSaaS WHERE tenant_id = 1');
    }
  }, 60000);
});

describe('cancelamento e desconto pelo gestor', () => {
  async function prepareBooking() {
    const today = require('../src/utils/dateUtils').getTodayString();
    const date = require('../src/services/saasCalendarService').adicionarDias(today, 1);
    const session = await fixture.login(app);
    const booking = await fixture.auth(request(app).post('/api/reservas'), session)
      .send({ cliente_id: 1, quadra_id: 1, data_reserva: date, hora_inicio: '10:00', hora_fim: '11:00' })
      .expect(201);
    await openManagerScreen('Reservas');
    await page.getByTitle('Próximo dia').click();
    return { id: booking.body.reserva_id, date };
  }

  it('gestor cancela uma reserva com motivo e devolve o horário ao portal', async () => {
    const { id, date } = await prepareBooking();
    const next = page.getByRole('region', { name: 'Próxima reserva' });
    await next.getByRole('button', { name: 'Detalhes', exact: true }).click();
    await page.locator('.modal-overlay.open').getByRole('button', { name: 'Cancelar', exact: true }).click();
    const form = page.locator('.modal-overlay.open');
    await form.getByLabel('Motivo do cancelamento *').selectOption({ index: 1 });
    await form.getByLabel('Observações').fill('Cancelamento de teste no painel');
    const [cancelled] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith(`/api/reservas/${id}/cancelar`)),
      form.getByRole('button', { name: 'Confirmar Cancelamento', exact: true }).click(),
    ]);
    expect(cancelled.ok()).toBe(true);
    expect(await db.getAsync('SELECT status FROM Reservas WHERE id = ?', [id])).toEqual({ status: 'Cancelada' });
    const portal = sites.at(-1).origin;
    const availability = await context.request.get(`${portal}/api/public/tenant/arena-a/disponibilidade?data=${date}&quadra_id=1`);
    const { quadras } = await availability.json();
    expect(quadras[0].slots).toContainEqual(expect.objectContaining({ hora_inicio: '10:00', status: 'disponivel' }));
  }, 60000);

  it('verifica se o desconto digitado na Agenda abate o saldo da reserva', async () => {
    const { id, date } = await prepareBooking();
    const next = page.getByRole('region', { name: 'Próxima reserva' });
    await next.getByRole('button', { name: 'Registrar pagamento', exact: true }).click();
    const form = page.locator('.modal-overlay.open');
    await form.getByLabel('Valor a pagar *').fill('90,00');
    await form.getByLabel('Desconto (R$)').fill('10,00');
    await form.getByLabel('Método de pagamento *').selectOption('Dinheiro');
    const [payment] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/pagamentos') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Confirmar Pagamento', exact: true }).click(),
    ]);
    expect(payment.status()).toBe(201);
    expect(payment.request().postDataJSON()).toMatchObject({ reserva_id: id, valor: 90, desconto: 10 });
    expect(await payment.json()).toMatchObject({ saldo_devedor: 0, status_pagamento: 'Pago', desconto_centavos: 1000 });
    await form.waitFor({ state: 'hidden' });
    await next.getByText(/· pago$/i).waitFor();
    await next.getByRole('button', { name: 'Detalhes', exact: true }).click();
    const details = page.locator('.modal-overlay.open');
    await details.getByText('Desconto aplicado', { exact: true }).waitFor();
    await details.getByText(/R\$\s*10,00/).waitFor();
    await details.getByText(/R\$\s*0,00/).waitFor();
    const agendaCapture = evidencePath('rt05-agenda.png');
    if (agendaCapture) await page.screenshot({ path: agendaCapture });
    expect(await db.getAsync('SELECT valor_total, status_pagamento FROM Reservas WHERE id = ?', [id]))
      .toEqual({ valor_total: 9000, status_pagamento: 'Pago' });
    const origin = sites[0].origin;
    const cash = await context.request.get(`${origin}/api/pagamentos/reservas?status=Pago&data=${date}`);
    expect(cash.ok()).toBe(true);
    expect((await cash.json()).find(row => row.id === id)).toMatchObject({ total_pago: 9000, desconto_centavos: 1000, saldo_devedor: 0 });
    const report = await context.request.get(`${origin}/api/relatorios/faturamento?data_inicio=${date}&data_fim=${date}`);
    expect(report.ok()).toBe(true);
    expect((await report.json()).reservas.find(row => row.id === id)).toMatchObject({ valor_total: 90, total_pago: 90, desconto: 10, status_pagamento: 'Pago' });
    await details.locator('.modal-close').click();
    await details.waitFor({ state: 'hidden' });
    await page.getByRole('link', { name: 'Pagamentos', exact: true }).click();
    await page.getByRole('button', { name: /^Pagos \(/ }).click();
    await page.getByText(/Desconto R\$\s*10,00/).waitFor();
    const cashCapture = evidencePath('rt05-caixa.png');
    if (cashCapture) await page.screenshot({ path: cashCapture });

    await page.getByRole('link', { name: 'Relatórios', exact: true }).click();
    await page.locator('#rel-fim').fill(date);
    await page.getByRole('button', { name: 'Gerar Relatório' }).click();
    const reportRow = page.getByRole('row').filter({ has: page.getByText(`#${id}`, { exact: true }) });
    await reportRow.getByText(/R\$\s*10,00/).waitFor();
    await reportRow.getByText('Pago', { exact: true }).waitFor();
    const reportCapture = evidencePath('rt05-relatorio.png');
    if (reportCapture) await page.screenshot({ path: reportCapture });
  }, 60000);

  it.each([
    { caso: 'quitação exata', valor: '89,99', desconto: '10,01', saldo: 0, status: 'Pago' },
    { caso: 'pagamento parcial', valor: '35,40', desconto: '12,35', saldo: 5225, status: 'Parcial' },
  ])('RT-05 Agenda calcula centavos corretamente na $caso', async ({ valor, desconto, saldo, status }) => {
    const { id } = await prepareBooking();
    const next = page.getByRole('region', { name: 'Próxima reserva' });
    await next.getByRole('button', { name: 'Registrar pagamento', exact: true }).click();
    const form = page.locator('.modal-overlay.open');
    await form.getByLabel('Valor a pagar *').fill(valor);
    await form.getByLabel('Desconto (R$)').fill(desconto);
    await form.getByLabel('Método de pagamento *').selectOption('Dinheiro');
    const [payment] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/pagamentos') && response.request().method() === 'POST'),
      form.getByRole('button', { name: 'Confirmar Pagamento', exact: true }).click(),
    ]);
    expect(payment.status()).toBe(201);
    expect(payment.request().postDataJSON()).toMatchObject({
      reserva_id: id, valor: Number(valor.replace(',', '.')), desconto: Number(desconto.replace(',', '.')),
    });
    expect(await payment.json()).toMatchObject({ saldo_devedor: saldo, status_pagamento: status });
    await form.waitFor({ state: 'hidden' });
    await next.getByRole('button', { name: 'Detalhes', exact: true }).click();
    const shownBalance = saldo === 0 ? '0,00' : '52,25';
    await page.locator('.modal-overlay.open').getByText(new RegExp(`^R\\$\\s*${shownBalance}$`)).waitFor();
  }, 60000);
});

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

it('AUT-01 mostra no portal o limite de emissão do código de recuperação', async () => {
  const origin = sites.at(-1).origin;
  const endpoint = origin + '/api/public/tenant/arena-a/esqueci-senha';
  const email = 'u3@example.test';
  const originalEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  sendEmail.mockClear();
  try {
    for (let index = 0; index < 3; index++) {
      expect((await context.request.post(endpoint, { data: { email } })).status()).toBe(200);
    }
    await page.goto(origin + '/arena/arena-a');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByRole('button', { name: 'Esqueceu a senha?' }).click();
    await page.getByPlaceholder('seu@email.com').fill(email);
    const response = page.waitForResponse(result => result.url() === endpoint && result.request().method() === 'POST');
    await page.getByRole('button', { name: 'Enviar Código de Recuperação' }).click();
    expect((await response).status()).toBe(429);
    await page.getByText('Muitas solicitações de recuperação. Aguarde antes de tentar novamente.', { exact: true }).waitFor();
    expect(sendEmail).toHaveBeenCalledTimes(3);
    const code = sendEmail.mock.lastCall[2].match(/\b\d{6}\b/)[0];
    await page.getByRole('button', { name: 'Já tenho um código' }).click();
    await page.getByPlaceholder('Código de 6 dígitos').fill(code);
    await page.getByPlaceholder('Nova Senha (mín. 8 caracteres)').fill('NovaSenhaAtleta#2026');
    await page.getByRole('button', { name: 'Redefinir Senha e Entrar' }).click();
    await page.getByText(/Senha redefinida com sucesso/).waitFor();
    expect(sendEmail).toHaveBeenCalledTimes(3);
  } finally {
    process.env.NODE_ENV = originalEnvironment;
  }
}, 60000);

it('AUT-03 permite login de outro gestor no mesmo IP quando a primeira conta está limitada', async () => {
  const origin = sites[0].origin;
  const endpoint = origin + '/api/auth/login';
  const originalEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    for (let index = 0; index < 10; index++) {
      const rejected = await context.request.post(endpoint, { data: { email: 'u1@example.test', senha: 'SenhaIncorreta#1' } });
      expect(rejected.status()).toBe(401);
    }
    await page.goto(origin + '/login');
    await page.getByLabel('E-mail', { exact: true }).fill('u1@example.test');
    await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
    const rejectedLogin = page.waitForResponse(result => result.url() === endpoint && result.request().method() === 'POST');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    expect((await rejectedLogin).status()).toBe(429);
    await page.getByRole('alert').getByText('Muitas tentativas de login. Aguarde antes de tentar novamente.', { exact: true }).waitFor();
    await page.getByLabel('E-mail', { exact: true }).fill('u6@example.test');
    await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/admin/dashboard');
  } finally {
    process.env.NODE_ENV = originalEnvironment;
  }
}, 60000);

async function openAthleteCheckout(url, tab = page, actor = fixture.actors.owner, horariosAdicionais = []) {
  await athleteLogin(url, tab, actor);
  const dates = tab.locator('section').filter({ has: tab.getByRole('heading', { name: 'Escolha a data' }) });
  await dates.getByRole('button').nth(1).click();
  await tab.getByRole('button', { name: /^08:00/ }).click();
  const sport = tab.getByRole('dialog').getByRole('button', { name: /Beach Tennis/ });
  const advance = tab.getByRole('button', { name: 'Avançar', exact: true });
  await Promise.race([
    sport.waitFor({ state: 'visible' }),
    advance.waitFor({ state: 'visible' })
  ]);
  if (await sport.isVisible()) await sport.click();
  for (const horario of horariosAdicionais) {
    await tab.getByRole('button', { name: new RegExp('^' + horario) }).click();
  }
  try {
    await advance.click();
  } catch (error) {
    throw new Error(error.message + '; body: ' + await tab.locator('body').innerText());
  }
  await tab.locator('input[type="tel"]').fill('11900000001');
}

async function athleteCheckout(url) {
  await openAthleteCheckout(url);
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

describe.runIf(runExpandedMatrix)('matriz ampliada de reservas e pagamentos', () => {
  const today = () => require('../src/utils/dateUtils').getTodayString();
  const shift = (date, days) => require('../src/services/saasCalendarService').adicionarDias(date, days);

  it('QA-01 dois clientes disputam o mesmo horário sem duplicar reserva ou Pix', async () => {
    const { provider } = await enablePixGateway();
    const other = await browser.newContext({ timezoneId: 'America/Sao_Paulo' });
    try {
      await other.route('**/*', route => sites.some(site => new URL(route.request().url()).origin === site.origin)
        ? route.continue() : route.abort());
      const second = await other.newPage();
      await openAthleteCheckout();
      await openAthleteCheckout(undefined, second, fixture.actors.third);
      const submit = async tab => {
        const [response] = await Promise.all([
          tab.waitForResponse(res => res.url().endsWith('/agendar') && res.request().method() === 'POST'),
          tab.getByRole('button', { name: /^Pagar Pix/ }).click(),
        ]);
        return response;
      };
      const responses = await Promise.all([submit(page), submit(second)]);
      expect(responses.map(res => res.status()).filter(status => status === 201)).toHaveLength(1);
      expect(responses.some(res => [400, 409].includes(res.status()))).toBe(true);
      const winner = await responses.find(res => res.status() === 201).json();
      const slot = await db.getAsync('SELECT data_reserva,hora_inicio FROM Reservas WHERE id=?', [winner.reserva_id]);
      expect(await db.getAsync('SELECT COUNT(*) AS total FROM Reservas WHERE quadra_id=1 AND data_reserva=? AND hora_inicio=?',
        [slot.data_reserva, slot.hora_inicio])).toEqual({ total: 1 });
      expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
    } finally {
      await other.close();
    }
  }, 90000);

  it('QA-02 gestor cadastra novo atleta na reserva e encontra o agendamento na semana', async () => {
    await openManagerScreen('Reservas');
    await page.getByTitle('Próximo dia').click();
    await page.getByRole('button', { name: 'Nova reserva', exact: true }).click();
    const form = page.locator('[data-pencil-name="Modal Nova Reserva"]');
    await form.getByRole('button', { name: /Cadastrar Novo Atleta/ }).click();
    const name = 'Atleta da Agenda Semanal';
    await form.getByPlaceholder('Nome completo *').fill(name);
    await form.getByPlaceholder('WhatsApp *').fill('11987654412');
    await form.getByPlaceholder('E-mail opcional').fill('agenda-qa@example.test');
    const [client] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/clientes') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Salvar e Selecionar', exact: true }).click(),
    ]);
    expect(client.status()).toBe(201);
    await form.locator('[data-pencil-name="Select Quadra"] select').selectOption('1');
    await form.locator('[data-pencil-name="Select Modalidade"] select').selectOption({ index: 1 });
    await form.locator('[data-pencil-name="Select Inicio"] select').selectOption('10:00');
    await form.locator('[data-pencil-name="Select Fim"] select').selectOption('11:00');
    const [booked] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/reservas') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Confirmar Reserva', exact: true }).click(),
    ]);
    expect(booked.status()).toBe(201);
    const { reserva_id } = await booked.json();
    const [week] = await Promise.all([
      page.waitForResponse(res => {
        const url = new URL(res.url());
        return url.pathname === '/api/reservas/grade' && url.searchParams.get('data_inicio') !== url.searchParams.get('data_fim');
      }),
      page.getByRole('button', { name: 'Semanal', exact: true }).click(),
    ]);
    const payload = await week.json();
    expect(payload.reservas).toEqual(expect.arrayContaining([expect.objectContaining({ id: reserva_id, cliente_nome: name })]));
    await page.getByTitle(new RegExp(name)).first().waitFor();
  }, 60000);

  it('QA-03 cliente retoma o mesmo Pix após recarregar e o QR vencido deixa de aparecer', async () => {
    const { provider } = await enablePixGateway();
    const booking = await athleteCheckout();
    await page.reload();
    await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
    const pay = page.getByRole('button', { name: 'Pagar Pix Agora', exact: true }).first();
    const recoverPix = () => page.waitForResponse(res => res.url().endsWith('/reserva-pix/' + booking.reserva_id));
    const [initial] = await Promise.all([recoverPix(), pay.click()]);
    const active = await initial.json();
    await page.getByAltText('QR Code Pix').waitFor();
    expect(active).toMatchObject({ reserva_id: booking.reserva_id, qr_code: expect.any(String), copia_cola: expect.any(String) });
    const past = '2000-01-01T00:00:00.000Z';
    await db.runAsync('UPDATE PaymentIntents SET expires_at=? WHERE reserva_id=?', [past, booking.reserva_id]);
    await page.reload();
    await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
    const [recovered] = await Promise.all([
      recoverPix(),
      pay.click(),
    ]);
    const data = await recovered.json();
    expect(data.qr_code).toBeFalsy();
    expect(data.copia_cola).toBeFalsy();
    expect(await page.getByAltText('QR Code Pix').count()).toBe(0);
    expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
  }, 60000);

  it('QA-04 Caixa copia o link da arena e fecha o menu pelo teclado', async () => {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async value => { window.__copiedArenaLink = value; } },
      });
    });
    await openManagerScreen('Pagamentos');
    await page.getByRole('button', { name: 'Portal do Cliente', exact: true }).press('Enter');
    const link = page.locator('input[readonly][value*="/arena/arena-a"]');
    await link.waitFor();
    const expected = await link.inputValue();
    await page.getByRole('button', { name: 'Copiar link', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Link copiado', exact: true }).waitFor();
    expect(await page.evaluate(() => window.__copiedArenaLink)).toBe(expected);
    await page.getByRole('button', { name: 'Fechar menu do Portal do Cliente', exact: true }).press('Enter');
    await link.waitFor({ state: 'hidden' });
  }, 60000);

  it('QA-04 Caixa recusa pagamento acima do saldo e registra estorno manual', async () => {
    await openManagerScreen('Pagamentos');
    const register = page.locator('[data-pencil-name="Registrar Melhorado #1"]');
    await register.click();
    const [oversized] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/pagamentos') && res.request().method() === 'POST'),
      (async () => {
        await page.getByLabel('Valor a pagar *').fill('101,00');
        await page.getByLabel('Método *').selectOption('Dinheiro');
        await page.getByRole('button', { name: 'Salvar Pagamento', exact: true }).click();
      })(),
    ]);
    expect(oversized.status()).toBe(400);
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM Pagamentos')).toEqual({ total: 0 });
    await page.getByLabel('Valor a pagar *').fill('100,00');
    const [paid] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/pagamentos') && res.request().method() === 'POST'),
      page.getByRole('button', { name: 'Salvar Pagamento', exact: true }).click(),
    ]);
    expect(paid.status()).toBe(201);
    await page.getByRole('button', { name: /^Pagos \(/ }).click();
    await page.locator('[data-pencil-name="Estornar Melhorado #1"]').click();
    await page.getByLabel('Valor a estornar *').fill('40,00');
    await page.getByLabel('Justificativa do Estorno *').fill('Devolução parcial de teste');
    const [refund] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/pagamentos/estorno')),
      page.getByRole('button', { name: 'Confirmar Estorno', exact: true }).click(),
    ]);
    expect(refund.ok()).toBe(true);
    expect(await db.getAsync('SELECT SUM(valor) AS total FROM Pagamentos WHERE reserva_id=1')).toEqual({ total: 6000 });
    expect(await db.getAsync('SELECT status_pagamento FROM Reservas WHERE id=1')).toEqual({ status_pagamento: 'Parcial' });
  }, 60000);

  it('QA-05 Assinatura bloqueia downgrade excedente e permite continuar após desativar quadra', async () => {
    const pro = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome='Pro'");
    const basic = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Basic'");
    const renovacao = shift(today(), 15);
    await db.runAsync("UPDATE Arenas SET plano_id=?, ciclo_cobranca='mensal', dia_vencimento=? WHERE id=1", [pro.id, Number(renovacao.slice(8))]);
    await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id,plano_id,valor,ciclo,status,data_vencimento,periodo_fim)
      VALUES (1,?,?,'mensal','Paga',?,?)`, [pro.id, pro.valor_mensal, shift(today(), -15), renovacao]);
    await db.runAsync("UPDATE ConfiguracoesSaaS SET valor='' WHERE chave='mp_master_access_token'");
    await db.runAsync("INSERT INTO Quadras(tenant_id,nome,preco_base,status) VALUES(1,'Quadra adicional A',10000,'Ativa'),(1,'Quadra adicional B',10000,'Ativa')");
    const court = await db.getAsync("SELECT id FROM Quadras WHERE tenant_id=1 AND nome='Quadra adicional A'");
    const basicButton = page.locator('[data-pencil-name="Botão Refinado Basic"]');
    const requestUpgrade = () => page.waitForResponse(res => res.url().endsWith('/solicitar-upgrade'));
    const selectPlan = () => page.getByRole('button', { name: /Trocar plano/ }).click();
    const confirmButton = page.getByRole('button', { name: 'Agendar troca', exact: true });
    try {
      await openManagerScreen('Assinatura');
      await selectPlan();
      await page.getByText('Sua arena tem 3 quadras ativas. O plano Basic permite até 2. Desative ou arquive pelo menos 1 quadra para continuar.', { exact: true }).waitFor();
      expect(await basicButton.isDisabled()).toBe(true);
      expect(await confirmButton.count()).toBe(0);
      await page.getByRole('link', { name: 'Gerenciar quadras', exact: true }).click();
      await page.waitForURL('**/admin/configuracoes?aba=quadras');
      const row = page.getByText('Quadra adicional A', { exact: true }).locator('xpath=../..');
      const toggle = async () => {
        const [changed] = await Promise.all([
          page.waitForResponse(res => res.url().endsWith(`/api/quadras/${court.id}/status`) && res.request().method() === 'PATCH'),
          row.getByRole('button', { name: 'Desativar', exact: true }).click(),
        ]);
        expect(changed.ok()).toBe(true);
      };
      await toggle();
      await page.getByRole('link', { name: 'Assinatura', exact: true }).click();
      await selectPlan();
      await basicButton.click();
      await confirmButton.waitFor();
      const csrf = (await context.cookies()).find(cookie => cookie.name === 'cm_csrf');
      const otherSession = await context.request.patch(`${sites[0].origin}/api/quadras/${court.id}/status`, {
        data: { status: 'Ativa' }, headers: { 'x-csrf-token': csrf.value },
      });
      expect(otherSession.ok()).toBe(true);
      const [rejected] = await Promise.all([requestUpgrade(), confirmButton.click()]);
      expect(rejected.status()).toBe(400);
      expect((await rejected.json()).error).toContain('Sua arena tem 3 quadras ativas. O plano Basic permite até 2.');
      expect(await db.getAsync('SELECT plano_id FROM Arenas WHERE id=1')).toEqual({ plano_id: pro.id });
      expect(await db.getAsync("SELECT COUNT(*) AS total FROM FaturasSaaS WHERE tenant_id=1 AND status!='Paga'")).toEqual({ total: 0 });
      expect(await db.getAsync('SELECT COUNT(*) AS total FROM SaasPixAttempts WHERE tenant_id=1')).toEqual({ total: 0 });
      await page.getByRole('link', { name: 'Gerenciar quadras', exact: true }).click();
      await toggle();
      await page.getByRole('link', { name: 'Assinatura', exact: true }).click();
      await selectPlan();
      await basicButton.click();
      const [accepted] = await Promise.all([requestUpgrade(), confirmButton.click()]);
      expect(accepted.ok()).toBe(true);
      expect(await accepted.json()).toMatchObject({ tipo: 'agendada', inicio: renovacao });
      await page.getByText(/Plano Basic agendado para/).waitFor();
      expect(await page.getByAltText('QR Code Pix').count()).toBe(0);
      expect(await db.getAsync("SELECT COUNT(*) AS total FROM FaturasSaaS WHERE tenant_id=1 AND status!='Paga'")).toEqual({ total: 0 });
      expect(await db.getAsync('SELECT plano_id FROM Arenas WHERE id=1')).toEqual({ plano_id: pro.id });
      await require('../src/jobs/cronSaaS').gerarFaturasVencidas(renovacao);
      await page.reload();
      await page.getByText('Plano Basic', { exact: true }).waitFor();
      expect(await db.getAsync("SELECT plano_id, status, data_vencimento FROM FaturasSaaS WHERE tenant_id=1 AND status='Pendente'"))
        .toEqual({ plano_id: basic.id, status: 'Pendente', data_vencimento: renovacao });
    } finally {
      await db.runAsync(`UPDATE Arenas SET fatura_plano_pendente_id=NULL,
        ${require('../src/services/saasPlanChangeService').limparAgendamento} WHERE id=1`);
      await db.runAsync('DELETE FROM FaturasSaaS WHERE tenant_id=1');
    }
  }, 60000);

  it('QA-06 paga a primeira fatura em modo de teste e recupera acesso à Agenda', async () => {
    const basic = await db.getAsync("SELECT id,valor_mensal FROM PlanosSaaS WHERE nome='Basic'");
    await db.runAsync("UPDATE Arenas SET status=0,motivo_bloqueio='cadastro',plano_id=? WHERE id=1", [basic.id]);
    await db.runAsync("UPDATE ConfiguracoesSaaS SET valor='' WHERE chave='mp_master_access_token'");
    const invoice = await db.runAsync(
      "INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,data_vencimento,ciclo,periodo_fim,status) VALUES(1,?,?,?,'mensal',?,'Pendente')",
      [basic.id, basic.valor_mensal, today(), shift(today(), 30)],
    );
    try {
      const origin = sites[0].origin;
      await page.goto(origin + '/login');
      await page.getByLabel('E-mail', { exact: true }).fill('u1@example.test');
      await page.getByLabel('Senha', { exact: true }).fill(fixture.PASSWORD);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await page.waitForURL('**/admin/assinatura');
      await page.getByRole('button', { name: 'Pagar Fatura com Pix', exact: true }).click();
      await page.getByAltText('QR Code Pix').waitFor();
      const csrf = (await context.cookies()).find(cookie => cookie.name === 'cm_csrf');
      const settled = await context.request.post(`${origin}/api/tenant/assinatura/faturas/${invoice.lastID}/simular-pagamento`, {
        headers: { 'x-csrf-token': csrf.value },
      });
      expect(settled.ok()).toBe(true);
      await page.getByText('Pagamento Confirmado!', { exact: true }).waitFor();
      await page.goto(origin + '/admin/reservas');
      await page.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
      expect(await db.getAsync('SELECT status,motivo_bloqueio FROM Arenas WHERE id=1')).toEqual({ status: 1, motivo_bloqueio: null });
    } finally {
      await db.runAsync('DELETE FROM FaturasSaaS WHERE id=?', [invoice.lastID]);
    }
  }, 60000);

  it('QA-07 comprovante de reserva gera um PDF com apenas o recibo', async () => {
    const { provider, approve } = await enablePixGateway();
    const portal = sites.at(-1).origin;
    let canceladaId;
    const id = await confirmAthletePix({
      provider, approve, tenantUrl: portal + '/api/public/tenant/arena-a',
      url: portal + '/arena/arena-a',
      beforeApproval: async reservaId => {
        const cancelada = await db.runAsync(`INSERT INTO Reservas
          (tenant_id,cliente_id,quadra_id,data_reserva,hora_inicio,hora_fim,valor_total,status,status_pagamento)
          SELECT tenant_id,cliente_id,quadra_id,data_reserva,'06:00','07:00',valor_total,'Cancelada','Pago'
          FROM Reservas WHERE id=?`, [reservaId]);
        canceladaId = cancelada.lastID;
      },
    });
    const abrirComprovante = id => page.getByRole('button', { name: `Comprovante #${id}`, exact: true });
    const recibo = page.getByRole('dialog', { name: 'Recibo de Agendamento' });
    const imprimir = recibo.getByRole('button', { name: 'Imprimir / PDF' });
    await abrirComprovante(id).click();
    await recibo.getByText('Pago & Confirmado', { exact: false }).waitFor();
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute('data-qa-print', 'acionado');
    });
    await imprimir.click();
    expect(await page.locator('body').getAttribute('data-qa-print')).toBe('acionado');
    try {
      await page.emulateMedia({ media: 'print' });
      for (const dado of ['Arena A', 'Court A', '08:00 às 09:00', 'R$ 100,00', `#${id}`]) {
        expect(await recibo.getByText(dado, { exact: true }).isVisible()).toBe(true);
      }
      expect(await page.getByRole('button', { name: 'Meu Perfil', exact: true }).isVisible()).toBe(false);
      expect(await abrirComprovante(1).isVisible()).toBe(false);
      expect(await imprimir.isVisible()).toBe(false);
      expect(await recibo.getByRole('button', { name: /Compartilhar Recibo/ }).isVisible()).toBe(false);
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: evidencePath('qa-07-comprovante-reserva.pdf') });
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    } finally {
      await page.emulateMedia({ media: 'screen' });
    }
    await imprimir.waitFor();
    await recibo.getByRole('button', { name: 'Fechar', exact: true }).click();
    await recibo.waitFor({ state: 'hidden' });
    await abrirComprovante(id).waitFor();

    await abrirComprovante(1).click();
    await recibo.getByText('Pendente', { exact: false }).first().waitFor();
    expect(await recibo.getByText('Pago & Confirmado', { exact: false }).isVisible()).toBe(false);
    await recibo.getByRole('button', { name: 'Fechar', exact: true }).click();
    await abrirComprovante(canceladaId).click();
    await recibo.getByText('Cancelada', { exact: true }).waitFor();
    expect(await recibo.getByText('Pago & Confirmado', { exact: false }).isVisible()).toBe(false);
    await recibo.getByRole('button', { name: 'Fechar', exact: true }).click();
    await abrirComprovante(id).waitFor();
  }, 90000);

  it('QA-08 checkout cabe em tela móvel e mantém ações principais visíveis', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAthleteCheckout();
    const pay = page.getByRole('button', { name: /^Pagar Pix/ });
    await pay.waitFor();
    await expect.poll(async () => {
      const position = await pay.boundingBox();
      return position !== null && position.y + position.height <= 844;
    }).toBe(true);
    const box = await pay.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await pay.focus();
    expect(await pay.evaluate(el => el === document.activeElement)).toBe(true);
  }, 60000);

  it('QA-09 recupera o mesmo Pix depois que a conexão volta', async () => {
    const { provider } = await enablePixGateway();
    const booking = await athleteCheckout();
    await page.reload();
    await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
    const pay = page.getByRole('button', { name: 'Pagar Pix Agora', exact: true }).first();
    const matchesBooking = request => request.url().endsWith('/reserva-pix/' + booking.reserva_id);
    await context.setOffline(true);
    try {
      await Promise.all([page.waitForEvent('requestfailed', { predicate: matchesBooking }), pay.click()]);
      expect(await page.getByAltText('QR Code Pix').count()).toBe(0);
    } finally {
      await context.setOffline(false);
    }
    await page.reload();
    await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
    const [resumed] = await Promise.all([
      page.waitForResponse(response => matchesBooking(response.request())),
      pay.click(),
    ]);
    expect(await resumed.json()).toMatchObject({ reserva_id: booking.reserva_id, gateway_ref: '991' });
    await page.getByAltText('QR Code Pix').waitFor();
    expect(provider.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
  }, 60000);

  it('convite de colaborador recusado mantém a conta na lista e orienta recuperação', async () => {
    await db.runAsync("UPDATE Arenas SET plano_id=(SELECT id FROM PlanosSaaS WHERE nome='Pro') WHERE id=1");
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Usuários', exact: true }).click();
    await page.locator('[data-pencil-name="Novo Usuário"]').click();
    const form = page.locator('[data-pencil-name="Modal Novo Usuário"]');
    const email = 'equipe-smtp-recusado@example.test';
    await form.locator('input[type=text]').fill('Equipe SMTP Recusado');
    await form.locator('input[type=email]').fill(email);
    await form.locator('select').selectOption('Recepcionista');
    sendEmail.mockResolvedValueOnce(false);
    const [created] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/usuarios') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Criar usuário', exact: true }).click(),
    ]);
    expect(created.status()).toBe(201);
    expect(await created.json()).toMatchObject({ email_enviado: false, convite_status: 'falhou' });
    await page.getByText(/Usuário criado, mas o convite não foi enviado.*Esqueci minha senha/).waitFor();
    await page.getByText(email, { exact: true }).waitFor();
    expect(await page.getByText('Usuário criado e convite enviado!', { exact: true }).count()).toBe(0);
    expect(await db.getAsync('SELECT tenant_id, activation_pending FROM Usuarios WHERE email=?', [email]))
      .toEqual({ tenant_id: 1, activation_pending: 1 });
  }, 60000);

  it('QA-10 gestor cria, edita e remove um colaborador na configuração', async () => {
    await db.runAsync("UPDATE Arenas SET plano_id=(SELECT id FROM PlanosSaaS WHERE nome='Pro') WHERE id=1");
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Usuários', exact: true }).click();
    await page.locator('[data-pencil-name="Novo Usuário"]').click();
    const email = 'equipe-qa@example.test';
    const form = page.locator('[data-pencil-name="Modal Novo Usuário"]');
    await form.locator('input[type=text]').fill('Equipe QA');
    await form.locator('input[type=email]').fill(email);
    await form.locator('select').selectOption('Gerente');
    sendEmail.mockClear();
    const [created] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/usuarios') && res.request().method() === 'POST'),
      form.getByRole('button', { name: 'Criar usuário', exact: true }).click(),
    ]);
    expect(created.ok()).toBe(true);
    expect(await created.json()).toMatchObject({ email_enviado: true, convite_status: 'aceito' });
    await page.getByText('Usuário criado. O serviço de e-mail aceitou o convite de ativação para envio.', { exact: true }).waitFor();
    expect(sendEmail.mock.lastCall?.[0]).toBe(email);
    const { id } = await db.getAsync('SELECT id FROM Usuarios WHERE email=? AND tenant_id=1', [email]);
    const row = page.locator('[data-pencil-name="Usuário Equipe QA"]');
    const waitForWrite = method => page.waitForResponse(res => res.url().endsWith('/api/usuarios/' + id) && res.request().method() === method);
    await row.getByRole('button', { name: 'Editar', exact: true }).click();
    await form.locator('select').selectOption('Recepcionista');
    const [updated] = await Promise.all([
      waitForWrite('PUT'), form.getByRole('button', { name: 'Salvar alterações', exact: true }).click(),
    ]);
    expect(updated.ok()).toBe(true);
    await row.getByText('Recepcionista', { exact: true }).waitFor();
    await row.getByRole('button', { name: 'Editar', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    const [removed] = await Promise.all([
      waitForWrite('DELETE'), form.getByRole('button', { name: 'Remover acesso', exact: true }).click(),
    ]);
    expect(removed.ok()).toBe(true);
    await row.waitFor({ state: 'hidden' });
    expect(await db.getAsync('SELECT id,tenant_id,ativo FROM Usuarios WHERE id=?', [id])).toEqual({ id,tenant_id:null,ativo:1 });
  }, 60000);

  it('QA-11 assinatura paga gera um PDF com apenas o recibo', async () => {
    const basic = await db.getAsync("SELECT id,valor_mensal FROM PlanosSaaS WHERE nome='Basic'");
    const inicio = today();
    const fim = shift(inicio, 30);
    await db.runAsync('UPDATE Arenas SET plano_id=? WHERE id=1', [basic.id]);
    const invoice = await db.runAsync(
      "INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,data_vencimento,data_pagamento,ciclo,periodo_fim,status,metodo_pagamento) VALUES(1,?,?,?,?,'mensal',?,'Paga','Pix Online')",
      [basic.id, basic.valor_mensal, inicio, inicio, fim],
    );
    const pending = await db.runAsync(
      "INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,data_vencimento,ciclo,periodo_fim,status) VALUES(1,?,?,?,'mensal',?,'Pendente')",
      [basic.id, basic.valor_mensal, fim, shift(fim, 30)],
    );
    try {
      await openManagerScreen('Assinatura');
      await page.getByTitle('Ver Recibo').click();
      const recibo = page.getByRole('dialog', { name: 'Recibo de Pagamento' });
      const imprimir = recibo.getByRole('button', { name: 'Imprimir Recibo', exact: true });
      const fechar = recibo.getByRole('button', { name: 'Fechar recibo' });
      const numero = `REC-${String(invoice.lastID).padStart(6, '0')}`;
      const dataBR = value => value.split('-').reverse().join('/');
      const valor = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(basic.valor_mensal / 100);
      await page.evaluate(() => {
        window.print = () => document.body.setAttribute('data-receipt-printed', 'true');
      });
      await imprimir.click();
      expect(await page.locator('body').getAttribute('data-receipt-printed')).toBe('true');
      try {
        await page.emulateMedia({ media: 'print' });
        for (const campo of [numero, 'Arena A', 'Basic', 'Paga', 'Pix Online', valor, `Período: ${dataBR(inicio)} a ${dataBR(fim)}`]) {
          expect(await recibo.getByText(campo, { exact: true }).isVisible()).toBe(true);
        }
        expect(await page.getByText('Capacidade do plano', { exact: true }).isVisible()).toBe(false);
        expect(await page.getByTitle('Ver Recibo').isVisible()).toBe(false);
        expect(await imprimir.isVisible()).toBe(false);
        expect(await fechar.isVisible()).toBe(false);
        const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: evidencePath('qa-11-recibo-assinatura.pdf') });
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
        expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
      } finally {
        await page.emulateMedia({ media: 'screen' });
      }
      await recibo.getByText(numero, { exact: true }).waitFor();
      await fechar.click();
      await recibo.waitFor({ state: 'hidden' });
      await page.getByTitle('Ver Recibo').waitFor();
      await page.getByTitle('Pagar com Pix').waitFor();
      const semRecibo = await context.request.get(`${sites[0].origin}/api/tenant/assinatura/faturas/${pending.lastID}/recibo`);
      expect(semRecibo.status()).toBe(400);
      expect((await semRecibo.json()).error).toContain('após a confirmação do pagamento');
    } finally {
      await db.runAsync('DELETE FROM FaturasSaaS WHERE id IN (?,?)', [invoice.lastID, pending.lastID]);
    }
  }, 60000);

  async function saveEmailPreference(label, key, enabled) {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Notificações', exact: true }).click();
    const preference = page.getByRole('switch', { name: label });
    await preference.waitFor();
    if (await preference.getAttribute('aria-checked') !== String(enabled)) await preference.click();
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/minha') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar notificações', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    expect(await db.getAsync(`SELECT ${key} AS value FROM Arenas WHERE id=1`)).toEqual({ value: Number(enabled) });
  }

  async function manualBooking(session) {
    const response = await fixture.auth(request(app).post('/api/reservas'), session)
      .send({ cliente_id: 1, quadra_id: 1, data_reserva: shift(today(), 2), hora_inicio: '10:00', hora_fim: '11:00' })
      .expect(201);
    return response.body.reserva_id;
  }

  const bookingEmailLabel = /confirmação de reserva por e-mail/;
  const paymentEmailLabel = /comprovante de pagamento/;
  const manualPayment = (session, valor, reservaId = 1) =>
    fixture.auth(request(app).post('/api/pagamentos'), session)
      .send({ reserva_id: reservaId, valor, metodo: 'Dinheiro' });
  const receiptEmails = require('../src/services/manualPaymentReceiptEmailService');
  const readMail = body => body.replace(/=\r?\n/g, '').replace(/=C2=A0/gi, ' ');

  const emailEvents = [
    {
      id: 'QA-12', label: bookingEmailLabel, key: 'notif_reserva_email',
      subject: /reserva/i, action: manualBooking,
    },
    {
      id: 'QA-13', label: paymentEmailLabel, key: 'notif_pagamento_email',
      subject: /pagamento|comprovante/i,
      action: session => manualPayment(session, 100).expect(201),
    },
    {
      id: 'QA-16', label: /cancelamento por e-mail/, key: 'notif_cancelamento_email',
      subject: /Reserva Cancelada/,
      action: async session => {
        // Confirmação de criação e cancelamento são eventos independentes.
        await db.runAsync('UPDATE Arenas SET notif_reserva_email=0 WHERE id=1');
        const id = await manualBooking(session);
        await fixture.auth(request(app).patch(`/api/reservas/${id}/cancelar`), session)
          .send({ motivo: -1, observacoes: 'Teste de e-mail' }).expect(200);
      },
    },
  ];

  it('QA-19 transporte SMTP entrega uma mensagem de controle à caixa local', async () => {
    smtp.messages.length = 0;
    expect(await deliverEmail('controle@example.test', 'Controle SMTP Arenix', 'Mensagem sintética')).toBe(true);
    expect(smtp.messages).toEqual([
      { recipient: 'controle@example.test', body: expect.stringContaining('Subject: Controle SMTP Arenix') },
    ]);
  }, 15000);

  for (const { id, label, key, subject, action } of emailEvents) {
    it.each([false, true])(`${id} verifica ${label.source} no SMTP local com preferência %s`, async enabled => {
      await saveEmailPreference(label, key, enabled);
      smtp.messages.length = 0;
      sendEmail.mockClear();
      sendEmail.mockImplementation(deliverEmail);
      try {
        await action(await fixture.login(app));
        const deliveries = () => smtp.messages.filter(item => item.recipient === 'owner@example.test');
        if (enabled) {
          await expect.poll(() => deliveries().length, { timeout: 4000 }).toBe(1);
          expect(deliveries()[0].body).toMatch(subject);
          if (id === 'QA-12') {
            const mensagem = deliveries()[0].body.replace(/=\r?\n/g, '');
            expect(mensagem).toContain('Arena A');
            expect(mensagem).toContain('Court A');
            expect(mensagem).toContain(shift(today(), 2).split('-').reverse().join('/'));
            expect(mensagem).toMatch(/10:00.*11:00/);
          }
          if (id === 'QA-13') {
            const mensagem = readMail(deliveries()[0].body);
            expect(mensagem).toContain('Comprovante de pagamento - Arena A');
            expect(mensagem).toContain('reserva #1');
            expect(mensagem).toContain('Dinheiro');
            expect(mensagem).toContain('R$ 100,00');
            expect(mensagem).toContain('R$ 0,00');
            await expect.poll(async () => (await db.getAsync('SELECT estado FROM ManualPaymentReceiptEmails')).estado).toBe('enviado');
          }
        } else {
          // Give the cancellation handler time to complete its asynchronous mail check.
          await new Promise(resolve => setTimeout(resolve, 750));
          expect(deliveries()).toHaveLength(0);
          expect(sendEmail.mock.calls).toEqual([]);
        }
      } finally {
        sendEmail.mockClear();
        sendEmail.mockResolvedValue(true);
      }
    }, 60000);
  }

  it('QA-13 envia comprovantes distintos para baixas parciais e não duplica no reprocessamento', async () => {
    await saveEmailPreference(paymentEmailLabel, 'notif_pagamento_email', true);
    smtp.messages.length = 0;
    sendEmail.mockClear().mockImplementation(deliverEmail);
    try {
      const session = await fixture.login(app);
      const primeiro = await manualPayment(session, 40).expect(201);
      const segundo = await manualPayment(session, 60).expect(201);
      expect(primeiro.body).toMatchObject({ saldo_devedor: 6000, status_pagamento: 'Parcial' });
      expect(segundo.body).toMatchObject({ saldo_devedor: 0, status_pagamento: 'Pago' });
      await Promise.all([
        receiptEmails.enviar(1, primeiro.body.pagamento_id),
        receiptEmails.enviar(1, segundo.body.pagamento_id),
        receiptEmails.processarPendentes(),
      ]);
      await expect.poll(async () => (await db.getAsync(
        "SELECT COUNT(*) AS total FROM ManualPaymentReceiptEmails WHERE estado='enviado'",
      )).total).toBe(2);
      expect(sendEmail).toHaveBeenCalledTimes(2);
      expect(smtp.messages).toHaveLength(2);
      for (const [pagamentoId, valor, saldo] of [
        [primeiro.body.pagamento_id, '40,00', '60,00'],
        [segundo.body.pagamento_id, '60,00', '0,00'],
      ]) {
        const mensagem = smtp.messages.map(item => readMail(item.body))
          .find(body => body.includes(`Pagamento #${pagamentoId}</li>`));
        expect(mensagem).toContain(`Valor recebido: R$ ${valor}`);
        expect(mensagem).toMatch(new RegExp(`Saldo ap.{0,12}s o lan.{0,12}amento: R\\$ ${saldo}`));
      }
    } finally {
      sendEmail.mockClear().mockResolvedValue(true);
    }
  }, 60000);

  it('QA-13 não envia comprovante de pagamento recusado ou de atleta sem e-mail', async () => {
    await saveEmailPreference(paymentEmailLabel, 'notif_pagamento_email', true);
    smtp.messages.length = 0;
    sendEmail.mockClear();
    const session = await fixture.login(app);
    await manualPayment(session, 101).expect(400);
    await db.runAsync("UPDATE Reservas SET status='Cancelada' WHERE id=2");
    await manualPayment(session, 100, 2).expect(400);
    await db.runAsync('UPDATE Clientes SET email=NULL WHERE id=1');
    const aceito = await manualPayment(session, 100).expect(201);
    expect(aceito.body.status_pagamento).toBe('Pago');
    await receiptEmails.processarPendentes();
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM ManualPaymentReceiptEmails')).toEqual({ total: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(smtp.messages).toHaveLength(0);
  }, 60000);

  it('QA-13 registra a rejeição SMTP sem desfazer a baixa', async () => {
    await saveEmailPreference(paymentEmailLabel, 'notif_pagamento_email', true);
    smtp.messages.length = 0;
    smtp.rejectNextDelivery();
    sendEmail.mockClear().mockImplementation(deliverEmail);
    try {
      const aceito = await manualPayment(await fixture.login(app), 100).expect(201);
      await expect.poll(async () => (await db.getAsync(
        'SELECT estado FROM ManualPaymentReceiptEmails WHERE pagamento_id=?', [aceito.body.pagamento_id],
      )).estado).toBe('falhou');
      expect(await db.getAsync('SELECT valor FROM Pagamentos WHERE id=?', [aceito.body.pagamento_id])).toEqual({ valor: 10000 });
      expect(await db.getAsync('SELECT status_pagamento FROM Reservas WHERE id=1')).toEqual({ status_pagamento: 'Pago' });
      expect(smtp.messages).toHaveLength(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    } finally {
      sendEmail.mockClear().mockResolvedValue(true);
    }
  }, 60000);

  it('QA-13 envia o comprovante da baixa feita junto com a reserva, independente da confirmação', async () => {
    await saveEmailPreference(paymentEmailLabel, 'notif_pagamento_email', true);
    await db.runAsync('UPDATE Arenas SET notif_reserva_email=0 WHERE id=1');
    smtp.messages.length = 0;
    sendEmail.mockClear().mockImplementation(deliverEmail);
    try {
      const session = await fixture.login(app);
      const booked = await fixture.auth(request(app).post('/api/reservas'), session).send({
        cliente_id: 1, quadra_id: 1, data_reserva: shift(today(), 2), hora_inicio: '10:00', hora_fim: '11:00',
        pagamento: { registrar: true, metodo: 'Dinheiro', valor: 100 },
      }).expect(201);
      expect(booked.body.status_pagamento).toBe('Pago');
      await expect.poll(async () => (await db.getAsync('SELECT estado FROM ManualPaymentReceiptEmails'))?.estado).toBe('enviado');
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(smtp.messages).toHaveLength(1);
      expect(readMail(smtp.messages[0].body)).toContain(`reserva #${booked.body.reserva_id}`);
      expect(await db.getAsync('SELECT COUNT(*) AS total FROM BookingConfirmationEmails')).toEqual({ total: 0 });
    } finally {
      sendEmail.mockClear().mockResolvedValue(true);
    }
  }, 60000);

  it('QA-12 agrupa os horários no mesmo e-mail e não envia após conflito', async () => {
    await saveEmailPreference(bookingEmailLabel, 'notif_reserva_email', true);
    smtp.messages.length = 0;
    sendEmail.mockClear().mockImplementation(deliverEmail);
    try {
      const session = await fixture.login(app);
      const slot = { cliente_id: 1, quadra_id: 1, data_reserva: shift(today(), 2) };
      const itens = [
        { ...slot, hora_inicio: '10:00', hora_fim: '11:00' },
        { ...slot, hora_inicio: '11:00', hora_fim: '12:00' },
      ];
      const submit = () => fixture.auth(request(app).post('/api/reservas'), session).send({ itens });
      const created = await submit().expect(201);
      expect(created.body.reservas_ids).toHaveLength(2);
      expect(created.body.status_pagamento).toBe('Pendente');
      const { grupo_id } = await db.getAsync('SELECT grupo_id FROM Reservas WHERE id=?', [created.body.reserva_id]);
      const mail = require('../src/services/bookingConfirmationEmailService');
      await Promise.all([mail.enviar(1, grupo_id), mail.processarPendentes()]);
      await expect.poll(async () => (await db.getAsync(
        'SELECT estado FROM BookingConfirmationEmails WHERE tenant_id=1 AND grupo_id=?', [grupo_id],
      )).estado).toBe('enviado');
      await submit().expect(409);
      await mail.processarPendentes();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(smtp.messages).toHaveLength(1);
      expect(smtp.messages[0].recipient).toBe('owner@example.test');
      const mensagem = smtp.messages[0].body.replace(/=\r?\n/g, '');
      expect(mensagem).toMatch(/10:00.*11:00/);
      expect(mensagem).toMatch(/11:00.*12:00/);
    } finally {
      sendEmail.mockClear().mockResolvedValue(true);
    }
  }, 60000);

  it('QA-12 confirma a reserva sem tentar enviar para cliente sem e-mail', async () => {
    await saveEmailPreference(bookingEmailLabel, 'notif_reserva_email', true);
    await db.runAsync('UPDATE Clientes SET email=NULL WHERE id=1');
    smtp.messages.length = 0;
    sendEmail.mockClear();
    const reservaId = await manualBooking(await fixture.login(app));
    expect(await db.getAsync('SELECT status FROM Reservas WHERE id=?', [reservaId])).toEqual({ status: 'Confirmada' });
    await require('../src/services/bookingConfirmationEmailService').processarPendentes();
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM BookingConfirmationEmails')).toEqual({ total: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(smtp.messages).toHaveLength(0);
  }, 60000);

  it('QA-12 registra a rejeição SMTP e mantém a reserva confirmada', async () => {
    await saveEmailPreference(bookingEmailLabel, 'notif_reserva_email', true);
    smtp.messages.length = 0;
    smtp.rejectNextDelivery();
    sendEmail.mockClear().mockImplementation(deliverEmail);
    try {
      const reservaId = await manualBooking(await fixture.login(app));
      const reserva = await db.getAsync('SELECT status,grupo_id FROM Reservas WHERE id=?', [reservaId]);
      expect(reserva.status).toBe('Confirmada');
      await expect.poll(async () => (await db.getAsync(
        'SELECT estado FROM BookingConfirmationEmails WHERE tenant_id=1 AND grupo_id=?', [reserva.grupo_id],
      )).estado).toBe('falhou');
      expect(smtp.messages).toHaveLength(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    } finally {
      sendEmail.mockClear().mockResolvedValue(true);
    }
  }, 60000);

  it('QA-15 Escape mantém o horário e devolve o foco a Avançar no checkout móvel', async () => {
    await openAthleteCheckout();
    const checkout = page.getByRole('dialog', { name: /Confirmar Reserva/ });
    const avancar = page.getByRole('button', { name: 'Avançar', exact: true });
    const detalhes = checkout.getByText(/08:00 às 09:00/);
    const horario = await detalhes.innerText();
    const valor = await checkout.getByRole('button', { name: /^Pagar Pix/ }).innerText();
    const whatsapp = checkout.locator('input[type="tel"]');
    await whatsapp.focus();
    expect(await whatsapp.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    await checkout.waitFor({ state: 'hidden' });
    expect(await avancar.evaluate(el => el === document.activeElement)).toBe(true);
    await avancar.press('Enter');
    await checkout.waitFor();
    expect(await detalhes.innerText()).toBe(horario);
    expect(await checkout.getByRole('button', { name: /^Pagar Pix/ }).innerText()).toBe(valor);
    expect(await checkout.getByRole('button', { name: 'Fechar', exact: true }).evaluate(el => el === document.activeElement)).toBe(true);
  }, 60000);

  it('QA-15 Tab e Shift+Tab circulam dentro do checkout móvel', async () => {
    await openAthleteCheckout();
    const checkout = page.getByRole('dialog', { name: /Confirmar Reserva/ });
    const fechar = checkout.getByRole('button', { name: 'Fechar', exact: true });
    const pagar = checkout.getByRole('button', { name: /^Pagar Pix/ });
    await pagar.focus();
    await page.keyboard.press('Tab');
    expect(await fechar.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect(await pagar.evaluate(el => el === document.activeElement)).toBe(true);
  }, 60000);

  it('QA-15 fechar por toque e arrastar preservam a seleção no celular', async () => {
    await openAthleteCheckout();
    const checkout = page.getByRole('dialog', { name: /Confirmar Reserva/ });
    const avancar = page.getByRole('button', { name: 'Avançar', exact: true });
    const detalhes = checkout.getByText(/08:00 às 09:00/);
    const horario = await detalhes.innerText();
    expect(await page.evaluate(() => innerWidth)).toBe(390);
    expect(await page.evaluate(() => navigator.maxTouchPoints)).toBeGreaterThan(0);
    await checkout.getByRole('button', { name: 'Fechar', exact: true }).tap();
    await checkout.waitFor({ state: 'hidden' });
    expect(await avancar.evaluate(el => el === document.activeElement)).toBe(true);
    await avancar.tap();
    await checkout.waitFor();
    expect(await detalhes.innerText()).toBe(horario);

    const puxador = checkout.getByRole('heading', { name: /Confirmar Reserva/ });
    await expect.poll(async () => {
      const posicao = await puxador.boundingBox();
      return posicao && posicao.y < 400;
    }).toBeTruthy();
    const { x, y, width, height } = await puxador.boundingBox();
    const inicio = { x: x + width / 2, y: y + height / 2 };
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [inicio] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: inicio.x, y: inicio.y + 140 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await cdp.detach();
    }
    await checkout.waitFor({ state: 'hidden' });
    expect(await avancar.evaluate(el => el === document.activeElement)).toBe(true);
    await page.getByText('1 horário selecionado', { exact: true }).waitFor();
    await avancar.press('Enter');
    await checkout.waitFor();
    expect(await detalhes.innerText()).toBe(horario);
    await checkout.getByRole('button', { name: /^Pagar Pix/ }).waitFor();
  }, 60000);
});

describe.runIf(runExpandedMatrix)('matriz ampliada de lacunas locais', () => {
  it.each([
    ['slug inexistente', 'arena-qa-inexistente', 'Arena Não Encontrada (404)', 404],
    ['arena suspensa', 'arena-a', 'Agendamentos Suspensos', 403],
  ])('LAC-01 portal informa %s e não apresenta a grade', async (_, slug, heading, status) => {
    if (slug === 'arena-a') {
      await db.runAsync("UPDATE Arenas SET status=0,motivo_bloqueio='manual' WHERE id=1");
    }
    const [result] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/public/tenant/' + slug)),
      page.goto(sites.at(-1).origin + '/arena/' + slug),
    ]);
    expect(result.status()).toBe(status);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    expect(await page.getByRole('heading', { name: 'Escolha a data', exact: true }).isVisible()).toBe(false);
  }, 60000);

  it('Agenda mostra cópia do link somente após confirmação do navegador', async () => {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: value => new Promise((resolve, reject) => {
          window.__agendaCopy = { value, resolve, reject };
        }) },
      });
    });
    await openManagerScreen('Reservas');
    await page.getByRole('button', { name: 'Portal do Cliente', exact: true }).click();
    const link = await page.locator('input[readonly][value*="/arena/arena-a"]').inputValue();
    const copy = page.getByRole('button', { name: 'Copiar', exact: true });
    await copy.click();
    expect(await page.evaluate(() => window.__agendaCopy.value)).toBe(link);
    expect(await page.getByRole('button', { name: 'Copiado!', exact: true }).count()).toBe(0);
    await page.evaluate(() => { window.__agendaCopy.reject(new Error('Acesso negado para o teste')); });
    await page.getByText(/Não foi possível copiar o link/).waitFor();
    expect(await page.locator('input[readonly][value*="/arena/arena-a"]').inputValue()).toBe(link);

    await copy.click();
    await page.evaluate(() => { window.__agendaCopy.resolve(); });
    await page.getByRole('button', { name: 'Copiado!', exact: true }).waitFor();
  }, 60000);

  it('Agenda carrega as quadras mesmo quando a consulta de clientes falha', async () => {
    await page.route('**/api/clientes', route => route.abort());
    const courts = page.waitForResponse(res => new URL(res.url()).pathname === '/api/quadras' && res.ok());
    await openManagerScreen('Reservas');
    await courts;
    await page.getByRole('button', { name: 'Nova reserva', exact: true }).click();
    const form = page.locator('[data-pencil-name="Modal Nova Reserva"]');
    const quadra = form.locator('[data-pencil-name="Select Quadra"] select');
    await quadra.selectOption('1');
    expect(await quadra.inputValue()).toBe('1');
  }, 60000);

  it('LAC-02 gestor copia o link da própria arena pela Agenda', async () => {
    const manager = sites[0].origin;
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: manager });
    await openManagerScreen('Reservas');
    await page.getByRole('button', { name: 'Portal do Cliente', exact: true }).click();
    const link = await page.locator('input[readonly][value*="/arena/arena-a"]').inputValue();
    await page.getByRole('button', { name: 'Copiar', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    expect(new URL(link).pathname).toBe('/arena/arena-a');
  }, 60000);

  it('LAC-03 aba Reservas exporta a própria arena e aplica filtro de quadra', async () => {
    const today = require('../src/utils/dateUtils').getTodayString();
    await db.runAsync('UPDATE Reservas SET data_reserva=?', [today]);
    const court = await db.runAsync("INSERT INTO Quadras(tenant_id,nome,preco_base,status) VALUES(1,'Sem reservas QA',10000,'Ativa')");
    await openManagerScreen('Relatórios');
    await page.getByRole('tab', { name: 'Reservas', exact: true }).click();
    const exportButton = page.getByRole('button', { name: 'Exportar relatório' });
    const downloadReport = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
      expect(download.suggestedFilename()).toMatch(/^relatorio_reservas_.*\.csv$/);
      return fs.readFile(await download.path(), 'utf8');
    };
    const all = await downloadReport();
    expect(all).toContain('Owner');
    expect(all).not.toContain('Foreign');
    await page.locator('#rel-quadra').selectOption(String(court.lastID));
    const [filtered] = await Promise.all([
      page.waitForResponse(res => res.url().includes('/api/relatorios/reservas?') &&
        new URL(res.url()).searchParams.get('quadra_id') === String(court.lastID)),
      page.getByRole('button', { name: 'Gerar Relatório', exact: true }).click(),
    ]);
    expect((await filtered.json()).reservas).toEqual([]);
    expect(await downloadReport()).not.toContain('Owner');
  }, 60000);

  it.each([
    { tenant: 1, slug: 'arena-a', arena: 'Arena A', quadra: 'Court A', contato: '(11) 90000-4321',
      telefone: '5511900004321', actor: fixture.actors.owner, horarios: [] },
    { tenant: 2, slug: 'arena-b', arena: 'Arena B & Saibro', quadra: 'Court B', contato: '+55 (21) 90000-8765',
      telefone: '5521900008765', actor: fixture.actors.otherOwner, horarios: ['09:00'] },
  ])('LAC-05 portal sem Pix usa o nome e o contato da arena $slug e preserva seus horários', async caso => {
    await page.setViewportSize({ width: 390, height: 844 });
    await db.runAsync('UPDATE Arenas SET chave_pix=NULL,nome=?,telefone=? WHERE id=?', [caso.arena, caso.contato, caso.tenant]);
    const contagens = () => db.getAsync(`SELECT (SELECT COUNT(*) FROM Reservas WHERE tenant_id=?) AS reservas,
      (SELECT COUNT(*) FROM TransacoesGateway t JOIN Reservas r ON r.id=t.reserva_id WHERE r.tenant_id=?) AS cobrancas,
      (SELECT COUNT(*) FROM PaymentIntents WHERE tenant_id=?) AS intencoes`, [caso.tenant, caso.tenant, caso.tenant]);
    const antes = await contagens();
    const portal = sites.at(-1).origin;
    const tenantUrl = `${portal}/api/public/tenant/${caso.slug}`;
    await openAthleteCheckout(`${portal}/arena/${caso.slug}`, page, caso.actor, caso.horarios);
    await page.getByRole('heading', { name: caso.arena, exact: true }).waitFor();
    const [request] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/agendar') && res.request().method() === 'POST'),
      page.getByRole('button', { name: /^Pagar Pix/ }).click(),
    ]);
    expect(request.status()).toBe(400);
    expect(await request.json()).toMatchObject({ payment_not_configured: true, telefone_arena: caso.contato });
    const { itens } = request.request().postDataJSON();
    expect(itens).toHaveLength(1 + caso.horarios.length);
    await page.getByRole('heading', { name: 'Reserva via WhatsApp', exact: true }).waitFor();
    expect(await page.getByText(caso.arena, { exact: true }).count()).toBe(2);
    const contact = page.getByRole('link', { name: 'Chamar no WhatsApp', exact: true });
    const url = new URL(await contact.getAttribute('href'));
    expect(url.origin).toBe('https://api.whatsapp.com');
    expect(url.searchParams.get('phone')).toBe(caso.telefone);
    const mensagem = url.searchParams.get('text');
    expect(mensagem).toContain(`*${caso.arena}*`);
    expect(mensagem).toContain(caso.quadra);
    expect(mensagem).toMatch(/\*Data:\* .+/);
    for (const item of itens) {
      expect(mensagem).toContain(`${item.hora_inicio} às ${item.hora_fim}`);
      const availability = await context.request.get(`${tenantUrl}/disponibilidade?data=${item.data_reserva}&quadra_id=${item.quadra_id}`);
      expect(availability.ok()).toBe(true);
      const { quadras } = await availability.json();
      const quadra = quadras.find(q => q.quadra_id === item.quadra_id);
      expect(quadra.slots).toContainEqual(expect.objectContaining({ hora_inicio: item.hora_inicio, status: 'disponivel' }));
    }
    expect(await contagens()).toEqual(antes);
  }, 60000);
});

describe.runIf(runExpandedMatrix)('matriz ampliada de frentes no navegador', () => {
  it.runIf(useBuiltSites)('LOC-03 builds abrem as três rotas públicas e preservam a arena na conta', async () => {
    const origin = sites[0].origin;
    for (const route of ['/v/arena-a', '/arena/arena-a', '/athlete/arena/arena-a']) {
      const response = await page.goto(origin + route);
      expect(response.ok()).toBe(true);
      await page.getByRole('heading', { name: 'Arena A', exact: true }).first().waitFor();
    }
    await athleteLogin(origin + '/arena/arena-a');
    await page.goto(origin + '/athlete/arena/arena-a');
    await page.getByRole('button', { name: 'Meu Perfil', exact: true }).waitFor();
  }, 60000);

  it('portal retira horários antigos após falha de disponibilidade e permite tentar novamente', async () => {
    const id = (await db.runAsync("INSERT INTO Quadras(tenant_id,nome,preco_base,status,tipo,modalidades,hora_abertura,hora_fechamento) VALUES(1,'Padel Disponibilidade QA',17500,'Ativa','Padel',?,'12:00','14:00')",
      [JSON.stringify([{ nome: 'Padel', preco: 17500 }])])).lastID;
    const matchesCourt = request => new URL(request.url()).searchParams.get('quadra_id') === String(id);
    let fail = true;
    await page.route('**/disponibilidade?*', route => fail && matchesCourt(route.request())
      ? route.fulfill({ status: 503, json: { error: 'Indisponível para teste' } })
      : route.fallback());
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    const dates = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Escolha a data' }) });
    await dates.getByRole('button').nth(1).click();
    await page.getByRole('button', { name: /^08:00/ }).waitFor();
    await Promise.all([
      page.waitForResponse(res => res.status() === 503 && matchesCourt(res.request())),
      page.getByRole('button', { name: 'Padel', exact: true }).click(),
    ]);
    expect(await page.getByRole('button', { name: /^08:00/ }).count()).toBe(0);
    await page.getByText('Não foi possível carregar os horários.').waitFor();
    fail = false;
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
    await page.getByRole('button', { name: /12:00.*175,00/ }).waitFor();
    expect(await page.getByRole('button', { name: /^08:00/ }).count()).toBe(0);
  }, 60000);

  it('portal cancela a consulta de data anterior e trata disponibilidade vazia', async () => {
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    await page.getByRole('heading', { name: 'Horários disponíveis' }).waitFor();
    const dates = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Escolha a data' }) });
    let firstDate;
    let releaseFirst;
    const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
    let firstRequest;
    const started = new Promise(resolve => { firstRequest = resolve; });
    let empty = false;
    await page.route('**/disponibilidade?*', async route => {
      const date = new URL(route.request().url()).searchParams.get('data');
      firstDate ??= date;
      if (date === firstDate) {
        firstRequest(route.request());
        await holdFirst;
        await route.fulfill({ json: { quadras: [{ slots: [{ hora_inicio: '06:00', hora_fim: '07:00', preco: 80, status: 'disponivel' }] }] } }).catch(() => {});
        return;
      }
      await route.fulfill({ json: { quadras: empty ? [] : [{ slots: [{ hora_inicio: '12:00', hora_fim: '13:00', preco: 100, status: 'disponivel' }] }] } });
    });
    try {
      await dates.getByRole('button').nth(1).click();
      const oldRequest = await started;
      const cancelled = page.waitForEvent('requestfailed', { predicate: request => request === oldRequest });
      await dates.getByRole('button').nth(2).click();
      await cancelled;
      releaseFirst();
      await page.getByRole('button', { name: /^12:00/ }).waitFor();
      expect(await page.getByRole('button', { name: /^06:00/ }).count()).toBe(0);

      empty = true;
      await dates.getByRole('button').nth(3).click();
      await page.getByText('Nenhum horário encontrado para esta seleção.').waitFor();
      expect(await page.getByRole('button', { name: /^12:00/ }).count()).toBe(0);
    } finally {
      releaseFirst();
    }
  }, 60000);

  it('LOC-04 portal muda de modalidade e usa o horário e preço da quadra selecionada', async () => {
    const id = (await db.runAsync("INSERT INTO Quadras(tenant_id,nome,preco_base,status,tipo,modalidades,hora_abertura,hora_fechamento) VALUES(1,'Court Padel QA',17500,'Ativa','Padel',?,'12:00','14:00')",
      [JSON.stringify([{ nome: 'Padel', preco: 17500 }])])).lastID;
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    const dates = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Escolha a data' }) });
    await dates.getByRole('button').nth(1).click();
    const [availability] = await Promise.all([
      page.waitForResponse(res => {
        const url = new URL(res.url());
        return url.pathname.endsWith('/disponibilidade') && url.searchParams.get('esporte') === 'Padel' &&
          url.searchParams.get('quadra_id') === String(id);
      }),
      page.getByRole('button', { name: 'Padel', exact: true }).click(),
    ]);
    const { quadras } = await availability.json();
    expect(quadras).toHaveLength(1);
    expect(quadras[0].slots.map(item => item.hora_inicio)).toEqual(['12:00', '13:00']);
    await page.getByRole('button', { name: /Court Padel QA/ }).waitFor();
    await page.getByRole('button', { name: /12:00.*175,00/ }).waitFor();
    expect(await page.getByRole('button', { name: /^08:00/ }).count()).toBe(0);
  }, 60000);

  it('LOC-07 recibo distingue reserva pendente de reserva cancelada no histórico', async () => {
    await db.runAsync("UPDATE Reservas SET grupo_id=NULL WHERE id=1");
    await db.runAsync("UPDATE Reservas SET grupo_id=NULL,status='Cancelada',status_pagamento='Estornado' WHERE id=2");
    await athleteLogin();
    await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
    for (const [id, status] of [[1, 'Pendente'], [2, 'Estornado']]) {
      await page.getByRole('button', { name: `Comprovante #${id}`, exact: true }).click();
      const receipt = page.getByText('Recibo de Agendamento', { exact: true }).locator('xpath=../..');
      const badge = receipt.getByText('Status do Pagamento:', { exact: true }).locator('xpath=..');
      await badge.getByText(new RegExp(status + '$')).waitFor();
      await receipt.getByRole('button', { name: 'Fechar', exact: true }).click();
    }
  }, 60000);

  it.each([fixture.actors.admin, fixture.actors.manager, fixture.actors.receptionist])(
    'LOC-08 sessão expirada redireciona o perfil %d para entrar novamente', async actor => {
      await loginStaff(actor);
      const origin = sites[0].origin;
      await page.goto(origin + '/admin/reservas');
      await page.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
      await db.runAsync('UPDATE AuthSessions SET expires=0 WHERE usuario_id=?', [actor]);
      await page.reload();
      await page.waitForURL('**/login');
      expect((await context.request.get(origin + '/api/auth/me')).status()).toBe(401);
      await loginStaff(actor);
      await page.goto(origin + '/admin/reservas');
      await page.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
    }, 60000);

  it('LOC-09 mantém a grade e recupera o resumo sem recarregar a página', async () => {
    const today = require('../src/utils/dateUtils').getTodayString();
    await db.runAsync('UPDATE Reservas SET data_reserva=? WHERE id=1', [today]);
    await loginStaff();
    const indicators = page.getByRole('region', { name: 'Indicadores do dia' });
    const reservas = indicators.getByText('RESERVAS DO DIA', { exact: true }).locator('..');
    const grade = page.getByRole('region', { name: 'Grade do dia' });
    const aviso = indicators.getByRole('heading', { name: 'Resumo indisponível' });
    const tentar = indicators.getByRole('button', { name: 'Tentar novamente' });
    await reservas.getByText('1', { exact: true }).waitFor();
    let indisponivel = true;
    await page.route('**/api/dashboard/resumo', route => indisponivel
      ? route.fulfill({ status: 503, json: { error: 'Consulta indisponível' } })
      : route.continue());
    await page.reload();
    await aviso.waitFor();
    await grade.getByText('Owner', { exact: true }).waitFor();
    expect(await grade.getByRole('link', { name: /Ver grade completa/ }).getAttribute('href')).toBe('/admin/reservas');
    expect(await reservas.count()).toBe(0);
    expect(await page.getByText('Sem inadimplentes.', { exact: true }).count()).toBe(0);
    const falha = evidencePath('loc-09-resumo-indisponivel.png');
    if (falha) await page.screenshot({ path: falha });

    let consultasGrade = 0;
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/api/reservas/grade') consultasGrade++;
    });
    await grade.evaluate(element => element.setAttribute('data-qa-grade-preservada', 'true'));
    async function retry(status) {
      await Promise.all([
        page.waitForResponse(res => new URL(res.url()).pathname === '/api/dashboard/resumo' && res.status() === status),
        tentar.click(),
      ]);
    }
    await retry(503);
    await aviso.waitFor();
    expect(await tentar.isEnabled()).toBe(true);
    expect(await grade.getByText('Owner', { exact: true }).isVisible()).toBe(true);

    indisponivel = false;
    await retry(200);
    await reservas.getByText('1', { exact: true }).waitFor();
    expect(await aviso.isVisible()).toBe(false);
    expect(await grade.getAttribute('data-qa-grade-preservada')).toBe('true');
    expect(await grade.getByText('Owner', { exact: true }).isVisible()).toBe(true);
    expect(consultasGrade).toBe(0);
  }, 60000);

  it('LOC-09 mostra zero em um dia sem movimento confirmado pela API', async () => {
    await loginStaff();
    const indicators = page.getByRole('region', { name: 'Indicadores do dia' });
    await indicators.getByText('RESERVAS DO DIA', { exact: true }).locator('..')
      .getByText('0', { exact: true }).waitFor();
    expect(await indicators.getByRole('alert').isVisible()).toBe(false);
    await page.getByRole('region', { name: 'Grade do dia' }).getByText('COURT A', { exact: true }).waitFor();
  }, 60000);

  it('LOC-09 mostra a grade enquanto aguarda uma resposta lenta do resumo', async () => {
    const today = require('../src/utils/dateUtils').getTodayString();
    await db.runAsync('UPDATE Reservas SET data_reserva=? WHERE id=1', [today]);
    await loginStaff();
    const indicators = page.getByRole('region', { name: 'Indicadores do dia' });
    await indicators.getByText('RESERVAS DO DIA', { exact: true }).waitFor();
    let liberar;
    const espera = new Promise(resolve => { liberar = resolve; });
    await page.route('**/api/dashboard/resumo', async route => {
      await espera;
      await route.continue().catch(() => {});
    });
    try {
      await page.reload();
      await indicators.getByRole('status').getByText('Carregando resumo...').waitFor();
      await page.getByRole('region', { name: 'Grade do dia' }).getByText('Owner', { exact: true }).waitFor();
      expect(await indicators.getByText('RESERVAS DO DIA', { exact: true }).count()).toBe(0);
      const pendente = evidencePath('loc-09-resumo-carregando.png');
      if (pendente) await page.screenshot({ path: pendente });
      liberar();
      await indicators.getByText('RESERVAS DO DIA', { exact: true }).locator('..')
        .getByText('1', { exact: true }).waitFor();
    } finally {
      liberar();
    }
  }, 60000);

  it('LOC-10 capa enviada pela equipe persiste no portal e é preservada após arquivo inválido', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Arena', exact: true }).click();
    const input = page.locator('input[type=file]');
    const image = await require('qrcode').toBuffer('Capa sintética Arenix', { width: 128 });
    const [uploaded] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/upload-capa')),
      input.setInputFiles({ name: 'capa-qa.png', mimeType: 'image/png', buffer: image }),
    ]);
    expect(uploaded.ok()).toBe(true);
    const { foto_capa } = await uploaded.json();
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/minha') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar configurações', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    await input.setInputFiles({ name: 'invalido.txt', mimeType: 'text/plain', buffer: Buffer.from('Texto sintético') });
    await page.getByText('Escolha uma imagem PNG, JPG ou WEBP.', { exact: true }).waitFor();
    await page.goto(sites.at(-1).origin + '/arena/arena-a');
    const cover = page.getByRole('img', { name: 'Arena A', exact: true });
    await expect.poll(() => cover.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(await cover.getAttribute('src')).toContain(foto_capa);
    expect(await db.getAsync('SELECT foto_capa FROM Arenas WHERE id=1')).toEqual({ foto_capa });
  }, 60000);

  it('LOC-12 gestor ajusta o prazo de alerta de pagamento e confere após recarregar', async () => {
    await openManagerScreen('Configurações');
    await page.getByRole('button', { name: 'Notificações', exact: true }).click();
    const minutes = page.locator('[data-pencil-name="Label minutos Alerta de pagamento pendente"]').locator('..').locator('input');
    await minutes.fill('45');
    const [saved] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/arenas/minha') && res.request().method() === 'PUT'),
      page.getByRole('button', { name: 'Salvar notificações', exact: true }).click(),
    ]);
    expect(saved.ok()).toBe(true);
    expect(await db.getAsync('SELECT alerta_pagamento_minutos FROM Arenas WHERE id=1')).toEqual({ alerta_pagamento_minutos: 45 });
    await page.reload();
    expect(await minutes.inputValue()).toBe('45');
  }, 60000);
});

describe.skipIf(useBuiltSites)('rodada de provedores simulados', () => {
  function mockGoogleButton() {
    return page.addInitScript(() => {
      let callback;
      window.google = { accounts: { id: {
        initialize(options) { callback = options.callback; },
        renderButton(container) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Continuar com Google';
          button.onclick = () => callback({ credential: 'fixture-google-proof' });
          container.append(button);
        },
      } } };
    });
  }

  it('Google pede a senha para vincular conta existente e retorna ao portal da arena', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture-google-client');
    const { OAuth2Client } = require('google-auth-library');
    const verification = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email: 'u2@example.test', name: 'Atleta Google', sub: 'fixture-google-athlete',
        email_verified: true, exp: Math.floor(Date.now() / 1000) + 600,
      }),
    });
    try {
      await mockGoogleButton();
      await page.goto(sites.at(-1).origin + '/arena/arena-a');
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      const google = page.getByRole('button', { name: 'Continuar com Google', exact: true });
      await google.click();
      await page.getByText('Entre com sua senha para vincular esta conta Google.', { exact: true }).waitFor();
      await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(fixture.PASSWORD);
      await google.click();
      await page.getByRole('button', { name: 'Meu Perfil', exact: true }).waitFor();
      expect(await db.getAsync("SELECT usuario_id FROM ExternalIdentities WHERE provider='google' AND subject='fixture-google-athlete'"))
        .toEqual({ usuario_id: fixture.actors.owner });
      expect(verification).toHaveBeenCalledWith({ idToken: 'fixture-google-proof', audience: 'fixture-google-client' });
    } finally {
      verification.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 60000);

  it('RT-04 conta criada pelo Google recupera a senha e não volta a entrar após a exclusão (GGL-06)', async () => {
    const email = 'rt04-google@example.test';
    const newPassword = 'NovaSenha#Fixture2026';
    const { OAuth2Client } = require('google-auth-library');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture-google-client');
    const verification = vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email, name: 'Atleta Google RT-04', sub: 'fixture-google-rt04',
        email_verified: true, exp: Math.floor(Date.now() / 1000) + 600,
      }),
    });
    try {
      sendEmail.mockClear();
      await mockGoogleButton();
      const origin = sites.at(-1).origin;
      const tenant = origin + '/api/public/tenant/arena-a';
      await page.goto(origin + '/arena/arena-a');
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await page.getByRole('button', { name: 'Continuar com Google', exact: true }).click();
      await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
      await page.getByRole('button', { name: 'Excluir Minha Conta (LGPD)' }).click();
      await page.getByRole('button', { name: 'Criar ou recuperar senha' }).click();
      await page.getByRole('heading', { name: 'Recuperar sua senha' }).waitFor();
      expect(await page.getByPlaceholder('seu@email.com').inputValue()).toBe(email);
      const user = await db.getAsync('SELECT id FROM Usuarios WHERE email=?', [email]);
      await page.route(tenant + '/esqueci-senha', route => route.fulfill({
        status: 503, json: { error: 'Recuperação indisponível. Tente novamente.' },
      }), { times: 1 });
      await page.getByRole('button', { name: 'Enviar Código de Recuperação' }).click();
      await page.getByText('Recuperação indisponível. Tente novamente.').waitFor();
      expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id=?', [user.id])).toEqual({ ativo: 1 });

      await page.getByRole('button', { name: 'Enviar Código de Recuperação' }).click();
      await page.getByRole('heading', { name: 'Redefinir nova senha' }).waitFor();
      const message = sendEmail.mock.calls.find(([recipient, subject]) => recipient === email && subject === 'Recuperação de acesso');
      const code = message?.[2].match(/\b\d{6}\b/)?.[0];
      expect(code).toBeDefined();
      await page.getByPlaceholder('Código de 6 dígitos').fill(code);
      await page.getByPlaceholder('Nova Senha (mín. 8 caracteres)').fill(newPassword);
      await page.getByRole('button', { name: 'Redefinir Senha e Entrar' }).click();
      await page.getByText(/Senha redefinida com sucesso/).waitFor();
      expect(await page.evaluate(() => localStorage.getItem('athlete_profile'))).toBeNull();
      await page.getByPlaceholder('Sua Senha (mín. 8 caracteres)').fill(newPassword);
      await page.getByRole('button', { name: 'Entrar e Continuar' }).click();
      await page.getByRole('button', { name: 'Meu Perfil', exact: true }).click();
      await page.getByRole('button', { name: 'Excluir Minha Conta (LGPD)' }).click();
      const dialog = page.getByRole('dialog', { name: 'Excluir Conta (LGPD)' });
      await dialog.getByLabel('Senha atual').fill(newPassword);
      await dialog.getByRole('button', { name: 'Confirmar Exclusão' }).click();
      await page.getByText('Sua conta foi excluída.', { exact: true }).waitFor();
      expect(await db.getAsync('SELECT ativo FROM Usuarios WHERE id=?', [user.id])).toEqual({ ativo: 0 });
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      const [denial] = await Promise.all([
        page.waitForResponse(response => response.url() === tenant + '/google' && response.request().method() === 'POST'),
        page.getByRole('button', { name: 'Continuar com Google', exact: true }).click(),
      ]);
      expect(denial.status()).toBe(403);
      const loginError = page.getByRole('alert').filter({ hasText: 'Não foi possível entrar com esta conta Google.' });
      await loginError.waitFor();
      expect(await page.getByRole('button', { name: 'Meu Perfil', exact: true }).isVisible()).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem('athlete_profile'))).toBeNull();
      expect((await context.cookies()).some(cookie => cookie.name === 'cm_session' && cookie.value)).toBe(false);
      expect(await db.getAsync('SELECT id FROM Usuarios WHERE email=?', [email])).toBeUndefined();
    } finally {
      verification.mockRestore();
      vi.unstubAllEnvs();
    }
  }, 90000);

  it.each([
    ['approved', 'Pagamento confirmado', 1],
    ['rejected', 'Pagamento não aprovado', 0],
    ['pending', 'Pagamento em processamento', 0],
    ['lost-response', 'Pagamento em processamento', 1],
    ['signed-webhook', 'Pagamento em processamento', 1],
    ['assisted', 'Pagamento em processamento', 1],
  ])('portal apresenta o resultado de cartão %s sem duplicar crédito', async (status, heading, credits) => {
    vi.stubEnv('ENABLE_PUBLIC_BOOKING_CARD', 'true');
    const losesResponse = ['lost-response', 'signed-webhook', 'assisted'].includes(status);
    await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-ARENA-TOKEN', gateway_public_key='FIXTURE-PUBLIC-KEY', gateway_user_id='123' WHERE id=1");
    let recoveredPayment;
    const provider = vi.fn(async (url, options = {}) => {
      if (options.method === 'POST' && url === 'https://api.mercadopago.com/v1/payments') {
        recoveredPayment = {
          id: 991, status: losesResponse ? 'approved' : status, transaction_amount: 100, currency_id: 'BRL', collector_id: '123',
          external_reference: JSON.parse(options.body).external_reference, payment_type_id: 'credit_card', live_mode: true,
        };
        if (losesResponse) throw new Error('Approved by the fixture provider, but the response was lost');
        return { ok: true, json: async () => recoveredPayment };
      }
      if (recoveredPayment && url.startsWith('https://api.mercadopago.com/v1/payments/search?')) {
        return { ok: true, json: async () => ({ results: status === 'lost-response' ? [recoveredPayment] : [] }) };
      }
      if (recoveredPayment && url === 'https://api.mercadopago.com/v1/payments/991') {
        return { ok: true, json: async () => recoveredPayment };
      }
      throw new Error('Unexpected provider request');
    });
    vi.stubGlobal('fetch', provider);
    try {
      await page.addInitScript(() => {
        window.MercadoPago = class {
          cardForm({ callbacks, form }) {
            const element = document.getElementById(form.id);
            element.addEventListener('submit', callbacks.onSubmit);
            callbacks.onFormMounted();
            return {
              unmount: () => element.removeEventListener('submit', callbacks.onSubmit),
              getCardFormData: () => ({
                token: 'fixture-card-token', paymentMethodId: 'visa', installments: 1,
                cardholderEmail: 'owner@example.test', identificationType: 'CPF', identificationNumber: '12345678909',
              }),
            };
          }
        };
      });
      await openAthleteCheckout();
      await page.getByRole('button', { name: 'Cartão', exact: true }).click();
      await page.getByRole('button', { name: /^Pagar com cartão/ }).click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
      if (losesResponse) {
        expect(await db.getAsync("SELECT state,gateway_ref FROM PaymentIntents WHERE method='Cartao'")).toEqual({ state: 'unknown', gateway_ref: null });
        expect(await db.getAsync('SELECT COUNT(*) AS total FROM Pagamentos')).toEqual({ total: 0 });
        const capture = evidencePath(`rt06-${status}-pendente.png`);
        if (capture) await page.screenshot({ path: capture });
        const { processarOutbox } = require('../src/jobs/reconciliacaoOutbox');
        if (status === 'assisted') {
          await page.getByRole('button', { name: 'Continuar acompanhando depois' }).click();
          await page.reload();
          await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
          const historyLabel = page.getByText('Pagamento no cartão em processamento', { exact: true });
          await historyLabel.waitFor();
          const booking = historyLabel.locator('xpath=../..');
          expect(await booking.getByRole('button', { name: 'Pagar Pix Agora' }).count()).toBe(0);
          const staff = await browser.newContext({ timezoneId: 'America/Sao_Paulo', ...(watchBrowser ? { viewport: null } : {}) });
          try {
            await staff.route('**/*', route => new URL(route.request().url()).origin === sites[0].origin ? route.continue() : route.abort());
            const cashier = await staff.newPage();
            if (watchBrowser) {
              const display = await staff.newCDPSession(cashier);
              try {
                const { windowId } = await display.send('Browser.getWindowForTarget');
                await display.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
              } finally { await display.detach(); }
            }
            await loginStaff(fixture.actors.manager, cashier);
            await cashier.getByRole('link', { name: 'Pagamentos', exact: true }).click();
            const { reserva_id: reservationId } = await db.getAsync("SELECT reserva_id FROM PaymentIntents WHERE method='Cartao'");
            await cashier.locator(`[data-pencil-name="Registrar Melhorado #${reservationId}"]`).click();
            await cashier.getByLabel('ID do pagamento no Mercado Pago').fill('991');
            await cashier.getByRole('button', { name: 'Consultar pagamento', exact: true }).click();
            await cashier.getByText('Conciliação concluída. Confira o status no Caixa.', { exact: true }).waitFor();
            const cashierEvidence = evidencePath('rt06-caixa-conciliacao.png');
            if (cashierEvidence) await cashier.screenshot({ path: cashierEvidence });
          } finally { await staff.close(); }
        } else if (status === 'signed-webhook') {
          expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ pending: 1 });
          expect((await fixture.signedWebhook(app, 991, { cardIntent: recoveredPayment.external_reference })).status).toBe(200);
          await processarOutbox({ olderThanMs: 0 });
        } else {
          expect(await processarOutbox({ olderThanMs: 0 })).toMatchObject({ completed: 1 });
        }
        if (status !== 'assisted') {
          await page.getByRole('heading', { name: 'Pagamento confirmado', exact: true }).waitFor();
          const confirmation = evidencePath(`rt06-${status}-confirmado.png`);
          if (confirmation) await page.screenshot({ path: confirmation });
        }
      }
      if (status === 'approved') expect((await fixture.signedWebhook(app, 991)).status).toBe(200);
      expect(await db.getAsync('SELECT COUNT(*) AS total FROM Pagamentos')).toEqual({ total: credits });
      const attempts = provider.mock.calls.filter(([, options]) => options.method === 'POST');
      expect(attempts).toHaveLength(1);
      expect(JSON.parse(attempts[0][1].body)).toMatchObject({ transaction_amount: 100, token: 'fixture-card-token' });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 90000);

  it('Caixa envia uma cobrança ao Point simulado e aguarda sem baixar a reserva', async () => {
    await db.runAsync("UPDATE Arenas SET gateway_access_token='FIXTURE-ARENA-TOKEN',gateway_device_id='device_test_123',gateway_user_id='123' WHERE id=1");
    const provider = vi.fn(async url => {
      if (url.endsWith('/devices/device_test_123/point-integration-api/payment-intents')) {
        return { ok: true, json: async () => ({ id: 991 }) };
      }
      throw new Error('Unexpected provider request');
    });
    vi.stubGlobal('fetch', provider);
    await openManagerScreen('Pagamentos');
    await page.locator('[data-pencil-name="Registrar Melhorado #1"]').click();
    await page.getByLabel('Método *').selectOption('Cartão (Maquineta Online)');
    const [charge] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/gateway/cobranca')),
      page.getByRole('button', { name: 'Salvar Pagamento', exact: true }).click(),
    ]);
    expect(charge.ok()).toBe(true);
    await page.getByText('device_test_123', { exact: false }).first().waitFor();
    expect(await db.getAsync('SELECT status_pagamento FROM Reservas WHERE id=1')).toEqual({ status_pagamento: 'Pendente' });
    const [url, options] = provider.mock.calls[0];
    expect(url).toContain('/devices/device_test_123/');
    expect(JSON.parse(options.body).amount).toBe(100);
  }, 60000);
});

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
  expect(await settled.json()).toMatchObject({ reserva_id: id, status: 'Confirmada', status_pagamento: 'Pago' });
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

  await page.reload();
  await page.getByRole('button', { name: 'Minhas Reservas', exact: true }).click();
  await card.getByText('Cancelada', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Comprovante #1', exact: true }).click();
  const receipt = page.getByRole('dialog', { name: 'Recibo de Agendamento' });
  const paymentStatus = receipt.getByText('Status do Pagamento:', { exact: true }).locator('..');
  await paymentStatus.getByText('Estornado', { exact: true }).waitFor();
  const capture = evidencePath('loc-07-recibo-pos-estorno.png');
  if (capture) await receipt.screenshot({ path: capture });

  const availability = await context.request.get(`${sites.at(-1).origin}/api/public/tenant/arena-a/disponibilidade?data=${bookingDate}&quadra_id=1`);
  expect(availability.status()).toBe(200);
  const { quadras } = await availability.json();
  expect(quadras[0].slots).toContainEqual(expect.objectContaining({ hora_inicio: '10:00', status: 'disponivel' }));
  expect(quadras[0].slots).toContainEqual(expect.objectContaining({ hora_inicio: '11:00', status: 'ocupado' }));
}, 60000);
