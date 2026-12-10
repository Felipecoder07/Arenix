const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const fixture = require('./helpers/securityFixture.cjs');
const { db } = fixture;
const sendEmail = vi.spyOn(require('../src/services/emailService'), 'sendEmail').mockResolvedValue(true);
let server, vite, browser, context, page, origin;
// Use the installed Edge on Windows; CI can install Chromium via Playwright.
const browserChannel = process.env.SECURITY_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);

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
  browser = await chromium.launch({headless:true,...(browserChannel ? {channel: browserChannel} : {})});
}, 60000);
beforeEach(async () => {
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

afterEach(async () => {
  await context?.close();
  context = undefined;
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
  await fs.writeFile(path.join(output,'browser-report.json'),JSON.stringify({browser:`${browserName} headless`,viewports:['1440x1000','390x844'],passed:true,screenshots:8,pageErrors:errors,dialogs,externalTraffic:'blocked',database:':memory:',email:'mocked',invite:{failedResendStatus:503,successfulResendStatus:200,originalLinkStatus:400,activationStatus:200,managerLoginStatus:200}},null,2));
},120000);

async function fillCheckout(visitor, arena) {
  await visitor.getByPlaceholder('Ex: Arena Beach Prime').fill(arena.name);
  await visitor.getByPlaceholder('Ex: Campinas').fill('Campinas');
  await visitor.locator('#arena_quadras').selectOption('2');
  await visitor.getByPlaceholder('Seu nome').fill('Responsável Comercial');
  await visitor.getByPlaceholder('seu@email.com').fill(arena.email);
  await visitor.getByPlaceholder('(11) 99999-9999').fill('11987654321');
  await visitor.getByPlaceholder('Mínimo 8 caracteres').fill(arena.password);
  await visitor.getByText('Basic', { exact: true }).click();
}

const postResponse = (response, apiPath) =>
  response.url() === `${origin}${apiPath}` && response.request().method() === 'POST';

it('respeita o cadastro comercial fechado e cria arenas pelo checkout com e sem trial sem duplicar faturas', async () => {
  const originalEnvironment = Object.fromEntries([
    'NODE_ENV', 'ENABLE_PUBLIC_ARENA_SIGNUP', 'VITE_TERMS_OF_USE_URL', 'VITE_PRIVACY_POLICY_URL',
  ].map(key => [key, process.env[key]]));
  const originalTrial = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave = 'trial_ativo'");
  const plan = await db.getAsync("SELECT id, valor_mensal FROM PlanosSaaS WHERE nome = 'Basic'");
  const termsUrl = 'https://arenix.example/termos';
  const privacyUrl = 'https://arenix.example/privacidade';
  const checkoutUrl = `${origin}/cadastro?plano=2`;
  const submitButton = { name: 'Criar conta e começar grátis' };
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
