const logger = require('../utils/safeLogger').forModule('gatewayService');
const { fetch } = require('../utils/providerHttp');
const db = require('../config/database');
const { sendEmail } = require('./emailService');
const crypto = require("node:crypto");
const { readPaymentResponse, paymentError } = require('../utils/paymentProviderError');
const pixPayment = require('../utils/pixPayment');
const orders = require('./mercadoPagoOrdersSandbox');
const { decrypt, hash, httpError, frontendUrl } = require('../utils/security');

const processarLiquidacao = require('./paymentLedgerService').settle;

/**
 * Retorna o access_token ESPECÍFICO da arena (conectado via OAuth).
 * NUNCA retorna o token do master/SaaS — isso evita que pagamentos de clientes
 * da arena caiam na conta errada (bug crítico de multi-tenancy).
 * Se a arena não conectou sua conta MP → retorna null → cai no simulador.
 */
const obterTokenGatewayArena = async (tenant_id) => {
  if (!tenant_id) return null;
  const arena = await db.getAsync('SELECT gateway_access_token FROM Arenas WHERE id = ?', [tenant_id]);
  if (arena && arena.gateway_access_token && arena.gateway_access_token.trim() !== '') {
    return require('../utils/security').decrypt(arena.gateway_access_token.trim());
  }
  // Não fazer fallback para token do master — cada arena usa apenas a própria conta
  return null;
};

const { gerarPixEMV } = require('../utils/pixPayload');

async function storeOrder(intentId, reservationId, amount, payment) {
  let pix = { gateway_ref: payment.id, status: payment.status };
  try { pix = { ...pix, ...pixPayment.pixResponse(payment) }; } catch (error) {
    if (error.paymentCode !== 'PIX_RECONCILIATION_PENDING') throw error;
  }
  await db.transaction(async () => {
    const intent = await db.getAsync('SELECT gateway_ref, state FROM PaymentIntents WHERE id=? AND provider=?', [intentId, orders.provider]);
    if (!intent || (intent.gateway_ref && intent.gateway_ref !== payment.id)) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
    await db.runAsync(`INSERT OR IGNORE INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo)
      VALUES(?,?,?,'Pendente','Pix')`, [reservationId, payment.id, amount]);
    const transaction = await db.getAsync('SELECT reserva_id,valor FROM TransacoesGateway WHERE gateway_ref=?', [payment.id]);
    if (Number(transaction?.reserva_id) !== Number(reservationId) || Number(transaction?.valor) !== amount) {
      throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
    }
    await db.runAsync(`UPDATE PaymentIntents SET gateway_ref=?, response_json=?, expires_at=?, state='pending', updated=?
      WHERE id=? AND state IN ('creating','unknown','pending')`, [payment.id, JSON.stringify(pix), pix.expira_em || null, Date.now(), intentId]);
  });
  return pix;
}

