const logger = require('../utils/safeLogger').forModule('gatewayRoutes');
const { requirePermission } = require('../utils/permissions');
const {fetch}=require('../utils/providerHttp');
const {decrypt,encrypt,frontendUrl:configuredFrontend,simulationAllowed,cents}=require('../utils/security');
const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/auth');
const db = require('../config/database');
const { paymentErrorBody, reference } = require('../utils/paymentProviderError');
const { assertReservationAccess, requireGatewayManager } = require('../utils/gatewayAuthorization');
const {
  createOAuthState,
  validateAndConsumeOAuthState,
  validateAndConsumeOAuthCode
} = require('../utils/oauthState');
const { criarCobrancaPix, criarCobrancaCartao, criarCobrancaMaquineta, processarLiquidacao, consultarContaGateway, resolverContextoWebhookMercadoPago, liquidarWebhookMercadoPago, reconcileCardById, enqueueCardNotification } = require('../services/gatewayService');
const ordersSandbox = require('../services/mercadoPagoOrdersSandbox');

// Criar cobrança para uma reserva (Pix, Cartão ou Maquineta)
async function validarReservaECalcularValorCobrar(reserva_id, user, valorParam) {
  const reserva = await db.getAsync('SELECT valor_total, tenant_id, cliente_id, status FROM Reservas WHERE id = ?', [reserva_id]);
  if (!reserva) {
    throw { status: 404, message: 'Reserva não encontrada.' };
  }

  await assertReservationAccess(user, reserva);

  if (reserva.status === 'Cancelada') {
    throw { status: 400, message: 'Não é possível pagar por uma reserva que já está cancelada.' };
  }

  const resultPagamentos = await db.getAsync('SELECT SUM(valor) as total_pago FROM Pagamentos WHERE reserva_id = ?', [reserva_id]);
  const totalPago = resultPagamentos.total_pago || 0;
  const saldoRestante = reserva.valor_total - totalPago;

  if (saldoRestante <= 0) {
    throw { status: 400, message: 'Esta reserva já está totalmente paga.' };
  }

  let valorCobrar = saldoRestante;
  if (valorParam !== undefined && valorParam !== null) {
    // Payment screens submit reais; reserva, ledger and gateway services use centavos.
    const valorCustom = cents(valorParam);
    if (valorCustom > saldoRestante) {
      throw { status: 400, message: `O valor informado (R$ ${(valorCustom / 100).toFixed(2)}) não pode ser maior que o saldo devedor (R$ ${(saldoRestante / 100).toFixed(2)}).` };
    }
    valorCobrar = valorCustom;
  }

  return { reserva, valorCobrar };
}

async function gerarCobrancaPorMetodo(metodo, reserva_id, valorCobrar, card_data, tenant_id) {
  const mapaGateway = {
    'pix': 'Pix',
    'pix online': 'Pix',
    'pix online (gateway)': 'Pix',
    'cartão': 'Cartão',
    'cartao': 'Cartão',
    'cartão de crédito': 'Cartão',
    'credito': 'Cartão',
    'maquineta': 'Maquineta',
    'cartão (maquineta)': 'Maquineta',
    'cartão (maquineta online)': 'Maquineta'
  };

  const metodoNormalizado = mapaGateway[metodo ? metodo.toLowerCase().trim() : ''] || metodo;

  if (metodoNormalizado === 'Pix') {
    return await criarCobrancaPix(reserva_id, valorCobrar, tenant_id);
  }
  if (metodoNormalizado === 'Cartão') {
    return await criarCobrancaCartao(reserva_id, valorCobrar, card_data, tenant_id);
  }
  if (metodoNormalizado === 'Maquineta') {
    return await criarCobrancaMaquineta(reserva_id, valorCobrar, tenant_id);
  }
  throw { status: 400, message: 'Método inválido. Escolha "Pix", "Cartão" ou "Maquineta".' };
}

