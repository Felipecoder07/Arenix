const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const fixture = require('./helpers/securityFixture.cjs');
const { captureScenario, evidencePath, runExpandedMatrix } = require('./helpers/qaBrowserArtifacts.cjs');
const { db } = fixture;
const sendEmail = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);
let server, vite, browser, context, page, origin;
// Use the installed Edge on Windows; CI can install Chromium via Playwright.
const browserChannel = process.env.SECURITY_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const watchBrowser = process.env.ARENIX_E2E_VISIBLE === '1';

beforeAll(async () => {
  await fixture.initialize();
  const frontend = path.resolve(__dirname, '../../frontend');
  const { createServer } = await import(pathToFileURL(path.join(frontend,'node_modules/vite/dist/node/index.js')).href);
  const { default: react } = await import(pathToFileURL(path.join(frontend,'node_modules/@vitejs/plugin-react/dist/index.js')).href);
  const { default: tailwindConfig } = await import(pathToFileURL(path.join(frontend,'tailwind.config.js')).href);
  const tailwind = require(path.join(frontend,'node_modules/tailwindcss'));
  const autoprefixer = require(path.join(frontend,'node_modules/autoprefixer'));
  let app;
  server = http.createServer((req,res) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/uploads/')) app(req,res);
    else vite.middlewares(req,res);
  });
  vite = await createServer({root:frontend,configFile:false,envFile:false,plugins:[react()],
    cacheDir:path.join(frontend,'node_modules/.vite-master-browser'),
    css:{postcss:{plugins:[tailwind({...tailwindConfig,content:[path.join(frontend,'index.html'),path.join(frontend,'src/**/*.{js,ts,jsx,tsx}').replaceAll('\\','/')]}),autoprefixer()]}},
    server:{middlewareMode:true,hmr:false,host:'127.0.0.1',ws:{server},watch:null},logLevel:'error'});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  origin = 'http://127.0.0.1:'+server.address().port;
  process.env.CORS_ALLOWED_ORIGINS = origin;
  vi.stubEnv('FRONTEND_URL', origin);
  app = require('../src/app');
  browser = await chromium.launch({
    headless: !watchBrowser, slowMo: watchBrowser ? 200 : 0, ...(browserChannel ? { channel: browserChannel } : {}),
    ...(watchBrowser ? { args: ['--start-maximized'] } : {}),
  });
}, 60000);
beforeEach(async ({ task }) => {
  if (watchBrowser) console.log(`Iniciando no navegador: ${task.name}`);
  await db.runAsync('DELETE FROM FaturasSaaS');
  await fixture.seed();
});

async function openMasterPage() {
  context = await browser.newContext();
  // No third-party fonts, analytics, identity or payment traffic from tests.
  await restrictToOrigin(context);
  const response = await context.request.post(origin+'/api/auth/login',{data:{email:'u5@example.test',senha:fixture.PASSWORD}});
  expect(response.status()).toBe(200);
  const user = (await response.json()).usuario;
  await context.addInitScript(user => {
    localStorage.setItem('courtmanager_token','session');
    localStorage.setItem('courtmanager_user',encodeURIComponent(JSON.stringify(user)));
    window.__securityXss = 0;
  },user);
  page = await context.newPage();
}

describe('rodada complementar', () => {
  it('Master consulta o Dashboard e o total de arenas da base isolada', async () => {
    await openMasterPage();
    const [metrics] = await Promise.all([
      page.waitForResponse(response => response.url() === origin + '/api/saas/metrics'),
      page.goto(origin + '/master/dashboard'),
    ]);
    expect(metrics.ok()).toBe(true);
    expect((await metrics.json()).totalArenas).toBe(2);
    const network = page.getByRole('region', { name: 'Panorama da rede' });
    await network.getByText('2', { exact: true }).first().waitFor();
  }, 60000);

  it('Master altera a duração do trial e confirma a configuração após recarregar', async () => {
    const key = 'dias_trial';
    const original = await db.getAsync('SELECT valor FROM ConfiguracoesSaaS WHERE chave = ?', [key]);
    try {
      await openMasterPage();
      await page.goto(origin + '/master/configuracoes');
      const duration = page.getByRole('spinbutton', { name: 'Dias de trial' });
      await duration.fill('21');
      const [saved] = await Promise.all([
        page.waitForResponse(response => response.url() === origin + '/api/saas/configuracoes'
          && response.request().method() === 'PUT'),
        page.getByRole('button', { name: 'Salvar Alterações', exact: true }).click(),
      ]);
      expect(saved.ok()).toBe(true);
      expect(await db.getAsync('SELECT valor FROM ConfiguracoesSaaS WHERE chave = ?', [key])).toEqual({ valor: '21' });
      const save = page.getByRole('button', { name: 'Salvar Alterações', exact: true });
      await expect.poll(() => save.isEnabled()).toBe(true);
      await page.reload();
      await expect.poll(() => duration.inputValue()).toBe('21');
    } finally {
      if (original) {
        await db.runAsync('UPDATE ConfiguracoesSaaS SET valor = ? WHERE chave = ?', [original.valor, key]);
      } else {
        await db.runAsync('DELETE FROM ConfiguracoesSaaS WHERE chave = ?', [key]);
      }
    }
  }, 60000);
});