const criarCobrancaPixRaw = async (reserva_id, valor, tenant_id, intentKey, { requireProvider = false } = {}) => {
  if (orders.enabledFor(tenant_id)) {
    const orderConfig = orders.settings(tenant_id);
    if (!orderConfig) throw paymentError('PIX_PROVIDER_REJECTED', { definitive: true });
    try {
      const payload = orders.payload(intentKey, valor);
      const snapshot = pixPayment.requestSnapshot(payload);
      const marked = await db.runAsync(`UPDATE PaymentIntents SET provider=?, receiver_id=?, credential_fingerprint=?, request_encrypted=?, request_hash=?
        WHERE id=? AND state='creating'`, [orders.provider, orderConfig.seller, orderConfig.fingerprint, snapshot.encrypted, snapshot.hash, intentKey]);
      if (!marked.changes) throw paymentError('PIX_RECONCILIATION_PENDING');
      await orders.identify(orderConfig);
      const order = await orders.create(orderConfig, intentKey, payload, valor);
      const pix = await storeOrder(intentKey, reserva_id, valor, order);
      if (order.status !== 'pending') await applyProviderPayment(order.id, order, { valor });
      return pix;
    } catch (error) { throw require('../utils/paymentProviderError').normalizePaymentError(error, intentKey); }
  }
  const token = await obterTokenGatewayArena(tenant_id);

  // Sem token = verificar se a arena possui chave Pix cadastrada para gerar QR Code direto
  if (!token) {
    if (requireProvider) throw paymentError('PIX_PROVIDER_REJECTED', { definitive: true });
    const arena = await db.getAsync('SELECT nome, chave_pix, titular_pix, cidade_pix FROM Arenas WHERE id = ?', [tenant_id]);
    if (arena && arena.chave_pix && arena.chave_pix.trim() !== '') {
      const chavePix = arena.chave_pix.trim();
      const titular = arena.titular_pix || arena.nome || 'Arena';
      const cidade = arena.cidade_pix || 'SAO PAULO';

      const copiaCola = gerarPixEMV({
        chave: chavePix,
        nome: titular,
        cidade: cidade,
        // The ledger and gateway service use centavos; the EMV helper accepts reais.
        valor: valor / 100,
        txid: `RESERVA${reserva_id}`
      });

      const qrCodeUrl = await require('qrcode').toDataURL(copiaCola);

      return {
        qr_code: qrCodeUrl,
        copia_cola: copiaCola,
        gateway_ref: `PIX_ESTATICO_${reserva_id}`,
        is_estatico: true,
        manual_confirmation: true
      };
    }

    throw paymentError('PIX_PROVIDER_REJECTED', { definitive: true });
  }

  try {
    const idempotencyKey = intentKey;

    const details = await db.getAsync(`
      SELECT c.email, c.nome FROM Reservas r
      JOIN Clientes c ON r.cliente_id = c.id
      WHERE r.id = ?
    `, [reserva_id]);

    const clientEmail = details ? details.email : 'cliente@arenix.com';
    const clientName  = details ? details.nome.split(' ') : ['Cliente', 'Arenix'];

    const arena = await db.getAsync('SELECT gateway_user_id FROM Arenas WHERE id=?', [tenant_id]);
    const receiver = arena?.gateway_user_id || await consultarContaGateway(token);
    const payload = {
        transaction_amount: Number.parseFloat((valor / 100).toFixed(2)),
        description: `Reserva #${reserva_id} no Arenix`,
        external_reference: intentKey,
        payment_method_id: 'pix',
        payer: {
          email: clientEmail,
          first_name: clientName[0],
          last_name: clientName.slice(1).join(' ') || 'Silva'
        }
      };
    const snapshot = pixPayment.requestSnapshot(payload);
    await db.runAsync(`UPDATE PaymentIntents SET receiver_id=?,credential_fingerprint=?,request_encrypted=?,request_hash=?
      WHERE id=? AND state='creating'`, [String(receiver), require('../utils/security').hash(token), snapshot.encrypted, snapshot.hash, intentKey]);
    const response = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
      const mpData = await readPaymentResponse(response);
      if (!pixPayment.matches(mpData, { amount: valor, receiver, reference: intentKey })) {
        throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
      }
      const txRef = String(mpData.id);
      const pix = pixPayment.pixResponse(mpData);
      await db.transaction(async () => {
        await db.runAsync(`
        INSERT OR IGNORE INTO TransacoesGateway (reserva_id, gateway_ref, valor, status, metodo)
        VALUES (?, ?, ?, 'Pendente', 'Pix')
      `, [reserva_id, txRef, valor]);
        const tx = await db.getAsync('SELECT reserva_id,valor FROM TransacoesGateway WHERE gateway_ref=?', [txRef]);
        if (Number(tx.reserva_id) !== Number(reserva_id) || Number(tx.valor) !== Number(valor)) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
        await db.runAsync(`UPDATE PaymentIntents SET gateway_ref=?,response_json=?,expires_at=?,
          state=CASE WHEN state='creating' THEN 'pending' ELSE state END,updated=? WHERE id=?`,
        [txRef, JSON.stringify(pix), pix.expira_em, Date.now(), intentKey]);
      });
      return pix;
  } catch (e) {
    throw require('../utils/paymentProviderError').normalizePaymentError(e, intentKey);
  }
};


const criarCobrancaCartaoRaw = async (reserva_id, valor, card_data, tenant_id, intentKey, publicCheckout) => {
  let submitted = false;
  try {
    const arena = await db.getAsync('SELECT gateway_access_token,gateway_user_id FROM Arenas WHERE id=?', [tenant_id]);
    const token = arena?.gateway_access_token?.trim() ? decrypt(arena.gateway_access_token.trim()) : null;
    if (!token) throw httpError(409, 'Conecte a conta Mercado Pago da arena para habilitar cartões.');
    if (!card_data?.token || !card_data.payment_method_id) throw httpError(400, 'Dados do cartão inválidos ou não fornecidos.');
    const idempotencyKey = intentKey;
    const receiver = arena.gateway_user_id || await consultarContaGateway(token);
    const liveMode = token.startsWith('TEST-') ? 0 : 1;
    const fingerprint = hash(token);
    const recorded = await db.runAsync(`UPDATE PaymentIntents SET receiver_id=?,credential_fingerprint=?,card_live_mode=?,card_public_checkout=?
      WHERE id=? AND state='creating' AND EXISTS (SELECT 1 FROM Arenas WHERE id=? AND gateway_access_token=?
        AND (gateway_user_id=? OR NULLIF(TRIM(gateway_user_id),'') IS NULL))`,
    [receiver, fingerprint, liveMode, Number(publicCheckout), intentKey, tenant_id, arena.gateway_access_token, receiver]);
    if (!recorded.changes) throw httpError(409, 'A conta de pagamento mudou. Verifique a configuração da arena.');
    const gatewayOrigin = process.env.MERCADO_PAGO_REDIRECT_URI?.trim()
      ? require('../utils/gatewayOAuth').redirectUri() : frontendUrl();
    const callback = new URL('/api/pagamentos/gateway/webhook', gatewayOrigin);
    callback.searchParams.set('card_intent', intentKey);
    callback.searchParams.set('source_news', 'webhooks');

    const details = await db.getAsync(`
      SELECT c.email FROM Reservas r
      JOIN Clientes c ON r.cliente_id = c.id
      WHERE r.id = ?
    `, [reserva_id]);

    const clientEmail = card_data.email || (details ? details.email : 'cliente@arenix.com');

    const body = JSON.stringify({
      transaction_amount: Number.parseFloat((valor / 100).toFixed(2)),
      token: card_data.token,
      description: `Reserva #${reserva_id} no Arenix`,
      external_reference: intentKey,
      ...(callback.protocol === 'https:' ? { notification_url: callback.href } : {}),
      installments: Number(card_data.installments) || 1,
      payment_method_id: card_data.payment_method_id,
      ...(Number.isSafeInteger(Number(card_data.issuer_id)) && Number(card_data.issuer_id) > 0 ? { issuer_id: Number(card_data.issuer_id) } : {}),
      payer: { email: clientEmail, ...(card_data.identification ? { identification: card_data.identification } : {}) },
    });
    submitted = true;
    const response = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
      },
      body,
    });

    if (response.ok) {
      const mpData = await response.json();
      const txRef = String(mpData.id);

      const intent = await findCardIntent(intentKey, tenant_id);
      if (!cardMatches(mpData, txRef, intent) || !await bindCardPayment(intent, txRef, mpData)) {
        throw new Error('Resposta de pagamento divergente da cobrança.');
      }
      return { status: mpData.status, gateway_ref: txRef };
    }
    throw new Error('Erro ao processar pagamento com cartão.');
  } catch (e) {
    logger.error('[Mercado Pago Cartao Exception]', e);
    if (!submitted) {
      e.outcome = 'definitive_rejection';
      throw e;
    }
    throw httpError(502, 'Pagamento em processamento. Acompanhe a confirmação da reserva.');
  }
};