// Criar cobrança para uma reserva (Pix, Cartão ou Maquineta)
router.post('/cobranca', verifyToken, requirePermission('gateway.reservation'), async (req, res) => {
  try {
    const { reserva_id, metodo, card_data, valor } = req.body;

    if (!reserva_id || !metodo) {
      return res.status(400).json({ error: 'Os campos reserva_id e metodo são obrigatórios.' });
    }

    if (req.user.perfil === 'Cliente' && !['pix', 'cartão', 'cartao'].includes(String(metodo).toLowerCase().trim())) {
      return res.status(403).json({ error: 'Método indisponível para operações de atleta.' });
    }

    const { reserva, valorCobrar } = await validarReservaECalcularValorCobrar(reserva_id, req.user, valor);
    const cobranca = await gerarCobrancaPorMetodo(metodo, reserva_id, valorCobrar, card_data, reserva.tenant_id);
    return res.set('Cache-Control', 'no-store').json(cobranca);

  } catch (error) {
    logger.error('[Gateway Routes Error]', error);
    const status = error.status || 500;
    res.status(status).json(paymentErrorBody(error, 'Erro ao gerar cobrança de pagamento.'));
  }
});

// Polling: Obter o status atual do pagamento da reserva
router.get('/status/:reserva_id', verifyToken, requirePermission('gateway.reservation'), async (req, res) => {
  try {
    const { reserva_id } = req.params;
    let reserva = await db.getAsync('SELECT id, grupo_id, status, status_pagamento, cliente_id, tenant_id FROM Reservas WHERE id = ?', [reserva_id]);

    if (!reserva) {
      return res.status(404).json({ error: 'Reserva não encontrada.' });
    }

    await assertReservationAccess(req.user, reserva);
    const gatewayRef = req.query.gateway_ref;
    let transaction = null;
    if (gatewayRef !== undefined) {
      if (typeof gatewayRef !== 'string' || !gatewayRef || gatewayRef.length > 200) {
        return res.status(400).json({ error: 'Referencia de pagamento invalida.' });
      }
      transaction = await db.getAsync(`SELECT t.gateway_ref,t.status FROM TransacoesGateway t
        JOIN Reservas r ON r.id=t.reserva_id WHERE t.gateway_ref=? AND r.tenant_id=?
        AND (r.id=? OR (? != '' AND r.grupo_id=? AND r.cliente_id IS ?))`,
      [gatewayRef, reserva.tenant_id, reserva.id, reserva.grupo_id, reserva.grupo_id, reserva.cliente_id]);
      if (!transaction) return res.status(404).json({ error: 'Cobranca nao encontrada para esta reserva.' });
    }
    await require('../services/paymentIntentService').consultPix(reserva_id, reserva.tenant_id);
    if (transaction) transaction = await db.getAsync('SELECT status FROM TransacoesGateway WHERE gateway_ref=?', [gatewayRef]);
    reserva = await db.getAsync('SELECT status,status_pagamento FROM Reservas WHERE id=?', [reserva_id]);
    res.set('Cache-Control', 'no-store').json({
      status: reserva.status,
      status_pagamento: reserva.status_pagamento,
      ...(transaction ? { transacao_status: transaction.status } : {})
    });

  } catch (error) {
    logger.error(error);
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Erro ao consultar status da transação.') });
  }
});

router.get('/pix/:reserva_id', verifyToken, requirePermission('gateway.reservation'), async (req, res) => {
  try {
    const id = req.params.reserva_id;
    const reserva = await db.getAsync('SELECT * FROM Reservas WHERE id=?', [id]);
    if (!reserva) return res.status(404).json({ error: 'Reserva não encontrada.' });
    await assertReservationAccess(req.user, reserva);
    const { consultPix, getPixIntent, recoverPix } = require('../services/paymentIntentService');
    await consultPix(id, reserva.tenant_id);
    const snapshot = await db.transaction(async () => {
      const current = await db.getAsync('SELECT * FROM Reservas WHERE id=? AND tenant_id=?', [id, reserva.tenant_id]);
      if (!current) return null;
      await assertReservationAccess(req.user, current);
      const intent = await getPixIntent(id, reserva.tenant_id);
      const { status, status_pagamento } = current;
      const payable = status_pagamento !== 'Pago' && !['Cancelada', 'Cancelamento pendente'].includes(status);
      const pix = payable && intent?.state === 'pending' ? await recoverPix(current, intent) : null;
      return { status, status_pagamento, payment_state: intent?.state || 'none',
        payment_pending_review: Boolean(payable && intent && ['creating', 'pending', 'unknown'].includes(intent.state) && !pix),
        reference: intent ? reference(intent.id) : undefined, pix };
    });
    if (!snapshot) return res.status(404).json({ error: 'Reserva não encontrada.' });
    res.set('Cache-Control', 'no-store').json(snapshot);
  } catch (error) { res.status(error.status || 500).json(paymentErrorBody(error)); }
});