describe('rodada de gestão', () => {
  it('Master bloqueia e reativa uma arena, com confirmação e registro do motivo', async () => {
    await openMasterPage();
    await page.goto(origin + '/master/arenas');
    const arena = page.getByRole('row').filter({ hasText: 'Arena A' });
    for (const [label, status, reason] of [['Bloquear', 0, 'manual'], ['Desbloquear', 1, null]]) {
      await arena.getByRole('button', { name: label, exact: true }).click();
      const confirmation = page.getByRole('dialog');
      const confirm = confirmation.getByRole('button', { name: label, exact: true });
      expect(await confirm.isDisabled()).toBe(true);
      await confirmation.locator('input[type="password"]').fill(fixture.PASSWORD);
      const [updated] = await Promise.all([
        page.waitForResponse(response => response.url() === origin + '/api/saas/arenas/1/status'
          && response.request().method() === 'PATCH'),
        confirm.click(),
      ]);
      const updateError = updated.ok() ? '' : await updated.text();
      expect(updated.ok(), `${label}: HTTP ${updated.status()} ${updateError}`).toBe(true);
      await confirmation.waitFor({ state: 'hidden' });
      expect(await db.getAsync('SELECT status, motivo_bloqueio FROM Arenas WHERE id = 1'))
        .toEqual({ status, motivo_bloqueio: reason });
    }
    const events = await db.allAsync("SELECT evento FROM LogsAuditoria WHERE tenant_id = 1 AND evento LIKE 'SaaS: Arena % Manualmente'");
    expect(events.map(event => event.evento)).toEqual(expect.arrayContaining([
      'SaaS: Arena Bloqueada Manualmente', 'SaaS: Arena Liberada Manualmente',
    ]));
  }, 60000);

  it('Master exporta para CSV uma fatura carregada no Financeiro', async () => {
    await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, data_vencimento, descricao, status)
      SELECT 1, id, 4999, '2099-12-10', 'Mensalidade CSV', 'Pendente' FROM PlanosSaaS WHERE nome = 'Basic'`);
    await openMasterPage();
    await page.goto(origin + '/master/financeiro');
    await page.getByText('Arena A', { exact: true }).first().waitFor();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Exportar', exact: true }).click(),
    ]);
    const csv = await fs.readFile(await download.path(), 'utf8');
    expect(download.suggestedFilename()).toBe('faturas.csv');
    expect(csv).toContain('"Arena";"Fatura";"Vencimento";"Valor";"Status"');
    expect(csv).toMatch(/"Arena A".*"49\.99".*"Pendente"/);
  }, 60000);
});

describe('rodada de acesso e comunicados do Master', () => {
  async function staffContext(actor) {
    const staff = await browser.newContext();
    await restrictToOrigin(staff);
    const session = await staff.request.post(origin + '/api/auth/login', {
      data: { email: `u${actor}@example.test`, senha: fixture.PASSWORD },
    });
    expect(session.ok()).toBe(true);
    return staff;
  }

  it('Master entra pela tela dedicada e sai do painel', async () => {
    context = await browser.newContext();
    await restrictToOrigin(context);
    page = await context.newPage();
    await page.goto(origin + '/master-login');
    await page.getByPlaceholder('master@courtmanager.com').fill('u5@example.test');
    await page.getByPlaceholder('••••••••').fill(fixture.PASSWORD);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/master/dashboard');
    await page.getByRole('region', { name: 'Panorama da rede' }).waitFor();
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    await page.waitForURL('**/master-login');
    expect((await context.request.get(origin + '/api/auth/me')).status()).toBe(401);
  }, 60000);

  it('Master ativa a manutenção, painel da arena é suspenso e volta após desativação', async () => {
    await openMasterPage();
    const staff = await staffContext(fixture.actors.admin);
    try {
      await page.goto(origin + '/master/configuracoes');
      const configNav = page.getByRole('navigation', { name: 'Seções de configuração' });
      await configNav.getByRole('button', { name: 'Manutenção', exact: true }).click();
      const section = page.locator('.config-section.active');
      const toggle = section.locator('label.toggle');
      await toggle.click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type="password"]').fill(fixture.PASSWORD);
      const [activated] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/saas/configuracoes') && res.request().method() === 'PUT'),
        dialog.getByRole('button', { name: 'Ativar agora', exact: true }).click(),
      ]);
      expect(activated.ok()).toBe(true);
      const tenant = await staff.newPage();
      await tenant.goto(origin + '/admin/dashboard');
      await tenant.getByRole('heading', { name: 'Modo Manutenção', exact: true }).waitFor();
      await page.bringToFront();
      const [deactivated] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/saas/configuracoes') && res.request().method() === 'PUT'),
        toggle.click(),
      ]);
      expect(deactivated.ok()).toBe(true);
      await tenant.bringToFront();
      await tenant.getByRole('button', { name: 'Tentar Novamente', exact: true }).click();
      await tenant.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    } finally {
      await staff.close();
      await db.runAsync("UPDATE ConfiguracoesSaaS SET valor = '0' WHERE chave = 'manutencao_ativa'");
    }
  }, 60000);

  it('Master publica alerta para uma arena, confirma destinatário no painel e remove a mensagem', async () => {
    await openMasterPage();
    await page.goto(origin + '/master/comunicacao');
    const message = 'Aviso direcionado para a Arena A';
    await page.getByLabel('Arena de destino').selectOption('1');
    await page.getByRole('button', { name: 'Alerta no sistema', exact: true }).click();
    await page.getByPlaceholder('Digite a mensagem que a arena verá...').fill(message);
    const [created] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/saas/comunicados') && res.request().method() === 'POST'),
      page.getByRole('button', { name: 'Enviar agora', exact: true }).click(),
    ]);
    expect(created.ok()).toBe(true);
    const recipient = await staffContext(fixture.actors.admin);
    const other = await staffContext(fixture.actors.otherAdmin);
    try {
      const tenant = await recipient.newPage();
      await tenant.goto(origin + '/admin/dashboard');
      await tenant.getByRole('button', { name: 'Notificações', exact: true }).click();
      await tenant.getByRole('paragraph').filter({ hasText: message }).waitFor();
      const foreign = await other.request.get(origin + '/api/auth/comunicados/ativos');
      expect(foreign.ok()).toBe(true);
      expect(await foreign.json()).not.toEqual(expect.arrayContaining([expect.objectContaining({ message })]));
      await page.bringToFront();
      await page.getByRole('button', { name: `Remover comunicado: ${message}` }).click();
      const [removed] = await Promise.all([
        page.waitForResponse(res => res.url().includes('/api/saas/comunicados/') && res.request().method() === 'DELETE'),
        page.getByRole('button', { name: 'Remover agora', exact: true }).click(),
      ]);
      expect(removed.ok()).toBe(true);
      const after = await recipient.request.get(origin + '/api/auth/comunicados/ativos');
      expect(after.ok()).toBe(true);
      expect(await after.json()).not.toEqual(expect.arrayContaining([expect.objectContaining({ message })]));
    } finally {
      await other.close();
      await recipient.close();
    }
  }, 60000);
});

describe('cenários locais restantes do Master', () => {
  it('Master exclui arena de teste e a retira da lista sem apagar o histórico', async () => {
    await openMasterPage();
    await page.goto(origin + '/master/arenas');
    const arena = page.getByRole('row').filter({ hasText: 'Arena B' });
    await arena.getByRole('button', { name: 'Excluir', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type="password"]').fill(fixture.PASSWORD);
    const [deleted] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/saas/arenas/2') && res.request().method() === 'DELETE'),
      dialog.getByRole('button', { name: 'Excluir', exact: true }).click(),
    ]);
    expect(deleted.ok()).toBe(true);
    await arena.waitFor({ state: 'hidden' });
    expect(await db.getAsync('SELECT status FROM Arenas WHERE id = 2')).toEqual({ status: -1 });
    expect(await db.getAsync('SELECT COUNT(*) AS total FROM Reservas WHERE tenant_id = 2')).toEqual({ total: 1 });
    expect((await context.request.get(origin + '/api/public/tenant/arena-b')).status()).toBe(404);
  }, 60000);
});

describe.runIf(runExpandedMatrix)('matriz ampliada do Master', () => {
  it('Master abre a confirmação de bloqueio pelo teclado e devolve o foco ao fechar', async () => {
    await openMasterPage();
    await page.goto(origin + '/master/arenas');
    const opener = page.getByRole('row').filter({ hasText: 'Arena A' }).getByTitle('Bloquear', { exact: true });
    await opener.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Bloquear arena?' });
    const passwordInput = dialog.locator('input[type=password]');
    await passwordInput.waitFor();
    await expect.poll(() => passwordInput.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);

    await opener.press('Enter');
    const password = dialog.getByLabel('Confirme com sua senha master', { exact: true });
    await expect.poll(() => password.evaluate(node => node === document.activeElement)).toBe(true);
    const close = dialog.getByRole('button', { name: 'Fechar', exact: true });
    const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
    await close.focus();
    await page.keyboard.press('Shift+Tab');
    expect(await cancel.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Tab');
    expect(await close.evaluate(node => node === document.activeElement)).toBe(true);
    await password.focus();
    await page.keyboard.press('Tab');
    const show = dialog.getByRole('button', { name: 'Mostrar senha' });
    expect(await show.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    expect(await password.getAttribute('type')).toBe('text');
    await dialog.getByRole('button', { name: 'Ocultar senha' }).press('Enter');
    expect(await password.getAttribute('type')).toBe('password');

    await page.mouse.click(8, 8);
    await dialog.waitFor({ state: 'hidden' });
    expect(await opener.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await db.getAsync('SELECT status FROM Arenas WHERE id=1')).toEqual({ status: 1 });
  }, 60000);

  it('Master recupera a consulta de acessos após falha e mantém o usuário correto', async () => {
    await openMasterPage();
    await db.runAsync(
      'INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, detalhes, ip) VALUES (?, ?, ?, ?, ?)',
      [1, 6, 'Acesso de teste do gestor', 'Arena A', '192.0.2.6'],
    );
    await page.route('**/api/saas/usuarios/6/acessos', route =>
      route.fulfill({ status: 503, json: { error: 'Indisponível para teste' } }), { times: 1 });
    await page.goto(origin + '/master/usuarios');
    await page.getByRole('row').filter({ hasText: 'u6@example.test' }).getByRole('button', { name: 'Consultar acessos' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Não foi possível carregar os acessos.').waitFor();
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/usuarios/6/acessos')),
      dialog.getByRole('button', { name: 'Tentar novamente' }).click(),
    ]);
    expect(response.status()).toBe(200);
    await dialog.getByText('Acesso de teste do gestor').waitFor();
    expect(await dialog.getByText('u6@example.test').count()).toBe(1);
  }, 60000);

  it('QA-14 Master dispara recuperação, revoga a sessão e o link é de uso único', async () => {
    await openMasterPage();
    const target = await browser.newContext();
    const visitorContext = await browser.newContext();
    try {
      await restrictToOrigin(visitorContext);
      const email = 'u6@example.test';
      const authUrl = origin + '/api/auth';
      const login = (scope, senha) => scope.request.post(authUrl + '/login', { data: { email, senha } });
      expect((await login(target, fixture.PASSWORD)).ok()).toBe(true);
      expect((await target.request.get(authUrl + '/me')).ok()).toBe(true);
      sendEmail.mockClear();
      await page.goto(origin + '/master/usuarios');
      await page.getByRole('row').filter({ hasText: email }).getByTitle('Resetar senha').click();
      const [issued] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/usuarios/6/reset-senha')),
        page.getByRole('button', { name: 'Enviar link por e-mail' }).click(),
      ]);
      expect(issued.ok()).toBe(true);
      expect(await issued.json()).toMatchObject({ sessoes_revogadas: true, email_enviado: true });
      expect((await target.request.get(authUrl + '/me')).status()).toBe(401);
      const [recipient, subject, body] = sendEmail.mock.lastCall;
      expect([recipient, subject]).toEqual([email, 'Redefinir senha']);
      const link = new URL(body.match(/https?:\/\/[^\s<>]+/)[0]);
      expect(link.origin).toBe(origin);
      expect(link.pathname).toBe('/redefinir-senha');
      const visitor = await visitorContext.newPage();
      const password = 'NovaFixtureEquipe#2026';
      expect(await resetInBrowser(visitor, link.href, password)).toBe(200);
      await visitor.getByRole('heading', { name: 'Senha alterada!' }).waitFor();
      expect(await resetInBrowser(visitor, link.href, password)).toBe(400);
      expect((await login(target, fixture.PASSWORD)).status()).toBe(401);
      expect((await login(target, password)).ok()).toBe(true);
      expect((await target.request.get(authUrl + '/me')).ok()).toBe(true);
    } finally {
      await visitorContext.close();
      await target.close();
    }
  }, 60000);

  it('QA-17 Master desativa e reativa colaborador sem recuperar a sessão anterior', async () => {
    await openMasterPage();
    const staff = await browser.newContext();
    try {
      await restrictToOrigin(staff);
      const email = 'u7@example.test';
      const authUrl = origin + '/api/auth';
      const login = () => staff.request.post(authUrl + '/login', { data: { email, senha: fixture.PASSWORD } });
      expect((await login()).ok()).toBe(true);
      const staffPage = await staff.newPage();
      await staffPage.goto(origin + '/admin/reservas');
      await staffPage.getByRole('button', { name: 'Nova reserva', exact: true }).waitFor();
      await page.goto(origin + '/master/usuarios');
      const row = page.getByRole('row').filter({ hasText: email });
      for (const [control, confirm, active] of [['Desativar', 'Desativar', 0], ['Ativar', 'Reativar', 1]]) {
        await row.getByTitle(control, { exact: true }).click();
        const [changed] = await Promise.all([
          page.waitForResponse(res => res.url().includes('/api/saas/usuarios/7/') && res.request().method() === 'PATCH'),
          page.getByRole('dialog').getByRole('button', { name: confirm, exact: true }).click(),
        ]);
        expect(changed.ok()).toBe(true);
        expect(await changed.json()).toMatchObject({ ativo: active });
        expect((await staff.request.get(authUrl + '/me')).status()).toBe(401);
        if (!active) {
          await staffPage.reload();
          await staffPage.waitForURL('**/login');
        }
      }
      expect((await login()).ok()).toBe(true);
      expect((await staff.request.get(authUrl + '/me')).ok()).toBe(true);
    } finally {
      await staff.close();
    }
  }, 60000);

  it.each([
    { ativo: true, dias: 0, efetivos: 0 },
    { ativo: true, dias: 21, efetivos: 21 },
    { ativo: false, dias: 21, efetivos: 0 },
    { ativo: true, dias: 14, efetivos: 14 },
  ])('QA-18 vitrine, checkout e cadastro respeitam trial ativo=$ativo e duração $dias', async caso => {
    const keys = ['trial_ativo', 'dias_trial'];
    const original = await db.allAsync('SELECT chave, valor FROM ConfiguracoesSaaS WHERE chave IN (?,?)', keys);
    const trial = caso.efetivos > 0;
    context = await browser.newContext();
    await restrictToOrigin(context);
    page = await context.newPage();
    try {
      await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES('trial_ativo',?),('dias_trial',?)",
        [caso.ativo ? '1' : '0', String(caso.dias)]);
      await page.goto(origin + '/');
      if (trial) {
        await page.getByRole('button', { name: `Testar ${caso.efetivos} dias grátis`, exact: true }).click();
      } else {
        await page.getByText('O primeiro pagamento libera o acesso.', { exact: true }).waitFor();
        expect(await page.getByText(/grátis|gratuitos/).count()).toBe(0);
        await page.getByRole('button', { name: 'Criar conta', exact: true }).first().click();
      }
      await page.waitForURL('**/cadastro');
      const submit = page.getByRole('button', { name: trial ? 'Criar conta e começar grátis' : 'Criar conta e ir para o pagamento' });
      await submit.waitFor();
      if (trial) {
        await page.getByText(`${caso.efetivos} dias gratuitos — sem cartão de crédito`, { exact: true }).waitFor();
      } else {
        await page.getByText('O primeiro pagamento libera o acesso.', { exact: true }).waitFor();
        expect(await page.getByText(/grátis|gratuitos/).count()).toBe(0);
      }
      const checkoutEvidence = evidencePath(`qa-18-checkout-${caso.ativo ? caso.dias : 'trial-desligado'}.png`);
      if (checkoutEvidence) await page.screenshot({ path: checkoutEvidence });

      const arena = { name: 'Arena Trial QA', email: `qa18-${caso.ativo}-${caso.dias}@example.test`, password: fixture.PASSWORD };
      await fillCheckout(page, arena);
      const [registration] = await Promise.all([
        page.waitForResponse(response => postResponse(response, '/api/auth/register')),
        submit.click(),
      ]);
      expect(registration.status()).toBe(201);
      expect(registration.request().postDataJSON().trial_dias_confirmados).toBe(caso.efetivos);
      await page.waitForURL(trial ? '**/admin/dashboard' : '**/admin/assinatura');
      const cadastro = await db.getAsync('SELECT id, status, trial_expira_em FROM Arenas WHERE email=?', [arena.email]);
      const hoje = require('../src/utils/dateUtils').getTodayString();
      const { adicionarDias } = require('../src/services/saasCalendarService');
      expect(cadastro).toMatchObject({ status: trial ? 1 : 0, trial_expira_em: trial ? adicionarDias(hoje, caso.efetivos) : null });
      const faturas = await db.allAsync('SELECT id, status FROM FaturasSaaS WHERE tenant_id=?', [cadastro.id]);
      if (trial) {
        expect(faturas).toEqual([]);
        await page.getByRole('link', { name: 'Reservas', exact: true }).click();
        await page.waitForURL('**/admin/reservas');
      } else {
        expect(faturas).toEqual([{ id: expect.any(Number), status: 'Pendente' }]);
      }
      if (caso.ativo && caso.dias === 0) {
        await db.runAsync("UPDATE ConfiguracoesSaaS SET valor='' WHERE chave='mp_master_access_token'");
        await page.getByRole('button', { name: 'Pagar Fatura com Pix' }).click();
        await page.getByAltText('QR Code Pix').waitFor();
        const csrf = (await context.cookies()).find(cookie => cookie.name === 'cm_csrf');
        const settled = await context.request.post(origin + '/api/tenant/assinatura/faturas/' + faturas[0].id + '/simular-pagamento', {
          headers: { 'x-csrf-token': csrf.value },
        });
        expect(settled.ok()).toBe(true);
        await page.goto(origin + '/admin/reservas');
        await page.waitForURL('**/admin/reservas');
        expect(await db.getAsync('SELECT status FROM Arenas WHERE id=?', [cadastro.id])).toEqual({ status: 1 });
      }
    } finally {
      await db.runAsync('DELETE FROM ConfiguracoesSaaS WHERE chave IN (?,?)', keys);
      for (const entry of original) {
        await db.runAsync('INSERT INTO ConfiguracoesSaaS(chave,valor) VALUES(?,?)', [entry.chave, entry.valor]);
      }
    }
  }, 90000);

  it('QA-18 bloqueia o cadastro com oferta desatualizada e pede nova confirmação sem perder o formulário', async () => {
    const keys = ['trial_ativo', 'dias_trial'];
    const original = await db.allAsync('SELECT chave, valor FROM ConfiguracoesSaaS WHERE chave IN (?,?)', keys);
    const arena = { name: 'Arena Oferta Atualizada', email: 'qa18-oferta-atualizada@example.test', password: fixture.PASSWORD };
    context = await browser.newContext();
    await restrictToOrigin(context);
    page = await context.newPage();
    try {
      await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES('trial_ativo','1'),('dias_trial','21')");
      await page.goto(origin + '/cadastro');
      await page.getByText('21 dias gratuitos — sem cartão de crédito', { exact: true }).waitFor();
      await fillCheckout(page, arena);
      await db.runAsync("UPDATE ConfiguracoesSaaS SET valor='0' WHERE chave='trial_ativo'");
      const contas = async () => db.getAsync(`SELECT (SELECT COUNT(*) FROM Arenas) AS arenas,
        (SELECT COUNT(*) FROM Usuarios) AS usuarios, (SELECT COUNT(*) FROM FaturasSaaS) AS faturas`);
      const before = await contas();
      const [stale] = await Promise.all([
        page.waitForResponse(response => postResponse(response, '/api/auth/register')),
        page.getByRole('button', { name: 'Criar conta e começar grátis' }).click(),
      ]);
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'SIGNUP_TRIAL_CHANGED', trial_dias: 0 });
      await page.getByRole('alert').getByText(/A oferta mudou/).waitFor();
      expect(await contas()).toEqual(before);
      expect(await page.getByPlaceholder('Ex: Arena Beach Prime').inputValue()).toBe(arena.name);
      expect(await page.getByText(/21 dias gratuitos/).count()).toBe(0);
      const confirmUpdated = page.getByRole('button', { name: 'Criar conta e ir para o pagamento' });
      await confirmUpdated.scrollIntoViewIfNeeded();
      const updatedOfferEvidence = evidencePath('qa-18-oferta-alterada.png');
      if (updatedOfferEvidence) await page.screenshot({ path: updatedOfferEvidence });
      await confirmUpdated.click();
      await page.waitForURL('**/admin/assinatura');
      expect(await contas()).toEqual({ arenas: before.arenas + 1, usuarios: before.usuarios + 1, faturas: before.faturas + 1 });
    } finally {
      await db.runAsync('DELETE FROM ConfiguracoesSaaS WHERE chave IN (?,?)', keys);
      for (const entry of original) {
        await db.runAsync('INSERT INTO ConfiguracoesSaaS(chave,valor) VALUES(?,?)', [entry.chave, entry.valor]);
      }
    }
  }, 90000);

  it('QA-18 vitrine e checkout recuperam a oferta depois de um HTTP 503', async () => {
    context = await browser.newContext();
    await restrictToOrigin(context);
    page = await context.newPage();
    let falhar = true;
    await page.route('**/api/auth/cadastro-comercial', route => falhar
      ? route.fulfill({ status: 503, json: { error: 'Indisponível no teste' } })
      : route.fulfill({ json: { habilitado: true, trial_dias: 21, termos_url: null, privacidade_url: null } }));
    for (const path of ['/', '/cadastro']) {
      falhar = true;
      await page.goto(origin + path);
      await page.getByRole('alert').waitFor();
      expect(await page.getByText(/grátis|gratuitos/).count()).toBe(0);
      falhar = false;
      await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
      if (path === '/') await page.getByRole('button', { name: 'Testar 21 dias grátis' }).waitFor();
      else await page.getByText('21 dias gratuitos — sem cartão de crédito', { exact: true }).waitFor();
    }
  }, 90000);

});

describe.runIf(runExpandedMatrix)('matriz ampliada de lacunas do Master', () => {
  const detailPath = '/master/arena-detalhe';

  function atualizarLinkDetalhe(query) {
    return page.evaluate(url => {
      history.replaceState(history.state, '', url);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }, detailPath + query);
  }

  it.each([
    ['ID inexistente', '?id=999999', 'Arena não encontrada'],
    ['ID ausente', '', 'Link de arena inválido'],
    ['ID vazio', '?id=', 'Link de arena inválido'],
    ['ID malformado', '?id=abc', 'Link de arena inválido'],
    ['ID ambíguo', '?id=1&id=2', 'Link de arena inválido'],
  ])('LAC-04 detalhe de arena com %s permite voltar à lista', async (_, query, title) => {
    await openMasterPage();
    const consultas = [];
    page.on('request', item => {
      if (/^\/api\/saas\/(arenas\/|planos$)/.test(new URL(item.url()).pathname)) consultas.push(item.url());
    });
    await page.goto(origin + detailPath + query);
    await page.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 5000 });
    expect(await page.getByText('Carregando detalhes da arena...', { exact: true }).isVisible()).toBe(false);
    if (title === 'Link de arena inválido') expect(consultas).toEqual([]);
    await page.getByRole('button', { name: 'Voltar para arenas', exact: true }).click();
    await page.waitForURL('**/master/arenas');
    await page.getByText('Arena A', { exact: true }).first().waitFor();
  }, 60000);

  it('LAC-04 abre dados, faturas e abas com ID válido e limpa a arena ao mudar para link inválido', async () => {
    const fatura = await db.runAsync(`INSERT INTO FaturasSaaS (tenant_id, plano_id, valor, data_vencimento, status)
      SELECT 1, id, 4999, '2099-12-10', 'Pendente' FROM PlanosSaaS WHERE nome='Basic'`);
    await openMasterPage();
    await page.goto(origin + detailPath + '?id=1');
    const arenaA = page.getByRole('heading', { name: 'Arena A', exact: true });
    await arenaA.waitFor();
    await page.getByRole('button', { name: 'Financeiro', exact: true }).click();
    await page.getByRole('heading', { name: 'Histórico de faturamento' }).waitFor();
    const linha = page.getByRole('row').filter({ hasText: '#' + fatura.lastID });
    await linha.getByText('Pendente', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Usuários da arena', exact: true }).click();
    await page.getByText('u1@example.test', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Logs de auditoria', exact: true }).click();
    await page.getByRole('button', { name: 'Dados cadastrais', exact: true }).click();
    await page.getByRole('button', { name: 'Editar', exact: true }).waitFor();
    await atualizarLinkDetalhe('');
    await page.getByRole('heading', { name: 'Link de arena inválido' }).waitFor();
    expect(await arenaA.count()).toBe(0);
    expect(await linha.count()).toBe(0);
    await atualizarLinkDetalhe('?id=2');
    await page.getByRole('heading', { name: 'Arena B', exact: true }).waitFor();
    expect(await arenaA.count()).toBe(0);
  }, 60000);

  it.each(['conexão', 'HTTP 503', 'faturas'])('LAC-04 permite tentar novamente depois de falha de %s', async tipo => {
    await openMasterPage();
    let indisponivel = true;
    await page.route(`**/api/saas/arenas/1${tipo === 'faturas' ? '/faturas' : ''}`, route => {
      if (!indisponivel) return route.continue();
      if (tipo === 'conexão') return route.abort('failed');
      return route.fulfill({ status: 503, json: { error: 'Indisponível no teste' } });
    });
    await page.goto(origin + detailPath + '?id=1');
    await page.getByRole('heading', { name: 'Não foi possível carregar os detalhes da arena' }).waitFor();
    expect(await page.getByText('Carregando detalhes da arena...', { exact: true }).isVisible()).toBe(false);
    indisponivel = false;
    await page.getByRole('button', { name: 'Tentar novamente' }).click();
    await page.getByRole('heading', { name: 'Arena A', exact: true }).waitFor();
    if (tipo === 'faturas') {
      await page.getByRole('button', { name: 'Financeiro', exact: true }).click();
      await page.getByText('Sem faturas registradas.', { exact: true }).waitFor();
    }
  }, 60000);

  it('LAC-04 ignora a resposta atrasada de uma arena depois da troca de ID', async () => {
    await openMasterPage();
    let liberar;
    const pausa = new Promise(resolve => { liberar = resolve; });
    let finalizar;
    const finalizado = new Promise(resolve => { finalizar = resolve; });
    await page.route('**/api/saas/arenas/1', async route => {
      await pausa;
      try {
        await route.fulfill({ json: { id: 1, nome: 'Arena atrasada' } });
      } catch {
        // A navegação pode cancelar a consulta antes que a resposta atrasada seja entregue.
      } finally {
        finalizar();
      }
    });
    try {
      const solicitacao = page.waitForRequest(item => item.url().endsWith('/api/saas/arenas/1'));
      await page.goto(origin + detailPath + '?id=1');
      await solicitacao;
      await page.getByText('Carregando detalhes da arena...', { exact: true }).waitFor();
      await atualizarLinkDetalhe('?id=2');
      await page.getByRole('heading', { name: 'Arena B', exact: true }).waitFor();
      liberar();
      await finalizado;
      expect(await page.getByRole('heading', { name: 'Arena atrasada' }).count()).toBe(0);
      expect(await page.getByRole('heading', { name: 'Arena B', exact: true }).isVisible()).toBe(true);
    } finally {
      liberar();
    }
  }, 60000);

  it('LAC-06 Master filtra registros por arena e vê a sessão válida da equipe', async () => {
    const event = 'Evento sintético LAC-06';
    const staff = await browser.newContext();
    await db.runAsync("UPDATE Arenas SET nome='Árena A' WHERE id=1");
    await db.runAsync("INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes) VALUES(1,1,?,'Detalhe sintético da arena A'),(2,4,?,'Detalhe sintético da arena B')", [event, event]);
    try {
      await openMasterPage();
      const login = await staff.request.post(origin + '/api/auth/login', {
        data: { email: 'u1@example.test', senha: fixture.PASSWORD },
      });
      expect(login.ok()).toBe(true);
      await page.goto(origin + '/master/auditoria');
      const arenaFilter = page.getByRole('combobox').filter({ has: page.locator('option[value="Árena A"]') });
      await expect.poll(() => arenaFilter.locator('option').allTextContents())
        .toEqual(['Todas as arenas', 'Árena A', 'Arena B']);
      await arenaFilter.selectOption('Árena A');
      const search = page.getByPlaceholder('Buscar pelo nome da arena...');
      const items = page.getByRole('listitem');
      await items.filter({ hasText: 'Detalhe sintético da arena A' }).waitFor();
      expect(await items.filter({ hasText: 'Detalhe sintético da arena B' }).count()).toBe(0);
      await items.filter({ hasText: 'usuário(s) com sessão válida' }).filter({ hasText: 'Árena A' }).waitFor();
      await search.fill('Nenhum resultado LAC-06');
      await page.getByText('Nenhum log encontrado para esta arena.', { exact: true }).waitFor();
    } finally {
      await staff.close();
      await db.runAsync('DELETE FROM LogsAuditoria WHERE evento=?', [event]);
    }
  }, 60000);
});

describe.runIf(runExpandedMatrix)('matriz ampliada de frentes do site', () => {
  it('LOC-01 contato Empresa e links legais usam os destinos esperados', async () => {
    const legalOrigin = 'https://arenix.example.test';
    vi.stubEnv('VITE_TERMS_OF_USE_URL', legalOrigin + '/termos-de-teste');
    vi.stubEnv('VITE_PRIVACY_POLICY_URL', legalOrigin + '/privacidade-de-teste');
    context = await browser.newContext();
    await restrictToOrigin(context);
    await context.addInitScript(() => {
      window.__openedForQa = [];
      window.open = url => { window.__openedForQa.push(String(url)); return null; };
    });
    page = await context.newPage();
    try {
      await page.goto(origin);
      await page.getByRole('button', { name: 'Falar com vendas', exact: true }).first().click();
      const [contact] = await page.evaluate(() => window.__openedForQa);
      expect(new URL(contact).hostname).toBe('wa.me');
      expect(new URL(contact).searchParams.get('text')).toContain('Enterprise');
      await page.goto(origin + '/cadastro?plano=2&ciclo=mensal');
      const legal = [
        ['Termos de Uso', '/termos-de-teste'],
        ['Política de Privacidade', '/privacidade-de-teste'],
      ];
      for (const [label, target] of legal) {
        const link = page.getByRole('link', { name: label, exact: true });
        expect(await link.getAttribute('href')).toBe(legalOrigin + target);
      }
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv('FRONTEND_URL', origin);
    }
  }, 60000);
});

afterEach(async ({ task }) => {
  try {
    await captureScenario(page, task, 'master');
  } finally {
    await context?.close();
    context = undefined;
  }
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await browser?.close();
  await vite?.close();
  if (server?.listening) await new Promise((resolve,reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
  await fixture.close();
},30000);

function restrictToOrigin(browserContext) {
  return browserContext.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
}

function inviteLink(email) {
  const [recipient, subject, message] = sendEmail.mock.lastCall;
  expect(recipient).toBe(email);
  expect(subject).toBe('Ative seu acesso');
  const link = new URL(message.match(/https?:\/\/[^\s<>]+/)?.[0]);
  expect(link.origin).toBe(origin);
  expect(link.pathname).toBe('/redefinir-senha');
  expect(link.searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return link.href;
}

async function resetInBrowser(visitor, url, password) {
  await visitor.goto(url);
  const fields = visitor.getByPlaceholder('••••••••');
  await fields.nth(0).fill(password);
  await fields.nth(1).fill(password);
  const [response] = await Promise.all([
    visitor.waitForResponse(r => r.url() === `${origin}/api/auth/reset-password` && r.request().method() === 'POST'),
    visitor.getByRole('button', { name: 'Alterar Senha' }).click(),
  ]);
  return response.status();
}

async function openArenaForInvitation(email) {
  await openMasterPage();
  const csrf = (await context.cookies(origin)).find(cookie => cookie.name === 'cm_csrf')?.value;
  const created = await context.request.post(`${origin}/api/saas/arenas`, {
    headers: { 'x-csrf-token': csrf }, data: { nome: 'Arena de convite QA', email, plano_id: 1 },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const originalLink = inviteLink(email);
  await page.goto(`${origin}/master/arena-detalhe?id=${id}`);
  const card = page.getByRole('region', { name: 'Ativação do responsável', exact: true });
  await card.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  return { id, originalLink, card, resendUrl: `${origin}/api/saas/arenas/${id}/convite/reenvio` };
}

it('CONVITE Master preserva um cartão da falha à ativação com o link mais recente', async () => {
  const email = 'convite-aceite@example.test';
  const { id, originalLink, card, resendUrl } = await openArenaForInvitation(email);
  const requests = [];
  const duplicateKeys = [];
  page.on('request', req => {
    if (req.url() === resendUrl && req.method() === 'POST') requests.push(req.method());
  });
  page.on('console', message => {
    if (/same key|unique.*key/i.test(message.text())) duplicateKeys.push(message.text());
  });
  const assertCards = async () => {
    expect(await card.count()).toBe(1);
    expect(await page.getByRole('heading', { name: 'Encerramento da arena', exact: true }).count()).toBe(1);
  };
  const resend = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === resendUrl && res.request().method() === 'POST'),
      card.getByRole('button', { name: 'Reenviar convite', exact: true }).click(),
    ]);
    return response;
  };
  const capture = async name => {
    const file = evidencePath(name);
    if (file) await page.screenshot({ path: file, animations: 'disabled' });
  };
  await assertCards();
  sendEmail.mockResolvedValueOnce(false);
  const failed = await resend();
  expect(failed.status()).toBe(503);
  await card.getByRole('alert').getByText('Falha no envio do convite. Tente novamente.').waitFor();
  await card.getByText('Falha no envio', { exact: true }).waitFor();
  expect(await card.getByText('Aceito pelo serviço de e-mail', { exact: true }).count()).toBe(0);
  await assertCards();
  await capture('convite-falha.png');

  let started;
  let resolveDelivery;
  const deliveryStarted = new Promise(resolve => { started = resolve; });
  const delivery = new Promise(resolve => { resolveDelivery = resolve; });
  sendEmail.mockImplementationOnce(() => { started(); return delivery; });
  const sending = resend();
  try {
    await Promise.race([deliveryStarted, sending.then(response => {
      throw new Error(`O reenvio terminou antes da entrega simulada com HTTP ${response.status()}.`);
    })]);
    const button = card.getByRole('button', { name: 'Enviando…' });
    await button.waitFor();
    expect(await button.isDisabled()).toBe(true);
    expect(requests).toHaveLength(2);
  } finally { resolveDelivery(true); }
  const accepted = await sending;
  expect(accepted.status()).toBe(200);
  await card.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  expect(await card.getByText('Falha no envio', { exact: true }).count()).toBe(0);
  expect(await card.getByRole('alert').count()).toBe(0);
  expect(requests).toHaveLength(2);
  await assertCards();
  await capture('convite-aceito.png');
  const newestLink = inviteLink(email);
  await page.reload();
  await card.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  await assertCards();

  const visitorContext = await browser.newContext();
  try {
    await restrictToOrigin(visitorContext);
    const visitor = await visitorContext.newPage();
    const password = 'SenhaFixtureConviteMaster#2026';
    expect(await resetInBrowser(visitor, originalLink, password)).toBe(400);
    expect(await resetInBrowser(visitor, newestLink, password)).toBe(200);
    await visitor.getByRole('link', { name: 'Ir para o login' }).click();
    await visitor.getByPlaceholder('seu@email.com').fill(email);
    await visitor.getByPlaceholder('••••••••').fill(password);
    const [login] = await Promise.all([
      visitor.waitForResponse(response => response.url() === `${origin}/api/auth/login` && response.request().method() === 'POST'),
      visitor.getByRole('button', { name: 'Entrar', exact: true }).click(),
    ]);
    expect(await login.json()).toMatchObject({ usuario: { perfil: 'Administrador', tenant_id: id } });
    expect(login.status()).toBe(200);
    await visitor.waitForURL('**/admin/dashboard');
  } finally { await visitorContext.close(); }

  await page.reload();
  await card.getByText('Conta ativada', { exact: true }).waitFor();
  await assertCards();
  expect(await card.getByRole('button', { name: 'Reenviar convite' }).count()).toBe(0);
  expect(await db.getAsync('SELECT COUNT(*) AS total FROM Usuarios WHERE tenant_id=?', [id])).toEqual({ total: 1 });
  expect(await db.getAsync('SELECT COUNT(*) AS total FROM Arenas WHERE email=?', [email])).toEqual({ total: 1 });
  expect(duplicateKeys).toEqual([]);
  await capture('convite-ativado.png');
}, 120000);

it('CONVITE Master distingue envio incerto e consulta a API quando a resposta do reenvio se perde', async () => {
  const email = 'convite-incerto-qa@example.test';
  const { card, resendUrl } = await openArenaForInvitation(email);
  sendEmail.mockResolvedValueOnce('incerto');
  const [uncertain] = await Promise.all([
    page.waitForResponse(res => res.url() === resendUrl && res.request().method() === 'POST'),
    card.getByRole('button', { name: 'Reenviar convite' }).click(),
  ]);
  expect(uncertain.status()).toBe(503);
  await card.getByText('Envio sem confirmação', { exact: true }).waitFor();
  await card.getByRole('alert').getByText(/Confira com o responsável/).waitFor();
  expect(await card.getByText('Falha no envio', { exact: true }).count()).toBe(0);
  expect(await card.count()).toBe(1);

  const previousMailCount = sendEmail.mock.calls.length;
  let posts = 0;
  page.on('request', req => {
    if (req.url() === resendUrl && req.method() === 'POST') posts++;
  });
  await page.route(resendUrl, async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    await route.abort('connectionreset');
  }, { times: 1 });
  await card.getByRole('button', { name: 'Reenviar convite' }).click();
  await card.getByRole('alert').getByText(/Não foi possível confirmar o envio/).waitFor();
  await card.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  expect(await card.count()).toBe(1);
  expect(posts).toBe(1);
  expect(sendEmail.mock.calls.length - previousMailCount).toBe(1);
  const capture = evidencePath('convite-resposta-perdida.png');
  if (capture) await page.screenshot({ path: capture, animations: 'disabled' });
}, 60000);

it('valida cadastro, edição, pagamento, comunicação, recuperação e ativação do responsável no navegador real', async () => {
  await openMasterPage();
  const output = path.resolve(process.env.MASTER_BROWSER_ARTIFACTS_DIR || path.join(__dirname,'../../artifacts/master-final'));
  await fs.mkdir(output,{recursive:true});
  await page.setViewportSize({width:1440,height:1000});
  const errors = [], dialogs = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.accept();});
  const screenshot = async name => {
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished.catch(() => {}))));
    return page.screenshot({path:path.join(output,name+'.png'),fullPage:true,animations:'disabled'});
  };
  await page.goto(origin+'/master/arenas',{waitUntil:'commit'});
  await page.getByRole('button',{name:'Cadastrar arena',exact:true}).click({timeout:60000});
  await page.getByPlaceholder('Ex.: Arena Vôlei Sul').fill('Arena Revisão Visual');
  const arenaEmail = 'visual@example.test';
  await page.getByPlaceholder('contato@arena.com.br').fill(arenaEmail);
  await screenshot('01-cadastro');
  const created = page.waitForResponse(r=>r.url().endsWith('/api/saas/arenas')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Cadastrar arena',exact:true}).last().click();
  const response = await created;
  expect(response.status()).toBe(201);
  const id = (await response.json()).id;
  const originalInvitation = inviteLink(arenaEmail);
  await page.getByRole('button',{name:/Arena Revisão Visual/}).click();
  await page.getByRole('button',{name:'Editar',exact:true}).click();
  await page.locator('input[value="Arena Revisão Visual"]').fill('Arena Revisada');
  const saved = page.waitForResponse(r=>r.url().endsWith('/api/saas/arenas/'+id)&&r.request().method()==='PUT');
  await page.getByRole('button',{name:'Salvar alterações'}).click();
  expect((await saved).status()).toBe(200);
  await page.getByRole('button',{name:'Editar',exact:true}).waitFor();
  const arenaDetailUrl = page.url();
  await screenshot('02-edicao');
  expect((await db.getAsync('SELECT nome,email FROM Arenas WHERE id=?',[id]))).toMatchObject({nome:'Arena Revisada',email:'visual@example.test'});

  await db.runAsync("INSERT INTO FaturasSaaS(tenant_id,plano_id,valor,status,data_vencimento) VALUES (?,1,10000,'Pendente','2099-10-10')",[id]);
  await page.goto(origin+'/master/financeiro');
  await page.getByRole('button',{name:'Ver faturas para pagamento'}).click();
  await page.getByRole('button',{name:'Registrar pagamento',exact:true}).click();
  await screenshot('03-pagamento');
  const paid = page.waitForResponse(r=>r.url().includes('/pagar')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Confirmar pagamento'}).click();
  expect((await paid).status()).toBe(200);
  expect((await db.getAsync('SELECT status FROM FaturasSaaS WHERE tenant_id=?',[id])).status).toBe('Paga');

  await page.goto(origin+'/master/comunicacao');
  await page.getByLabel('Quando enviar').selectOption('later');
  await page.getByPlaceholder('Escreva o comunicado que todas as arenas receberão...').fill('Comunicado de revisão visual');
  await page.getByRole('button',{name:'Agendar envio'}).click();
  await page.getByRole('alert').getByText('Escolha uma data e hora futuras para o envio.').waitFor();
  await screenshot('04-erro-agendamento');
  await page.getByLabel('Data e hora do envio (horário local)').fill('2099-10-10T14:30');
  const scheduled = page.waitForResponse(r=>r.url().endsWith('/api/saas/comunicados')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Agendar envio'}).click();
  expect((await scheduled).status()).toBe(200);
  await page.getByText('Agendado',{exact:true}).waitFor();
  await screenshot('05-comunicado');
  await page.setViewportSize({width:390,height:844});
  const mobileMenu = page.getByRole('button',{name:'Alternar menu'});
  if (await mobileMenu.getAttribute('aria-expanded') === 'true') await mobileMenu.click();
  await screenshot('06-comunicado-mobile');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.setViewportSize({width:1440,height:1000});

  await page.goto(origin+'/master/usuarios');
  await page.getByTitle('Últimos acessos').first().click();
  await page.getByText('Nenhum log de acesso encontrado para este usuário.').waitFor();
  await screenshot('07-acessos');
  await page.keyboard.press('Escape');
  // Modal close is available even when the page does not implement Escape.
  const close = page.getByRole('button',{name:'Fechar',exact:true});
  if (await close.count()) await close.last().click();
  await page.getByTitle('Resetar senha').first().click();
  await page.getByRole('button',{name:'Enviar link por e-mail'}).waitFor();
  await screenshot('08-recuperacao');
  expect(await page.locator('body').innerText()).not.toContain('arena123');

  await page.goto(arenaDetailUrl);
  await page.getByText('Ativação pendente', { exact: true }).waitFor();
  await page.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  const resend = async () => {
    const [result] = await Promise.all([
      page.waitForResponse(r => r.url() === `${origin}/api/saas/arenas/${id}/convite/reenvio` && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Reenviar convite' }).click(),
    ]);
    return result;
  };
  sendEmail.mockResolvedValueOnce(false);
  const failed = await resend();
  expect(failed.status()).toBe(503);
  expect((await failed.json()).ativacao_responsavel.resultado_envio).toBe('falhou');
  await page.getByText('Falha no envio', { exact: true }).waitFor();

  const sent = await resend();
  expect(sent.status()).toBe(200);
  expect(await sent.json()).toMatchObject({ email_enviado: true, ativacao_responsavel: {
    status: 'pendente', resultado_envio: 'aceito', ultimo_envio_em: expect.any(Number), pode_reenviar: true,
  } });
  await page.getByText('Aceito pelo serviço de e-mail', { exact: true }).waitFor();
  await page.getByText(/^Última tentativa em/).waitFor();
  const currentInvitation = inviteLink(arenaEmail);
  expect(currentInvitation === originalInvitation).toBe(false);

  const visitorContext = await browser.newContext();
  try {
    await restrictToOrigin(visitorContext);
    const visitor = await visitorContext.newPage();
    visitor.on('pageerror', error => errors.push(error.message));
    const newPassword = 'NewFixturePassword#2026';
    expect(await resetInBrowser(visitor, originalInvitation, newPassword)).toBe(400);
    await visitor.getByRole('alert').getByText('Código inválido ou expirado.').waitFor();
    expect(await resetInBrowser(visitor, currentInvitation, newPassword)).toBe(200);
    await visitor.getByRole('heading', { name: 'Senha alterada!' }).waitFor();
    await visitor.getByRole('link', { name: 'Ir para o login' }).click();
    await visitor.getByPlaceholder('seu@email.com').fill(arenaEmail);
    await visitor.getByPlaceholder('••••••••').fill(newPassword);
    const [login] = await Promise.all([
      visitor.waitForResponse(r => r.url() === `${origin}/api/auth/login` && r.request().method() === 'POST'),
      visitor.getByRole('button', { name: 'Entrar', exact: true }).click(),
    ]);
    expect(login.status()).toBe(200);
    expect((await login.json()).usuario).toMatchObject({ perfil: 'Administrador', tenant_id: id });
    await visitor.waitForURL('**/admin/dashboard');
  } finally {
    await visitorContext.close();
  }

  await page.reload();
  await page.getByText('Conta ativada', { exact: true }).waitFor();
  expect(await page.getByRole('button', { name: 'Reenviar convite' }).count()).toBe(0);
  expect(await db.getAsync('SELECT COUNT(*) AS total FROM Usuarios WHERE tenant_id = ?', [id])).toEqual({ total: 1 });
  expect(errors).toEqual([]);
  const browserName = browserChannel === 'msedge' ? 'Edge' : browserChannel || 'Chromium';
  await fs.writeFile(path.join(output,'browser-report.json'),JSON.stringify({browser:`${browserName} ${watchBrowser ? 'visível' : 'headless'}`,viewports:['1440x1000','390x844'],passed:true,screenshots:8,pageErrors:errors,dialogs,externalTraffic:'blocked',database:':memory:',email:'mocked',invite:{failedResendStatus:503,successfulResendStatus:200,originalLinkStatus:400,activationStatus:200,managerLoginStatus:200}},null,2));
},120000);

async function fillCheckout(visitor, arena) {
  await visitor.getByPlaceholder('Ex: Arena Beach Prime').fill(arena.name);
  await visitor.getByPlaceholder('Ex: Campinas').fill('Campinas');
  await visitor.locator('#arena_quadras').selectOption('2');
  await visitor.getByPlaceholder('Seu nome').fill('Responsável Comercial');
  await visitor.getByPlaceholder('seu@email.com').fill(arena.email);
  await visitor.getByPlaceholder('(11) 99999-9999').fill('11987654321');
  await visitor.getByPlaceholder('Mínimo 8 caracteres').fill(arena.password);
  const offer = visitor.getByRole('radio', { name: 'Basic mensal', exact: true });
  if (!await offer.isChecked()) await offer.click();
  await expect.poll(() => offer.isChecked()).toBe(true);
}

const postResponse = (response, apiPath) =>
  response.url() === `${origin}${apiPath}` && response.request().method() === 'POST';

it('desconto anual no Master atualiza os selos da vitrine e o valor do checkout', async () => {
  const basic = await db.getAsync("SELECT id, valor_mensal, valor_anual FROM PlanosSaaS WHERE nome='Basic'");
  const pro = await db.getAsync("SELECT id, valor_mensal, valor_anual FROM PlanosSaaS WHERE nome='Pro'");
  try {
    await db.runAsync('UPDATE PlanosSaaS SET valor_mensal=5000, valor_anual=4500 WHERE id=?', [basic.id]);
    await db.runAsync('UPDATE PlanosSaaS SET valor_mensal=7999, valor_anual=6999 WHERE id=?', [pro.id]);
    await openMasterPage();
    await page.goto(origin + '/master/financeiro');
    const edit = () => page.locator('.master-plans .master-dark').getByRole('button', { name: 'Editar' }).click();
    const dialog = page.getByRole('dialog');
    const discount = dialog.getByRole('textbox', { name: 'Calcular pelo desconto (%)' });
    const annual = dialog.getByRole('textbox', { name: 'Valor por mês no plano anual (R$)' });
    const apply = () => dialog.getByRole('button', { name: 'Aplicar desconto' }).click();
    const save = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith(`/api/saas/planos/${pro.id}`) && r.request().method() === 'PUT'),
        dialog.getByRole('button', { name: 'Salvar' }).click(),
      ]);
      expect(response.ok()).toBe(true);
      await dialog.waitFor({ state: 'hidden' });
    };
    await edit();
    await discount.fill('100');
    await apply();
    await dialog.getByRole('alert').waitFor();
    expect(await annual.inputValue()).toBe('69,99');
    await discount.fill('20');
    await apply();
    await dialog.getByText(/192,00.*20%/).waitFor();
    const masterCapture = evidencePath('desconto-anual-master.png');
    if (masterCapture) await dialog.screenshot({ path: masterCapture });
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    expect((await db.getAsync('SELECT valor_anual FROM PlanosSaaS WHERE id=?', [pro.id])).valor_anual).toBe(6999);
    await edit();
    await discount.fill('20');
    await apply();
    await save();
    await page.reload();
    await edit();
    expect(await annual.inputValue()).toBe('63,99');
    await dialog.getByRole('textbox', { name: 'Preço mensal (R$)' }).fill('89,99');
    expect(await annual.inputValue()).toBe('63,99');
    await dialog.getByText(/312,00.*28,8%/).waitFor();
    await save();
    expect(await db.getAsync('SELECT valor_mensal, valor_anual FROM PlanosSaaS WHERE id=?', [pro.id]))
      .toEqual({ valor_mensal: 8999, valor_anual: 6399 });

    await page.goto(origin);
    const card = page.locator('.pricing-card').filter({ has: page.getByText('Pro', { exact: true }) });
    await card.getByText(/89,99/).waitFor();
    expect(await page.getByText(/% de economia/).count()).toBe(0);
    const annualSwitch = page.getByRole('button', { name: 'Anual Até 28,8%', exact: true });
    await annualSwitch.click();
    expect(await annualSwitch.getAttribute('aria-pressed')).toBe('true');
    const switchCapture = evidencePath('desconto-anual-seletor.png');
    if (switchCapture) await page.getByRole('group', { name: 'Ciclo de cobrança' }).screenshot({ path: switchCapture });
    await page.getByText('10% de economia', { exact: true }).waitFor();
    await card.getByText('28,8% de economia', { exact: true }).waitFor();
    const landingCapture = evidencePath('desconto-anual-vitrine.png');
    if (landingCapture) await card.locator('..').screenshot({ path: landingCapture });
    await card.getByRole('button', { name: /Criar conta|Começar grátis/ }).click();
    await page.waitForURL(url => url.pathname === '/cadastro' && url.searchParams.get('ciclo') === 'anual');
    const summary = page.getByText(/Pro anual.*767,88/);
    await summary.waitFor();
    const checkoutCapture = evidencePath('desconto-anual-checkout.png');
    if (checkoutCapture) {
      await summary.scrollIntoViewIfNeeded();
      await page.screenshot({ path: checkoutCapture });
    }
  } finally {
    for (const plan of [basic, pro]) {
      await db.runAsync('UPDATE PlanosSaaS SET valor_mensal=?, valor_anual=? WHERE id=?', [plan.valor_mensal, plan.valor_anual, plan.id]);
    }
  }
}, 120000);

it('RT-02 troca manual, recarga e recuperação de links inválidos no checkout', async () => {
  context = await browser.newContext();
  await restrictToOrigin(context);
  page = await context.newPage();
  const basic = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Basic'");
  const pro = await db.getAsync("SELECT id FROM PlanosSaaS WHERE nome='Pro'");
  for (const query of [
    '?plano=999999&ciclo=mensal',
    `?plano=${basic.id}&ciclo=semanal`,
    `?plano=${basic.id}&plano=${pro.id}&ciclo=mensal`,
    `?plano=${basic.id}`,
    `?plano=${basic.id}abc&ciclo=mensal`,
    `?plano=${basic.id}&ciclo=mensal&ciclo=anual`,
  ]) {
    await page.goto(origin + '/cadastro' + query);
    await page.getByRole('alert').getByText(/Escolha uma nova oferta/).waitFor();
    expect(await page.getByRole('button', { name: /^Criar conta e/ }).isDisabled()).toBe(true);
    expect(await page.locator('input[name=oferta]:checked').count()).toBe(0);
  }
  await page.getByPlaceholder('Ex: Arena Beach Prime').fill('Arena Troca de Oferta');
  await page.getByRole('radio', { name: 'Basic mensal' }).locator('..').click();
  await page.waitForURL(url => url.searchParams.get('plano') === String(basic.id) && url.searchParams.get('ciclo') === 'mensal');
  await page.getByRole('radio', { name: 'Pro anual' }).locator('..').click();
  await page.waitForURL(url => url.searchParams.get('plano') === String(pro.id) && url.searchParams.get('ciclo') === 'anual');
  expect(await page.getByPlaceholder('Ex: Arena Beach Prime').inputValue()).toBe('Arena Troca de Oferta');
  await page.reload();
  await page.getByText(/Pro anual ·/).waitFor();
  expect(await page.getByRole('radio', { name: 'Pro anual' }).isChecked()).toBe(true);
  expect(await page.getByRole('button', { name: /^Criar conta e/ }).isEnabled()).toBe(true);
  const capture = evidencePath('rt02-troca-manual.png');
  if (capture) await page.getByRole('radiogroup', { name: 'Plano' }).screenshot({ path: capture });
}, 90000);

it('respeita o cadastro comercial fechado e cria arenas pelo checkout com e sem trial sem duplicar faturas', async () => {
  const originalEnvironment = Object.fromEntries([
    'NODE_ENV', 'ENABLE_PUBLIC_ARENA_SIGNUP', 'VITE_TERMS_OF_USE_URL', 'VITE_PRIVACY_POLICY_URL',
  ].map(key => [key, process.env[key]]));
  const originalTrial = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave = 'trial_ativo'");
  const plan = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome = 'Basic'");
  const termsUrl = 'https://arenix.example/termos';
  const privacyUrl = 'https://arenix.example/privacidade';
  const checkoutUrl = `${origin}/cadastro?plano=2&ciclo=mensal`;
  const submitButton = { name: /Criar conta e (começar grátis|ir para o pagamento)/ };
  const providerFetch = vi.fn().mockRejectedValue(new Error('Tráfego externo proibido no ensaio de checkout.'));
  vi.stubGlobal('fetch', providerFetch);

  try {
    process.env.VITE_TERMS_OF_USE_URL = termsUrl;
    process.env.VITE_PRIVACY_POLICY_URL = privacyUrl;
    process.env.ENABLE_PUBLIC_ARENA_SIGNUP = 'false';
    // A aplicação e o SQLite em memória já foram inicializados no modo de testes.
    process.env.NODE_ENV = 'production';
    const closedContext = await browser.newContext();
    try {
      await restrictToOrigin(closedContext);
      const visitor = await closedContext.newPage();
      const [availability] = await Promise.all([
        visitor.waitForResponse(response => response.url() === `${origin}/api/auth/cadastro-comercial`),
        visitor.goto(checkoutUrl),
      ]);
      expect(availability.status()).toBe(200);
      expect(await availability.json()).toMatchObject({ habilitado: false });
      await visitor.getByRole('status').getByText('O cadastro de novas arenas está fechado no momento.').waitFor();
      expect(await visitor.getByRole('button', submitButton).count()).toBe(0);
      const blocked = await closedContext.request.post(`${origin}/api/auth/register`, { data: {
        nome: 'Responsável Comercial', email: 'bloqueado@example.test', senha: 'FixtureComercial#2026', perfil: 'Administrador',
      } });
      expect(blocked.status()).toBe(503);
      expect(await db.getAsync('SELECT id FROM Usuarios WHERE email = ?', ['bloqueado@example.test'])).toBeUndefined();
    } finally {
      await closedContext.close();
      process.env.NODE_ENV = originalEnvironment.NODE_ENV;
    }

    for (const trial of [true, false]) {
      await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES ('trial_ativo',?)", [trial ? '1' : '0']);
      const checkoutContext = await browser.newContext();
      try {
        await restrictToOrigin(checkoutContext);
        const visitor = await checkoutContext.newPage();
        const errors = [];
        visitor.on('pageerror', error => errors.push(error.message));
        const arena = {
          name: trial ? 'Arena Comercial Trial' : 'Arena Comercial Mensalidade',
          email: trial ? 'trial@example.test' : 'mensalidade@example.test',
          password: 'FixtureComercial#2026',
        };

        await visitor.goto(checkoutUrl);
        expect(await visitor.getByRole('link', { name: 'Termos de Uso' }).getAttribute('href')).toBe(termsUrl);
        expect(await visitor.getByRole('link', { name: 'Política de Privacidade' }).getAttribute('href')).toBe(privacyUrl);
        await fillCheckout(visitor, arena);
        const [registration, login] = await Promise.all([
          visitor.waitForResponse(response => postResponse(response, '/api/auth/register')),
          visitor.waitForResponse(response => postResponse(response, '/api/auth/login')),
          visitor.getByRole('button', submitButton).click(),
        ]);
        expect(registration.status()).toBe(201);
        expect(login.status()).toBe(200);
        const { usuario } = await login.json();
        expect(usuario).toMatchObject({ email: arena.email, perfil: 'Administrador', arena_status: trial ? 1 : 0 });
        await visitor.waitForURL(trial ? '**/admin/dashboard' : '**/admin/assinatura');

        if (!trial) {
          await visitor.goto(`${origin}/admin/dashboard`);
          await visitor.waitForURL('**/admin/assinatura');
          await visitor.goto(checkoutUrl);
          await fillCheckout(visitor, arena);
          const [duplicate] = await Promise.all([
            visitor.waitForResponse(response => postResponse(response, '/api/auth/register')),
            visitor.getByRole('button', submitButton).click(),
          ]);
          expect(duplicate.status()).toBe(400);
          await visitor.getByText('E-mail já cadastrado.', { exact: true }).waitFor();
        }

        const arenas = await db.allAsync('SELECT id, nome, plano_id, status FROM Arenas WHERE email = ?', [arena.email]);
        expect(arenas).toEqual([{ id: usuario.tenant_id, nome: arena.name, plano_id: plan.id, status: trial ? 1 : 0 }]);
        expect(await db.getAsync('SELECT COUNT(*) AS total FROM Usuarios WHERE tenant_id = ?', [usuario.tenant_id])).toEqual({ total: 1 });
        const invoices = await db.allAsync('SELECT plano_id, status, valor, gateway_ref FROM FaturasSaaS WHERE tenant_id = ?', [usuario.tenant_id]);
        expect(invoices).toEqual(trial ? [] : [{ plano_id: plan.id, status: 'Pendente', valor: plan.valor_mensal, gateway_ref: null }]);
        expect(errors).toEqual([]);
      } finally {
        await checkoutContext.close();
      }
    }
    expect(providerFetch).not.toHaveBeenCalled();
  } finally {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.unstubAllGlobals();
    if (originalTrial) {
      await db.runAsync("INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES ('trial_ativo',?)", [originalTrial.valor]);
    } else {
      await db.runAsync("DELETE FROM ConfiguracoesSaaS WHERE chave = 'trial_ativo'");
    }
  }
},120000);