const criarCobrancaMaquinetaRaw = async (reserva_id, valor, tenant_id, intentKey) => {
  const arena = await db.getAsync('SELECT gateway_device_id FROM Arenas WHERE id = ?', [tenant_id]);

  if (!arena || !arena.gateway_device_id) {
    throw new Error('Terminal de cartão físico (maquineta) não configurado para esta Arena. Configure o Serial Number nas Configurações → Pagamentos.');
  }

  const deviceId = arena.gateway_device_id;
  const token = await obterTokenGatewayArena(tenant_id);

  if (!token) {
    throw new Error(
      'Esta arena ainda não conectou uma conta Mercado Pago. ' +
      'Acesse Configurações → Pagamentos e clique em "Conectar com Mercado Pago" para habilitar a maquineta.'
    );
  }

  try {
    const idempotencyKey = intentKey;

    const response = await fetch(`https://api.mercadopago.com/v1/devices/${deviceId}/point-integration-api/payment-intents`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey
      },
      body: JSON.stringify({
        amount: Number.parseFloat((valor / 100).toFixed(2)),
        description: `Reserva #${reserva_id} no Arenix`,
        additional_info: { external_reference: intentKey },
        payment: { installments: 1, type: 'credit_card' }
      })
    });

    if (response.ok) {
      const mpData = await response.json();
      const txRef = String(mpData.id);

      await db.runAsync(`
        INSERT OR IGNORE INTO TransacoesGateway (reserva_id, gateway_ref, valor, status, metodo)
        VALUES (?, ?, ?, 'Pendente', 'Maquineta')
      `, [reserva_id, txRef, valor]);

      return { status: 'pending', gateway_ref: txRef, device_id: deviceId };
    } else {
      const errData = await response.json();
      const safeMsg = 'O provedor não autorizou a cobrança.';
      logger.error(`[Mercado Pago Point Cloud API Error] ${safeMsg}`);
      throw new Error(safeMsg);
    }
  } catch (e) {
    logger.error('[Mercado Pago Point Cloud Exception]', e);
    throw new Error(e.message || 'Erro de rede ao conectar com a maquineta.');
  }
};