router.get('/diagnostico/:reserva_id', verifyToken, requireGatewayManager, async (req, res) => {
  try {
    const { getPixIntent } = require('../services/paymentIntentService');
    const intent = await getPixIntent(req.params.reserva_id, req.user.tenant_id);
    if (!intent) return res.status(404).json({ error: 'Tentativa Pix não encontrada.' });
    res.json({ reference: reference(intent.id), state: intent.state, created: intent.created,
      last_checked: intent.last_reconciled, next_check: intent.next_reconcile, checks: intent.reconcile_count,
      diagnostic: require('../utils/paymentProviderError').sanitizeDiagnostic(JSON.parse(intent.diagnostic_json || '{}')) });
  } catch (error) { res.status(error.status || 500).json(paymentErrorBody(error)); }
});

// Simular pagamento (Útil apenas para desenvolvimento/testes e demonstração)
router.post('/simular-pagamento', verifyToken, requirePermission('gateway.simulate'), async (req, res) => {
  if (!simulationAllowed()) {
    return res.status(403).json({ error: 'A simulação de pagamentos está desabilitada em ambiente de produção.' });
  }

  try {
    const { gateway_ref, device_id, valor_pago } = req.body;
    if (!gateway_ref) {
      return res.status(400).json({ error: 'O campo gateway_ref é obrigatório.' });
    }

    const reserva = await db.getAsync(`
      SELECT r.tenant_id, r.cliente_id FROM Reservas r
      JOIN TransacoesGateway t ON t.reserva_id = r.id WHERE t.gateway_ref = ?
    `, [gateway_ref]);
    if (!reserva) return res.status(404).json({ error: 'Transação não encontrada.' });
    await assertReservationAccess(req.user, reserva);

    const payload = {};
    if (device_id !== undefined) payload.device_id = device_id;
    // Frontend submits reais; settle() compares against TransacoesGateway.valor in centavos.
    if (valor_pago !== undefined) payload.valor_pago = cents(valor_pago);

    const resultado = await processarLiquidacao(gateway_ref, payload);
    res.json({ message: 'Pagamento simulado e liquidado com sucesso.', ...resultado });

  } catch (error) {
    logger.error(error);
    res.status(error.status || 400).json({ error: require('../utils/security').publicError(error, 'Erro ao simular liquidação.') });
  }
});

// Consultar as Configurações de Gateway da Arena (Maquineta e Credenciais)
router.get('/maquineta', verifyToken, requireGatewayManager, async (req, res) => {
  try {
    const arena = await db.getAsync('SELECT gateway_device_id, gateway_access_token, gateway_public_key FROM Arenas WHERE id = ?', [req.user.tenant_id]);
    res.json({ 
      gateway_device_id: arena ? arena.gateway_device_id : null,
      gateway_connected: Boolean(arena?.gateway_access_token?.trim()),
      gateway_public_key: arena ? arena.gateway_public_key : null
    });
  } catch (error) {
    logger.error(error);
    res.status(500).json({ error: 'Erro ao consultar configurações de pagamento.' });
  }
});

// Configurar/Atualizar o Serial Number e Credenciais de Pagamento da Arena
router.post('/maquineta', verifyToken, requireGatewayManager, async (req, res) => {
  try {
    const { gateway_device_id, gateway_access_token, gateway_public_key } = req.body;
    const values = [gateway_device_id, gateway_access_token, gateway_public_key];
    if (values.some(value => value != null && typeof value !== 'string')) {
      return res.status(400).json({ error: 'As configurações de pagamento devem ser textos.' });
    }

    // Validação básica do serial number
    if (gateway_device_id && !/^[a-zA-Z0-9_-]{4,64}$/.test(gateway_device_id)) {
      return res.status(400).json({ error: 'Formato de Serial Number de maquineta inválido. Use letras, números, hífen e underline (4-64 caracteres).' });
    }

    const accessToken = gateway_access_token?.trim() || null;
    const gatewayUserId = accessToken ? await consultarContaGateway(accessToken) : null;

    await db.runAsync(
      `UPDATE Arenas SET
        gateway_device_id = CASE WHEN ? THEN ? ELSE gateway_device_id END,
        gateway_access_token = COALESCE(?, gateway_access_token),
        gateway_public_key = CASE WHEN ? THEN ? ELSE gateway_public_key END,
        gateway_user_id = CASE WHEN ? THEN ? ELSE gateway_user_id END
       WHERE id = ?`,
      [gateway_device_id !== undefined, gateway_device_id?.trim() || null,
        accessToken ? encrypt(accessToken) : null,
        gateway_public_key !== undefined, gateway_public_key?.trim() || null,
        Boolean(accessToken), gatewayUserId, req.user.tenant_id]
    );

    res.json({ message: 'Configuração da maquineta física atualizada com sucesso.' });
  } catch (error) {
    logger.error('[Gateway Maquineta Config Error]', error);
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Erro ao configurar dispositivo.') });
  }
});


// Webhook oficial (Chamado pelo Mercado Pago ou provedor configurado)
router.post('/webhook/orders', require('../middlewares/rateLimiter').webhookLimiter, async (req, res) => {
  const config = ordersSandbox.settings();
  if (!config?.secret) return res.sendStatus(404);
  const orderId = String(req.query['data.id'] || req.body?.data?.id || '');
  if (!ordersSandbox.isOrderId(orderId) || req.body?.live_mode === true ||
      !require('../utils/mpWebhook').matchesWebhookSignature(req, config.secret)) return res.sendStatus(403);
  if (req.body?.type !== 'order' && req.query.type !== 'order') return res.sendStatus(200);
  try {
    const context = await resolverContextoWebhookMercadoPago(orderId);
    if (!context?.orderConfig) return res.sendStatus(503);
    await liquidarWebhookMercadoPago(orderId, context);
    return res.sendStatus(200);
  } catch (error) {
    logger.warn('[Webhook Orders Sandbox]', error);
    return res.sendStatus(503);
  }
});

router.route('/cartao/conciliacao/:reserva_id')
  .all(verifyToken, requireGatewayManager, async (req, res, next) => {
    try {
      const reservation = await db.getAsync('SELECT id,grupo_id FROM Reservas WHERE id=? AND tenant_id=?',
        [req.params.reserva_id, req.user.tenant_id]);
      if (!reservation) return res.sendStatus(404);
      res.locals.scope = reservation.grupo_id || 'reservation:' + reservation.id;
      return next();
    } catch { return res.sendStatus(503); }
  })
  .get(async (req, res) => {
    try {
      const intent = await db.getAsync(`SELECT i.id,i.state,i.amount_cents,i.gateway_ref,i.card_live_mode,i.last_reconciled,
        (SELECT o.payload FROM SecurityOutbox o WHERE o.id IN ('reconcile:payment:' || i.id,'reconcile:card-webhook:' || i.id)
          ORDER BY o.created DESC LIMIT 1) AS review
        FROM PaymentIntents i
        WHERE i.tenant_id=? AND i.scope=? AND i.method='Cartao' AND i.state IN ('creating','pending','unknown')`,
      [req.user.tenant_id, res.locals.scope]);
      if (!intent) return res.json({ intent: null });
      const { review, card_live_mode: mode, ...details } = intent;
      const diagnostic = review ? JSON.parse(review) : null;
      return res.set('Cache-Control', 'no-store').json({ intent: { ...details, reason: mode === null ? 'account_unverified' : diagnostic?.reason || null } });
    } catch { return res.sendStatus(503); }
  })
  .post(require('../middlewares/rateLimiter').recoveryLimiter, async (req, res) => {
    const { intent_id: intentId, payment_id: paymentId } = req.body;
    if (typeof intentId !== 'string' || typeof paymentId !== 'string' || !/^[\w-]{43}$/.test(intentId) || !/^\d{1,24}$/.test(paymentId)) {
      return res.status(400).json({ error: 'Informe o identificador de pagamento exibido no Mercado Pago.' });
    }
    const tenantId = req.user.tenant_id;
    try {
      const intent = await db.getAsync(`SELECT id FROM PaymentIntents WHERE id=? AND tenant_id=? AND scope=? AND method='Cartao'`,
        [intentId, tenantId, res.locals.scope]);
      if (!intent) return res.sendStatus(404);
      const audit = (event, details) => db.runAsync(`INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes,ip) VALUES(?,?,?,?,?)`,
        [tenantId, req.user.id, event, JSON.stringify({ intent_id: intentId, payment_id: paymentId, ...details }), req.ip]);
      await audit('Conciliação de cartão solicitada');
      const outcome = await reconcileCardById(intentId, paymentId, tenantId);
      await audit('Conciliação de cartão consultada', outcome);
      return res.status(outcome.state === 'blocked' ? 409 : 200).json(outcome);
    } catch {
      return res.status(503).json({ error: 'Consulta indisponível. A cobrança permanece em acompanhamento.' });
    }
  });