const estornarPagamentoPix=async(reserva_id,tenant_id,{targets}={})=>{
 const token=await obterTokenGatewayArena(tenant_id);
 if(!token && !orders.settings(tenant_id)) return {success:false,reason:'no_gateway_token'};
 const {ensureSecuritySchema}=require('../config/securitySchema');await ensureSecuritySchema(db);
 const reservation=await db.getAsync('SELECT * FROM Reservas WHERE id=? AND tenant_id=?',[reserva_id,tenant_id]);
 if(!reservation) return {success:false,reason:'not_found'};
 const rows=await db.allAsync("SELECT t.* FROM TransacoesGateway t JOIN Reservas r ON r.id=t.reserva_id WHERE r.tenant_id=? AND (r.id=? OR r.grupo_id=?) AND t.status IN ('Pago','Aprovado')",[tenant_id,reserva_id,reservation.grupo_id]);
 if(!rows.length) return {success:false,reason:'no_approved_transaction'};
 for(const tx of rows){
  const expected=targets?.find(target=>target.gateway_ref===tx.gateway_ref);
  if(targets&&!expected) continue;
  const selected=await db.transaction(async()=>{
   const credit=await db.getAsync('SELECT * FROM GatewayCredits WHERE gateway_ref=?',[tx.gateway_ref]);
   if(!credit) return null;
   const prior=await db.getAsync("SELECT amount_cents FROM RefundIntents WHERE id=?",['provider:'+tx.gateway_ref]);
   const amount=credit.amount_cents-(prior?.amount_cents||0);
   if(amount<=0) return {done:true};
   if(expected && (expected.amount!==amount || expected.total!==credit.amount_cents)) return {changed:true};
   const open=await db.getAsync("SELECT * FROM RefundIntents WHERE gateway_ref=? AND state IN ('pending','unknown')",[tx.gateway_ref]);
   if(open){
    if(open.state==='pending'&&Date.now()-open.created<30000)return {busy:true};
    await db.runAsync("UPDATE RefundIntents SET state='pending',created=? WHERE id=?",[Date.now(),open.id]);
    return {id:open.id,amount:open.amount_cents,total:credit.amount_cents};
   }
   const id=require('../utils/security').secret();
   await db.runAsync("INSERT INTO RefundIntents(id,gateway_ref,amount_cents,state,response_json,created) VALUES(?,?,?,'pending',?,?)",[id,tx.gateway_ref,amount,JSON.stringify({target_total_cents:credit.amount_cents}),Date.now()]);
   return {id,amount,total:credit.amount_cents};
  });
  if(!selected||selected.busy) return {success:false,reason:'pending_reconciliation'};
  if(selected.changed) return {success:false,reason:'balance_changed'};
  if(selected.done) continue;
  try{
   const refund = orders.isOrderId(tx.gateway_ref)
     ? await refundOrder(tx.gateway_ref, selected)
     : await refundLegacyPayment(tx.gateway_ref, token, selected);
   await db.transaction(async()=>{
    await require('./paymentLedgerService').reverse(tx.gateway_ref,selected.total);
    await db.runAsync("UPDATE RefundIntents SET state='completed',response_json=? WHERE id=?",[JSON.stringify({id:refund.id,status:refund.status}),selected.id]);
   });
  }catch(e){
   await db.runAsync("UPDATE RefundIntents SET state='unknown' WHERE id=?",[selected.id]);
   return {success:false,reason:'pending_reconciliation'};
  }
 }
 return {success:true};
};

async function refundLegacyPayment(reference, token, selected) {
  if (!token) throw new Error('Refund unconfirmed');
  const response = await fetch('https://api.mercadopago.com/v1/payments/' + encodeURIComponent(reference) + '/refunds', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Idempotency-Key': selected.id },
    body: JSON.stringify({ amount: selected.amount / 100 }),
  });
  const refund = await response.json();
  if (!response.ok || refund.status !== 'approved' || String(refund.payment_id) !== String(reference) ||
      require('../utils/security').cents(refund.amount) !== selected.amount) throw new Error('Refund unconfirmed');
  return refund;
}

async function refundOrder(reference, selected) {
  const context = await resolverContextoWebhookMercadoPago(reference);
  if (!context?.orderConfig || Number(context.valor) !== selected.total) throw new Error('Orders refund unconfirmed');
  return orders.refund(context.orderConfig, reference, context.intent_id, selected);
}

const {withIntent}=require('./paymentIntentService');
const criarCobrancaPix=(id,valor,tenant,options)=>withIntent('Pix',id,valor,tenant,key=>criarCobrancaPixRaw(id,valor,tenant,key,options));
const criarCobrancaCartao=(id,valor,card,tenant,{ publicCheckout = false } = {})=>withIntent('Cartao',id,valor,tenant,
  key=>criarCobrancaCartaoRaw(id,valor,card,tenant,key,publicCheckout));
const criarCobrancaMaquineta=(id,valor,tenant)=>withIntent('Maquineta',id,valor,tenant,key=>criarCobrancaMaquinetaRaw(id,valor,tenant,key));

async function consultarContaGateway(accessToken) {
  const response = await fetch('https://api.mercadopago.com/users/me', {
    headers: { 'Authorization': `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    if (response.status === 429 || response.status >= 500) {
      throw require('../utils/security').httpError(503, 'Consulta temporariamente indisponível no provedor de pagamentos.');
    }
    throw require('../utils/security').httpError(400, 'Credencial do gateway inválida ou sem acesso à conta.');
  }

  const account = await response.json();
  const accountId = String(account?.id ?? '').trim();
  if (!/^\d+$/.test(accountId)) {
    throw require('../utils/security').httpError(400, 'O provedor não retornou uma conta recebedora válida.');
  }
  return accountId;
}

async function resolverContextoWebhookMercadoPago(paymentId) {
  const tx = await db.getAsync(`
    SELECT t.gateway_ref, t.reserva_id, t.valor, r.tenant_id,
           a.gateway_access_token, a.gateway_user_id,
           i.id AS intent_id, i.amount_cents AS intent_amount_cents,
           i.tenant_id AS intent_tenant_id, i.reserva_id AS intent_reserva_id,
           i.state AS intent_state, i.receiver_id AS intent_receiver, i.credential_fingerprint, i.provider AS intent_provider,
           i.method, i.card_live_mode
    FROM TransacoesGateway t
    JOIN Reservas r ON r.id = t.reserva_id
    JOIN Arenas a ON a.id = r.tenant_id
    LEFT JOIN PaymentIntents i ON i.gateway_ref = t.gateway_ref
    WHERE t.gateway_ref = ?
  `, [paymentId]);
  if (!tx?.intent_id ||
      Number(tx.intent_amount_cents) !== Number(tx.valor) ||
      Number(tx.intent_tenant_id) !== Number(tx.tenant_id) ||
      Number(tx.intent_reserva_id) !== Number(tx.reserva_id)) return null;

  if (orders.isOrderId(paymentId)) {
    const orderConfig = orders.settings(tx.tenant_id);
    if (tx.intent_provider !== orders.provider || !orderConfig || tx.intent_receiver !== orderConfig.seller ||
        tx.credential_fingerprint !== orderConfig.fingerprint) return null;
    return { ...tx, orderConfig };
  }
  if (tx.intent_provider || !tx.gateway_access_token?.trim()) return null;
  const token = require('../utils/security').decrypt(tx.gateway_access_token.trim());
  if (tx.credential_fingerprint && tx.credential_fingerprint !== require('../utils/security').hash(token)) return null;
  if (tx.intent_receiver && tx.gateway_user_id && String(tx.intent_receiver) !== String(tx.gateway_user_id)) return null;
  if (!tx.gateway_user_id) {
    tx.gateway_user_id = await consultarContaGateway(token);
    await db.runAsync(`
      UPDATE Arenas
      SET gateway_user_id = ?
      WHERE id = ?
        AND gateway_access_token = ?
        AND (gateway_user_id IS NULL OR TRIM(gateway_user_id) = '')
    `, [tx.gateway_user_id, tx.tenant_id, tx.gateway_access_token]);
  }
  return { ...tx, token };
}

async function findCardIntent(intentId, tenantId) {
  return db.getAsync(`SELECT i.*, a.gateway_access_token, a.gateway_user_id
    FROM PaymentIntents i JOIN Arenas a ON a.id=i.tenant_id
    WHERE i.id=? AND i.method='Cartao' AND (? IS NULL OR i.tenant_id=?)`, [intentId, tenantId ?? null, tenantId ?? null]);
}

function cardToken(intent) {
  if (!intent?.receiver_id || ![0, 1].includes(intent.card_live_mode) || !intent.gateway_access_token?.trim()) return null;
  const token = decrypt(intent.gateway_access_token.trim());
  if (hash(token) !== intent.credential_fingerprint || (intent.gateway_user_id && String(intent.gateway_user_id) !== intent.receiver_id)) return null;
  return token;
}

function cardMatches(payment, paymentId, intent) {
  return Boolean(intent && [0, 1].includes(intent.card_live_mode) && payment && /^\d{1,24}$/.test(paymentId) &&
    String(payment.id) === paymentId && pixPayment.matches(payment, { amount: intent.amount_cents, receiver: intent.receiver_id, reference: intent.id }) &&
    payment.payment_type_id === 'credit_card' && payment.live_mode === Boolean(intent.card_live_mode));
}

async function bindCardPayment(intent, paymentId, payment) {
  return db.transaction(async () => {
    const current = await findCardIntent(intent.id, intent.tenant_id);
    if (!cardToken(current) || !cardMatches(payment, paymentId, current) || (current.gateway_ref && current.gateway_ref !== paymentId)) return null;
    const reservation = await db.getAsync('SELECT * FROM Reservas WHERE id=?', [current.reserva_id]);
    if (reservation?.tenant_id !== current.tenant_id || (reservation.grupo_id || 'reservation:' + current.reserva_id) !== current.scope) return null;
    if (!current.gateway_ref) {
      if (!['creating', 'pending', 'unknown'].includes(current.state)) return null;
      if (await db.getAsync('SELECT 1 FROM PaymentIntents WHERE gateway_ref=? UNION SELECT 1 FROM TransacoesGateway WHERE gateway_ref=?', [paymentId, paymentId])) return null;
      await db.runAsync(`INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo)
        VALUES(?,?,?,'Pendente','Cartao')`, [current.reserva_id, paymentId, current.amount_cents]);
      await db.runAsync(`UPDATE PaymentIntents SET gateway_ref=?,state='pending',response_json=?,updated=?,next_reconcile=NULL WHERE id=?`,
        [paymentId, JSON.stringify({ gateway_ref: paymentId, status: payment.status }), Date.now(), current.id]);
    }
    const outcome = await applyProviderPayment(paymentId, payment, { valor: current.amount_cents });
    if (outcome.state === 'failed') {
      const ledger = require('./paymentLedgerService');
      const members = await ledger.scopeReservations(reservation);
      if (current.card_public_checkout && members.every(member => ['Pendente', 'Cancelamento pendente', 'Cancelada'].includes(member.status))) {
        await require('./bookingCancellationService').requestCancellation([reservation.id], {
          tenantId: current.tenant_id, onlyUnpaid: true, reason: 'Pagamento com cartão recusado',
        });
      } else {
        for (const member of members) {
          if (member.status === 'Cancelamento pendente') await ledger.recompute(member.id);
        }
      }
    }
    return outcome;
  });
}

async function reconcileCardById(intentId, paymentId, tenantId) {
  if (!/^\d{1,24}$/.test(paymentId)) return { state: 'blocked', reason: 'invalid_id' };
  const intent = await findCardIntent(intentId, tenantId);
  const token = cardToken(intent);
  if (!token) return { state: 'blocked', reason: 'account_unverified' };
  if (intent.gateway_ref && intent.gateway_ref !== paymentId) return { state: 'blocked', reason: 'different_payment' };
  const response = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
    headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (response.status === 401 || response.status === 403) return { state: 'blocked', reason: 'provider_credentials' };
  if (response.status === 404) return { state: 'pending', reason: 'payment_not_found' };
  if (!response.ok) throw httpError(503, 'Não foi possível consultar o pagamento no provedor.');
  const payment = await response.json();
  if (!cardMatches(payment, paymentId, intent)) return { state: 'blocked', reason: 'payment_mismatch' };
  return await bindCardPayment(intent, paymentId, payment) || { state: 'blocked', reason: 'payment_conflict' };
}

async function enqueueCardNotification(intentId, paymentId) {
  if (typeof intentId !== 'string' || !/^[\w-]{43}$/.test(intentId) || !/^\d{1,24}$/.test(paymentId)) return;
  const now = Date.now();
  await db.runAsync(`INSERT OR IGNORE INTO CardPaymentNotifications(intent_id,payment_id,received,next_attempt)
    SELECT id,?,?,? FROM PaymentIntents WHERE id=? AND method='Cartao' AND card_live_mode IS NOT NULL
      AND state IN ('creating','pending','unknown') AND (gateway_ref IS NULL OR gateway_ref=?)`,
  [paymentId, now, now, intentId, paymentId]);
}

async function reconciliarPagamentoSemReferencia(intentId) {
  const intent = await db.getAsync(`
    SELECT i.*, a.gateway_access_token, a.gateway_user_id
    FROM PaymentIntents i
    JOIN Arenas a ON a.id = i.tenant_id
    WHERE i.id = ?
      AND i.state IN ('creating','pending','unknown')
      AND (i.gateway_ref IS NULL OR TRIM(i.gateway_ref) = '')
  `, [intentId]);
  if (!intent) return { state: 'blocked' };
  if (intent.provider === orders.provider) {
    const config = orders.settings(intent.tenant_id);
    if (!config || config.fingerprint !== intent.credential_fingerprint || config.seller !== intent.receiver_id) return { state: 'blocked' };
    const found = await orders.search(config, intent);
    if (!found.length) return { state: 'pending' };
    if (found.length !== 1 || !orders.isOrderId(found[0].id)) return { state: 'blocked' };
    const payment = await orders.get(config, found[0].id, intent.amount_cents, intent.id);
    await storeOrder(intent.id, intent.reserva_id, intent.amount_cents, payment);
    return applyProviderPayment(payment.id, payment, { valor: intent.amount_cents });
  }
  if (intent.method === 'Cartao' && !cardToken(intent)) return { state: 'blocked', reason: 'account_unverified' };
  if (!intent.gateway_access_token?.trim()) return { state: 'blocked' };

  const token = require('../utils/security').decrypt(intent.gateway_access_token.trim());
  if (intent.credential_fingerprint && intent.credential_fingerprint !== require('../utils/security').hash(token)) return { state: 'blocked' };
  if (intent.receiver_id && intent.gateway_user_id && String(intent.receiver_id) !== String(intent.gateway_user_id)) return { state: 'blocked' };
  if (!intent.gateway_user_id) {
    intent.gateway_user_id = await consultarContaGateway(token);
    await db.runAsync(`
      UPDATE Arenas SET gateway_user_id = ?
      WHERE id = ? AND gateway_access_token = ?
        AND (gateway_user_id IS NULL OR TRIM(gateway_user_id) = '')
    `, [intent.gateway_user_id, intent.tenant_id, intent.gateway_access_token]);
  }

  const searchUrl = 'https://api.mercadopago.com/v1/payments/search' +
    `?sort=date_created&criteria=desc&external_reference=${encodeURIComponent(intent.id)}&limit=10`;
  const response = await fetch(searchUrl, {
    headers: { 'Authorization': `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (intent.method === 'Cartao' && [401, 403].includes(response.status)) return { state: 'blocked', reason: 'provider_credentials' };
    const status = response.status === 429 || response.status >= 500 ? 503 : 502;
    throw require('../utils/security').httpError(status, 'Não foi possível pesquisar o pagamento no provedor.');
  }

  const search = await response.json();
  const matches = Array.isArray(search.results)
    ? search.results.filter(payment => String(payment.external_reference) === intent.id)
    : [];
  if (matches.length === 0) return { state: 'pending', reason: 'payment_not_found' };
  if (matches.length !== 1) return { state: 'blocked', reason: 'multiple_payments' };

  const payment = matches[0];
  const paymentId = String(payment.id ?? '').trim();
  if (intent.method === 'Cartao') {
    if (!cardMatches(payment, paymentId, intent)) return { state: 'blocked', reason: 'payment_mismatch' };
    return reconcileCardById(intent.id, paymentId, intent.tenant_id);
  }
  if (!/^\d+$/.test(paymentId)) return { state: 'blocked' };
  if (!pixPayment.matches(payment, { amount: intent.amount_cents, receiver: intent.receiver_id || intent.gateway_user_id, reference: intent.id })) return { state: 'blocked' };

  await db.transaction(async () => {
    const existing = await db.getAsync('SELECT reserva_id,valor FROM TransacoesGateway WHERE gateway_ref=?', [paymentId]);
    if (existing && (Number(existing.reserva_id) !== Number(intent.reserva_id) || Number(existing.valor) !== Number(intent.amount_cents))) {
      throw require('../utils/security').httpError(409, 'Pagamento já vinculado a outra cobrança.');
    }
    if (!existing) {
      await db.runAsync(
        "INSERT INTO TransacoesGateway(reserva_id,gateway_ref,valor,status,metodo) VALUES(?,?,?,'Pendente',?)",
        [intent.reserva_id, paymentId, intent.amount_cents, intent.method]
      );
    }
    let recovered = { gateway_ref: paymentId, recovered: true };
    try { recovered = { ...recovered, ...pixPayment.pixResponse(payment) }; } catch { /* Settlement can recover a payment without an active QR. */ }
    await db.runAsync(
      "UPDATE PaymentIntents SET gateway_ref=?,state='pending',response_json=?,expires_at=?,updated=? WHERE id=? AND state IN ('creating','pending','unknown') AND (gateway_ref IS NULL OR TRIM(gateway_ref)='')",
      [paymentId, JSON.stringify(recovered), recovered.expira_em || null, Date.now(), intent.id]
    );
  });

  const context = await resolverContextoWebhookMercadoPago(paymentId);
  if (!context) return { state: 'blocked' };
  return liquidarWebhookMercadoPago(paymentId, context);
}

function matchesPayment(payment, paymentId, context) {
  return String(payment.id) === paymentId && payment.currency_id === 'BRL' &&
    Number.isFinite(Number(payment.transaction_amount)) &&
    require('../utils/security').cents(payment.transaction_amount) === Number(context.valor) &&
    String(payment.collector_id) === String(context.gateway_user_id);
}

async function liquidarWebhookMercadoPago(paymentId, context) {
  if (!context || !paymentId) return { state: 'blocked' };
  const safePaymentId = String(paymentId).trim();
  if (context.method === 'Cartao' && context.card_live_mode !== null) {
    return reconcileCardById(context.intent_id, safePaymentId, context.tenant_id);
  }
  if (orders.isOrderId(safePaymentId) && context.orderConfig) {
    const order = await orders.get(context.orderConfig, safePaymentId, Number(context.valor), context.intent_id);
    return applyProviderPayment(safePaymentId, order, context);
  }
  if (!/^\d+$/.test(safePaymentId)) return { state: 'blocked' };
  const encodedPaymentId = encodeURIComponent(safePaymentId);

  const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${encodedPaymentId}`, {
    headers: { 'Authorization': `Bearer ${context.token}` }
  });
  if (!mpRes.ok) {
    const status = mpRes.status === 429 || mpRes.status >= 500 ? 503 : 502;
    throw require('../utils/security').httpError(status, 'Não foi possível confirmar o pagamento no provedor.');
  }

  const mpData = await mpRes.json();
  if (!matchesPayment(mpData, safePaymentId, context)) {
    logger.warn('[Gateway Webhook] Pagamento consultado diverge da transação/intenção; crédito bloqueado.');
    return { state: 'blocked' };
  }
  return applyProviderPayment(safePaymentId, mpData, context);
}

async function applyProviderPayment(safePaymentId, mpData, context) {
  if (['refunded','charged_back'].includes(mpData.status) || Number(mpData.transaction_amount_refunded) > 0) {
    const refundedAmount = Number(mpData.transaction_amount_refunded) > 0
      ? require('../utils/security').cents(mpData.transaction_amount_refunded)
      : Number(context.valor);
    if (!Number.isSafeInteger(refundedAmount) || refundedAmount <= 0 || refundedAmount > Number(context.valor)) {
      logger.warn('[Gateway Webhook] Valor de estorno divergente; reversão bloqueada.');
      return { state: 'blocked' };
    }
    // A refund can be the first notification we receive. Record the verified
    // original credit and its reversal atomically, preserving both audit entries.
    // Legacy paid transactions without a ledger credit still require review.
    await db.transaction(async () => {
      await processarLiquidacao(safePaymentId, { valor_pago: Number(context.valor) });
      await require('./paymentLedgerService').reverse(safePaymentId, refundedAmount);
    });
    if (refundedAmount === Number(context.valor)) {
      await db.runAsync(
        "UPDATE RefundIntents SET state='completed',response_json=? WHERE gateway_ref=? AND state IN ('pending','unknown')",
        [JSON.stringify({ status: mpData.status, amount_cents: refundedAmount }), safePaymentId]
      );
    }
    if (mpData.status === 'charged_back') {
      await db.runAsync("UPDATE TransacoesGateway SET status='Chargeback',atualizado_em=CURRENT_TIMESTAMP WHERE gateway_ref=?", [safePaymentId]);
    }
    return { state: 'completed', provider_status: mpData.status };
  }

  if (mpData.status === 'approved') {
    const payload = {};
    if (mpData.pos_id) payload.device_id = mpData.pos_id;
    payload.valor_pago = require('../utils/security').cents(mpData.transaction_amount);
    await processarLiquidacao(safePaymentId, payload);
    return { state: 'completed', provider_status: mpData.status };
  }

  if (['rejected', 'cancelled'].includes(mpData.status)) {
    const transactionStatus = mpData.status === 'rejected'
      ? 'Rejeitado'
      : mpData.status_detail === 'expired' ? 'Expirado' : 'Cancelado';
    const failed = await db.transaction(async () => {
      if (await db.getAsync('SELECT 1 FROM GatewayCredits WHERE gateway_ref=?', [safePaymentId])) return false;
      await db.runAsync("UPDATE TransacoesGateway SET status=?,atualizado_em=CURRENT_TIMESTAMP WHERE gateway_ref=? AND status NOT IN ('Pago','Estornado','Chargeback')", [transactionStatus, safePaymentId]);
      await db.runAsync("UPDATE PaymentIntents SET state='failed',response_json=?,updated=? WHERE gateway_ref=? AND state IN ('creating','pending','unknown')", [JSON.stringify({ status: mpData.status, status_detail: mpData.status_detail || null }), Date.now(), safePaymentId]);
      return true;
    });
    return { state: failed ? 'failed' : 'completed', provider_status: mpData.status };
  }

  return { state: 'pending', provider_status: mpData.status };
}

async function reconciliarEstornoMercadoPago(refundIntentId) {
  const intent = await db.getAsync(
    "SELECT * FROM RefundIntents WHERE id=? AND state IN ('pending','unknown')",
    [refundIntentId]
  );
  if (!intent) return { state: 'ignored' };

  const safePaymentId = String(intent.gateway_ref || '').trim();
  if (orders.isOrderId(safePaymentId)) {
    const credit = await db.getAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', [safePaymentId]);
    if (!credit) return { state: 'blocked' };
    const selected = { id: intent.id, amount: intent.amount_cents, total: credit.amount_cents };
    const payment = await refundOrder(safePaymentId, selected);
    return applyProviderPayment(safePaymentId, payment, { valor: selected.total });
  }
  if (!/^\d+$/.test(safePaymentId)) return { state: 'blocked' };
  const context = await resolverContextoWebhookMercadoPago(safePaymentId);
  if (!context) return { state: 'blocked' };

  const refundResponse = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(safePaymentId)}/refunds`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${context.token}`,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': intent.id
    },
    body: JSON.stringify({ amount: Number(intent.amount_cents) / 100 })
  });

  if (!refundResponse.ok) {
    if (refundResponse.status === 429 || refundResponse.status >= 500) {
      throw require('../utils/security').httpError(503, 'Reconciliação de estorno temporariamente indisponível.');
    }
    // A failed retry does not prove that the original request was rejected.
    // Keep its key reserved until the provider confirms the financial outcome.
    await db.runAsync("UPDATE RefundIntents SET state='unknown' WHERE id=?", [intent.id]);
    return { state: 'blocked' };
  }

  const refund = await refundResponse.json();
  const amountCents = Number.isFinite(Number(refund.amount)) ? require('../utils/security').cents(refund.amount) : NaN;
  if (String(refund.payment_id) !== safePaymentId || amountCents !== Number(intent.amount_cents)) {
    logger.warn('[Reconciliação] Resposta de estorno divergente; reversão bloqueada.');
    return { state: 'blocked' };
  }

  if (refund.status === 'approved') {
    const credit = await db.getAsync('SELECT amount_cents FROM GatewayCredits WHERE gateway_ref=?', [safePaymentId]);
    const previous = await db.getAsync("SELECT response_json FROM RefundIntents WHERE id=?", ['provider:' + safePaymentId]);
    const alreadyReversed = previous ? Number(previous.response_json) : 0;
    // These intents request the full remaining payment. A webhook may already
    // have applied this refund; adding its amount again would double-reverse it.
    const desiredTotal = Number(credit?.amount_cents || 0);
    if (!credit) return { state: 'blocked' };
    if (desiredTotal > alreadyReversed) {
      await require('./paymentLedgerService').reverse(safePaymentId, desiredTotal);
    }
    await db.runAsync("UPDATE RefundIntents SET state='completed',response_json=? WHERE id=?", [JSON.stringify({ id: refund.id, status: refund.status, amount_cents: amountCents }), intent.id]);
    return { state: 'completed' };
  }

  if (['rejected', 'cancelled'].includes(refund.status)) {
    await db.runAsync("UPDATE RefundIntents SET state='failed',response_json=? WHERE id=?", [JSON.stringify({ id: refund.id, status: refund.status }), intent.id]);
    return { state: 'failed' };
  }

  await db.runAsync("UPDATE RefundIntents SET state='pending',response_json=? WHERE id=?", [JSON.stringify({ id: refund.id, status: refund.status || 'pending' }), intent.id]);
  return { state: 'pending' };
}

module.exports = {
  reconcileCardById,
  enqueueCardNotification,
  criarCobrancaPix,
  criarCobrancaCartao,
  criarCobrancaMaquineta,
  processarLiquidacao,
  estornarPagamentoPix,
  consultarContaGateway,
  resolverContextoWebhookMercadoPago,
  reconciliarPagamentoSemReferencia,
  liquidarWebhookMercadoPago,
  reconciliarEstornoMercadoPago
};