router.post('/webhook', require('../middlewares/rateLimiter').webhookLimiter, async (req, res) => {
  try {
    if(!await require('../utils/mpWebhook').validateWebhook(req)) return res.status(403).json({error:'Assinatura invalida.'});
    const { action, data } = req.body;
    const isPaymentEvent = action === 'payment.created' || action === 'payment.updated' || req.query.topic === 'payment' || req.query.type === 'payment';

    if (isPaymentEvent) {
      const paymentId = String(req.query['data.id'] || data?.id || req.query.id || req.body.id || '');
      if (paymentId && !ordersSandbox.isOrderId(paymentId)) {
        const context = await resolverContextoWebhookMercadoPago(paymentId);
        if (context) {
          const result = await liquidarWebhookMercadoPago(paymentId, context);
          if (result.reason === 'payment_not_found') return res.status(503).send('Retry');
        } else {
          await enqueueCardNotification(req.query.card_intent, paymentId);
        }
      }
    }

    res.status(200).send('OK');
  } catch (error) {
    console.error('[Gateway Webhook Error]', error);
    res.status(503).send('Retry');
  }
});

async function getSaaSGatewayCredentials() {
  let clientId = '';
  let clientSecret = '';

  try {
    const idRow = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave = 'mp_client_id'");
    if (idRow && idRow.valor) clientId = idRow.valor;

    clientSecret = await require('../services/credentialService').readCredential('mp_client_secret');
  } catch (e) {
    logger.error('Erro ao ler credenciais do banco:', e);
  }

  if (!clientId) clientId = process.env.MERCADO_PAGO_CLIENT_ID || '';


  return { clientId, clientSecret };
}

// OAuth: Gerar URL de Autorização para a Arena conectar a conta Mercado Pago
router.get('/oauth/url', verifyToken, requireGatewayManager, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const tenantId = req.user.tenant_id;
    const { clientId } = await getSaaSGatewayCredentials();
    const redirectUri = require('../utils/gatewayOAuth').redirectUri(req);

    if (!clientId || clientId.trim() === '') {
      return res.status(400).json({ 
        error: 'Para usar a conexão em 1 clique, insira o seu MERCADO_PAGO_CLIENT_ID nas configurações da plataforma.' 
      });
    }

    const state = await createOAuthState(tenantId, req.user.id);
    const authUrl = `https://auth.mercadopago.com.br/authorization?client_id=${clientId.trim()}&response_type=code&platform_id=mp&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;

    res.json({ url: authUrl, state });
  } catch (error) {
    logger.error('[OAuth URL Error]', error);
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Erro ao gerar URL de autorização OAuth.') });
  }
});

// OAuth: Callback que recebe o código e troca pelo Access Token da Arena
router.get('/oauth/callback', async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const frontendUrl = configuredFrontend();
  try {
    const { code, state, error } = req.query;

    if (error || !code || !state) {
      const msg = 'A autorização foi recusada pelo provedor.';
      return res.redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent(msg)}`);
    }

    const stateValidation = await validateAndConsumeOAuthState(state);
    if (!stateValidation.valid) {
      const safeErr = stateValidation.error || 'Falha de validação do estado OAuth.';
      return res.status(stateValidation.status || 400).redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent(safeErr)}`);
    }

    const tenantId = stateValidation.tenant_id;
    await require('../services/arenaClosureService').assertOpen(tenantId);
    const codeValidation = await validateAndConsumeOAuthCode(code, tenantId);
    if (!codeValidation.valid) {
      return res.status(400).redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent(codeValidation.error)}`);
    }

    const { clientId, clientSecret } = await getSaaSGatewayCredentials();
    const redirectUri = require('../utils/gatewayOAuth').redirectUri(req);

    if (clientId && clientSecret) {
      const mpRes = await fetch('https://api.mercadopago.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code: code,
          redirect_uri: redirectUri
        })
      });

      if (mpRes.ok) {
        const mpData = await mpRes.json();
        const accessToken = mpData.access_token;
        const publicKey = mpData.public_key || '';

        if (tenantId && accessToken) {
          const connectedId = await consultarContaGateway(accessToken);
          if (String(mpData.user_id) !== connectedId) throw new Error('OAuth account mismatch');
          const connected = await db.runAsync(`
            UPDATE Arenas
            SET gateway_access_token = ?, gateway_public_key = ?, gateway_user_id = ?
            WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ArenaClosures WHERE tenant_id=Arenas.id)
          `, [encrypt(accessToken), publicKey, mpData.user_id ? String(mpData.user_id) : null, tenantId]);
          if (!connected.changes) throw Error('Arena indisponível para conexão.');
          return res.redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=success`);
        }
      } else {
        const errData = await mpRes.json();
        const safeErrMsg = 'Não foi possível autorizar a conexão com o provedor.';
        logger.error('[OAuth Token Exchange Error] Falha na troca do código de autorização');
        return res.redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent(safeErrMsg)}`);
      }
    }

    return res.redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent('Credenciais SaaS não configuradas.')}`);
  } catch (error) {
    logger.error('[OAuth Callback Error]');
    return res.status(500).redirect(`${frontendUrl}/admin/configuracoes?tab=pagamentos&oauth=error&message=${encodeURIComponent('Erro interno no processo de autenticação.')}`);
  }
});

// OAuth: Trocar o código de autorização pelo Access Token da Arena
router.post('/oauth/exchange', verifyToken, requireGatewayManager, async (req, res) => {
  try {
    const { code, state } = req.body;

    if (!code || !state) {
      return res.status(400).json({ error: 'Parâmetros code e state são obrigatórios.' });
    }

    const tenantId = req.user.tenant_id;
    const stateValidation = await validateAndConsumeOAuthState(state, tenantId);
    if (!stateValidation.valid) {
      return res.status(stateValidation.status || 400).json({ error: stateValidation.error });
    }

    const codeValidation = await validateAndConsumeOAuthCode(code, tenantId);
    if (!codeValidation.valid) {
      return res.status(codeValidation.status || 400).json({ error: codeValidation.error });
    }

    const { clientId, clientSecret } = await getSaaSGatewayCredentials();
    const redirectUri = require('../utils/gatewayOAuth').redirectUri(req);

    if (!clientId || !clientSecret) {
      return res.status(400).json({ error: 'Credenciais da plataforma não configuradas no backend.' });
    }

    const mpRes = await fetch('https://api.mercadopago.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: redirectUri
      })
    });

    if (mpRes.ok) {
      const mpData = await mpRes.json();
      const accessToken = mpData.access_token;
      const publicKey = mpData.public_key || '';

      if (tenantId && accessToken) {
        const connectedId = await consultarContaGateway(accessToken);
        if (String(mpData.user_id) !== connectedId) throw new Error('OAuth account mismatch');
        const connected = await db.runAsync(`
          UPDATE Arenas
          SET gateway_access_token = ?, gateway_public_key = ?, gateway_user_id = ?
          WHERE id = ? AND NOT EXISTS (SELECT 1 FROM ArenaClosures WHERE tenant_id=Arenas.id)
        `, [encrypt(accessToken), publicKey, mpData.user_id ? String(mpData.user_id) : null, tenantId]);
        if (!connected.changes) throw Error('Arena indisponível para conexão.');

        return res.json({ message: 'Conta Mercado Pago conectada com sucesso!', gateway_connected: true, publicKey });
      }
    } else {
      const errData = await mpRes.json();
      const safeErrMsg = 'Não foi possível autorizar a conexão com o provedor.';
      logger.error('[OAuth Exchange Error] Falha na troca do código de autorização');
      return res.status(400).json({ error: safeErrMsg });
    }
  } catch (error) {
    logger.error('[OAuth Exchange Error]');
    res.status(500).json({ error: 'Erro interno ao processar OAuth.' });
  }
});

// OAuth: Desconectar a conta Mercado Pago da Arena
router.post('/oauth/desconectar', verifyToken, requirePermission('gateway.disconnect'), require('../middlewares/rateLimiter').recoveryLimiter, async (req, res) => {
  try {
    const tenantId = req.user.tenant_id;
    await db.transaction(async () => {
    await require('../middlewares/reauthenticate').reauthenticate(req);
    await db.runAsync(`
      UPDATE Arenas
      SET gateway_access_token = NULL, gateway_public_key = NULL, gateway_user_id = NULL
      WHERE id = ?
    `, [tenantId]);
    await db.runAsync('INSERT INTO LogsAuditoria(tenant_id,usuario_id,evento,detalhes,ip) VALUES(?,?,?,?,?)', [tenantId,req.user.id,'Gateway desconectado','Credencial removida por ação explícita',req.ip]);
    });
    res.json({ message: 'Conta Mercado Pago desconectada com sucesso.' });
  } catch (error) {
    logger.error('[OAuth Desconectar Error]', error);
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Erro ao desconectar conta.') });
  }
});

module.exports = router;
