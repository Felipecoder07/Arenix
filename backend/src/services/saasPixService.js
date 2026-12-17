const db = require('../config/database');
const { fetch } = require('../utils/providerHttp');
const { cents, hash, secret, httpError } = require('../utils/security');
const { paymentError, readPaymentResponse, normalizePaymentError } = require('../utils/paymentProviderError');
const pix = require('../utils/pixPayment');
const orders = require('./mercadoPagoOrdersSandbox');
const pendingStates = ['creating', 'unknown', 'pending'];
const retryInterval = 30000;

async function masterReceiver(token) {
  const row = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave='mp_master_identity'");
  let cached;
  try { cached = JSON.parse(row?.valor || 'null'); } catch { /* Refresh invalid cache. */ }
  const fingerprint = hash(token);
  if (cached?.fingerprint === fingerprint && /^\d+$/.test(cached.id)) return cached.id;
  const id = await require('./gatewayService').consultarContaGateway(token);
  await db.runAsync("INSERT INTO ConfiguracoesSaaS(chave,valor) VALUES('mp_master_identity',?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
    [JSON.stringify({ id, fingerprint })]);
  return id;
}
async function savePayment(attempt, payment) {
  const matches = attempt.provider === orders.provider
    ? orders.isOrderId(payment.id) && ordersPaymentMatches(attempt, payment)
    : pix.matches(payment, { amount: attempt.amount_cents, receiver: attempt.receiver_id, reference: attempt.legacy ? null : attempt.id });
  if (!matches) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  if (attempt.gateway_ref && String(payment.id) !== String(attempt.gateway_ref)) {
    throw paymentError('PIX_INVOICE_REFERENCE_MISMATCH');
  }
  const ref = String(payment.id);
  let response = null;
  try { response = pix.pixResponse(payment); } catch { /* Final payments have no usable QR. */ }
  await db.transaction(async () => {
    const invoice = await db.getAsync('SELECT * FROM FaturasSaaS WHERE id=? AND tenant_id=?', [attempt.invoice_id, attempt.tenant_id]);
    if (!invoice || invoice.valor !== attempt.amount_cents || (invoice.gateway_ref && invoice.gateway_ref !== ref)) {
      throw httpError(409, 'Fatura alterada durante a emissão. Consulte o pagamento antes de tentar novamente.');
    }
    if (invoice.status === 'Paga' && invoice.metodo_pagamento === 'Manual') {
      throw paymentError('PIX_MANUAL_SETTLEMENT_REVIEW');
    }
    if (invoice.cancelada_por_encerramento) response = null;
    if (response && (!['Pendente','Atrasada'].includes(invoice.status) || invoice.gateway_estornado_ref === ref)) {
      throw httpError(409, 'Fatura alterada durante a emissão. Consulte o pagamento.');
    }
    await db.runAsync(`UPDATE FaturasSaaS SET gateway_ref=?,copia_cola=COALESCE(?,copia_cola),
      qr_expira_em=COALESCE(?,qr_expira_em),metodo_pagamento='Pix Online' WHERE id=?`,
    [ref, response?.copia_cola || null, response?.expira_em || null, invoice.id]);
    const state = payment.status === 'approved' ? 'paid'
      : ['refunded','charged_back'].includes(payment.status) ? 'refunded'
        : ['rejected','cancelled'].includes(payment.status) ? 'failed' : 'pending';
    await db.runAsync(`UPDATE SaasPixAttempts SET gateway_ref=?,response_json=?,provider_status=?,diagnostic_json=NULL,state=CASE
      WHEN state='refunded' THEN state WHEN ?='refunded' THEN 'refunded'
      WHEN state='paid' THEN state ELSE ? END,updated=?
      WHERE id=?`, [ref, response ? JSON.stringify(response) : null, providerStatus(payment.status), state, state, Date.now(), attempt.id]);
    if (payment.status === 'approved') await require('./saasBillingService').liquidarFaturaSaaS(ref, payment);
    if (['refunded','charged_back'].includes(payment.status)) await require('./saasSettlementService').registrarEstorno(ref, payment);
  });
  return response;
}
async function recordFailure(attempt, error) {
  const failure = normalizePaymentError(error, attempt.id);
  const definitive = failure.outcome === 'definitive_rejection' && !attempt.legacy && attempt.state === 'creating';
  await db.runAsync(`UPDATE SaasPixAttempts SET state=CASE WHEN state IN ('pending','paid') THEN state ELSE ? END,diagnostic_json=?,updated=?
    WHERE id=? AND state IN ('creating','unknown','pending','paid')`,
  [definitive ? 'failed' : 'unknown', JSON.stringify(failure.diagnostic), Date.now(), attempt.id]);
  require('../utils/safeLogger').payment(failure.diagnostic);
  // Preserve trusted local conflicts while retaining the attempt for review.
  return error.status === 409 && !error.paymentCode ? error : failure;
}
async function validateReceiver(attempt, token) {
  if (!token || !attempt.receiver_id || (attempt.credential_fingerprint !== hash(token) &&
      String(await masterReceiver(token)) !== String(attempt.receiver_id))) {
    throw paymentError('PIX_RECONCILIATION_PENDING');
  }
}

function ordersConfig(attempt) {
  const config = orders.settings(attempt.tenant_id, 'saas');
  if (!config || config.fingerprint !== attempt.credential_fingerprint || config.seller !== attempt.receiver_id) {
    throw paymentError('PIX_RECONCILIATION_PENDING');
  }
  return config;
}

function ordersPaymentMatches(attempt, payment) {
  return payment.external_reference === attempt.id && payment.currency_id === 'BRL' &&
    String(payment.collector_id) === attempt.receiver_id && cents(payment.transaction_amount) === attempt.amount_cents;
}

async function verifyInvoiceReceiver(invoice, payment) {
  if (orders.isOrderId(invoice.gateway_ref)) {
    const attempt = await latestAttempt(invoice.id);
    return attempt?.provider === orders.provider && attempt.tenant_id === invoice.tenant_id &&
      attempt.gateway_ref === invoice.gateway_ref && ordersPaymentMatches(attempt, payment) && Boolean(ordersConfig(attempt));
  }
  const token = await require('./saasBillingService').getMasterAccessToken();
  return Boolean(token && String(payment.collector_id) === await masterReceiver(token));
}

async function reconcile(attempt) {
  if (attempt.provider === orders.provider) {
    const config = ordersConfig(attempt);
    let ref = attempt.gateway_ref;
    if (!ref) {
      const found = await orders.search(config, attempt);
      if (found.length !== 1) throw paymentError('PIX_RECONCILIATION_PENDING');
      ref = found[0].id;
    }
    return savePayment(attempt, await orders.get(config, ref, attempt.amount_cents, attempt.id));
  }
  const token = await require('./saasBillingService').getMasterAccessToken();
  await validateReceiver(attempt, token);
  let payment;
  if (attempt.gateway_ref) {
    payment = await readPaymentResponse(await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(attempt.gateway_ref)}`,
      { headers: { Authorization: 'Bearer ' + token } }));
  } else if (attempt.legacy) {
    payment = await require('./saasLegacyPixService').findPayment(attempt, token);
  } else {
    const search = await readPaymentResponse(await fetch(`https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(attempt.id)}&limit=10`,
      { headers: { Authorization: 'Bearer ' + token } }));
    const results = Array.isArray(search.results) ? search.results.filter(item => item.external_reference === attempt.id) : [];
    if (results.length !== 1) throw paymentError('PIX_RECONCILIATION_PENDING');
    payment = await readPaymentResponse(await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(results[0].id))}`,
      { headers: { Authorization: 'Bearer ' + token } }));
  }
  return savePayment(attempt, payment);
}
async function consult(invoiceId, { includePaid = false } = {}) {
  await require('../config/securitySchema').ensureSecuritySchema(db);
  const attempt = await latestAttempt(invoiceId);
  if (!attempt || (!pendingStates.includes(attempt.state) && !(includePaid && attempt.state === 'paid' && attempt.gateway_ref)) ||
      Date.now() < nextConsult(attempt)) return attempt;
  const now = Date.now();
  const claim = await db.runAsync(`UPDATE SaasPixAttempts SET next_reconcile=?,last_reconciled=?,reconcile_count=reconcile_count+1
    WHERE id=? AND state=? AND updated=?
      AND (next_reconcile IS NULL OR next_reconcile<=?)`, [now + retryInterval, now, attempt.id, attempt.state, attempt.updated, now]);
  if (claim.changes) {
    try { await reconcile(attempt); }
    catch (error) { await recordFailure({ ...attempt, state: 'unknown' }, error); }
  }
  return db.getAsync('SELECT * FROM SaasPixAttempts WHERE id=?', [attempt.id]);
}

function latestAttempt(invoiceId) {
  return db.getAsync('SELECT * FROM SaasPixAttempts WHERE invoice_id=? ORDER BY created DESC,rowid DESC LIMIT 1', [invoiceId]);
}

async function prepareLegacyLookup(invoiceId) {
  const token = await require('./saasBillingService').getMasterAccessToken();
  if (!token) throw paymentError('PIX_PROVIDER_UNAVAILABLE');
  const receiver = await masterReceiver(token);
  return db.transaction(async () => {
    if (await latestAttempt(invoiceId)) return;
    const invoice = await db.getAsync('SELECT tenant_id, valor, status, gateway_ref, metodo_pagamento FROM FaturasSaaS WHERE id=?', [invoiceId]);
    if (!invoice || !/^\d+$/.test(invoice.gateway_ref || '') ||
        (invoice.status === 'Paga' && invoice.metodo_pagamento === 'Manual') ||
        !['Paga', 'Pendente', 'Atrasada'].includes(invoice.status)) return;
    await db.runAsync(`INSERT INTO SaasPixAttempts (id,invoice_id,tenant_id,amount_cents,receiver_id,
      credential_fingerprint,state,gateway_ref,legacy,created,updated) VALUES(?,?,?,?,?,?,?,?,1,?,0)`,
    ['saas-ref-' + secret(), invoiceId, invoice.tenant_id, invoice.valor, receiver, hash(token),
      invoice.status === 'Paga' ? 'paid' : 'pending', invoice.gateway_ref, Date.now()]);
  });
}

function nextConsult(attempt) {
  return Math.max(attempt.next_reconcile || 0, attempt.updated + retryInterval);
}

function providerStatus(value) {
  return ['pending', 'in_process', 'authorized', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back'].includes(value)
    ? value : null;
}

async function applyProviderNotification(gatewayRef) {
  await require('../config/securitySchema').ensureSecuritySchema(db);
  const invoice = await db.getAsync('SELECT id, status, metodo_pagamento FROM FaturasSaaS WHERE gateway_ref=?', [gatewayRef]);
  const token = await require('./saasBillingService').getMasterAccessToken();
  if (!token) throw paymentError('PIX_PROVIDER_UNAVAILABLE');
  const payment = await readPaymentResponse(await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(gatewayRef)}`,
    { headers: { Authorization: 'Bearer ' + token } }));
  if (String(payment.id) !== gatewayRef) throw paymentError('PIX_PROVIDER_INVALID_RESPONSE');
  const attempt = await db.getAsync(`SELECT * FROM SaasPixAttempts
    WHERE id=? OR gateway_ref=? ORDER BY (id=?) DESC, created DESC LIMIT 1`,
  [payment.external_reference || '', gatewayRef, payment.external_reference || '']);

  if (attempt) {
    // A notification can precede the persistence of gateway_ref after issuing Pix.
    if (invoice && invoice.id !== attempt.invoice_id) {
      throw paymentError('PIX_RECONCILIATION_PENDING');
    }
    try {
      await validateReceiver(attempt, token);
      await savePayment(attempt, payment);
    }
    catch (error) {
      const failure = await recordFailure(attempt, error);
      if (failure.paymentCode !== 'PIX_MANUAL_SETTLEMENT_REVIEW') throw failure;
    }
    return;
  }
  if (!invoice || (invoice.status === 'Paga' && invoice.metodo_pagamento === 'Manual')) return;
  if (payment.status === 'approved') await require('./saasBillingService').liquidarFaturaSaaS(gatewayRef, payment);
  if (['refunded', 'charged_back'].includes(payment.status)) {
    await require('./saasSettlementService').registrarEstorno(gatewayRef, payment);
  }
}

async function applyOrdersNotification(gatewayRef) {
  await require('../config/securitySchema').ensureSecuritySchema(db);
  const attempt = await db.getAsync('SELECT * FROM SaasPixAttempts WHERE provider=? AND gateway_ref=?', [orders.provider, gatewayRef]);
  if (!attempt) throw httpError(503, 'Aguarde o registro da cobrança de teste.');
  try { await reconcile(attempt); }
  catch (error) {
    const failure = await recordFailure(attempt, error);
    if (failure.paymentCode !== 'PIX_MANUAL_SETTLEMENT_REVIEW') throw failure;
  }
}

async function issue(invoice, token) {
  await require('../config/securitySchema').ensureSecuritySchema(db);
  const legacyReceiver = token ? await masterReceiver(token) : null;
  const selected = await db.transaction(async () => {
    const current = await db.getAsync('SELECT status FROM FaturasSaaS WHERE id=?', [invoice.id]);
    if (!['Pendente', 'Atrasada'].includes(current?.status)) throw httpError(409, 'Fatura indisponível para pagamento.');
    const existing = await db.getAsync("SELECT * FROM SaasPixAttempts WHERE invoice_id=? AND state IN ('creating','pending','unknown','paid')", [invoice.id]);
    if (existing) return { existing };
    if (orders.isOrderId(invoice.gateway_ref)) throw paymentError('PIX_RECONCILIATION_PENDING');
    const legacy = Boolean(invoice.gateway_ref || await db.getAsync('SELECT 1 FROM SaasPixLegacyInvoices WHERE invoice_id=?', [invoice.id]));
    const useOrders = !legacy && orders.enabledFor(invoice.tenant_id, 'saas');
    const config = useOrders ? orders.settings(invoice.tenant_id, 'saas') : null;
    if (useOrders && !config) throw paymentError('PIX_PROVIDER_REJECTED', { definitive: true });
    if (!config && !token) throw paymentError('PIX_PROVIDER_UNAVAILABLE');
    const receiver = config ? config.seller : legacyReceiver;
    const id = legacy ? 'saas-invoice-' + invoice.id + '-' + Math.round(invoice.valor * 100) : 'saas-pix-' + secret();
    // A legacy key is never rotated based on an ambiguous historical result.
    if (await db.getAsync('SELECT 1 FROM SaasPixAttempts WHERE id=?', [id])) throw paymentError('PIX_RECONCILIATION_PENDING');
    const payload = config ? orders.payload(id, invoice.valor) : { transaction_amount: invoice.valor / 100,
      description: `Mensalidade SaaS Arenix — Fatura #${invoice.id}`, payment_method_id: 'pix',
      external_reference: id, date_of_expiration: new Date(Date.now() + 86400000).toISOString(),
      payer: { email: invoice.arena_email || 'arena@arenix.com.br' },
      metadata: { fatura_saas_id: invoice.id, tenant_id: invoice.tenant_id, origem: 'saas_billing' } };
    const snapshot = pix.requestSnapshot(payload);
    await db.runAsync(`INSERT INTO SaasPixAttempts(id,invoice_id,tenant_id,amount_cents,receiver_id,credential_fingerprint,
      gateway_ref,request_encrypted,request_hash,legacy,created,updated,provider) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, invoice.id, invoice.tenant_id, invoice.valor, receiver, config ? config.fingerprint : hash(token), invoice.gateway_ref || null,
      snapshot.encrypted, snapshot.hash, Number(legacy), Date.now(), Date.now(), config ? orders.provider : null]);
    return { attempt: await db.getAsync('SELECT * FROM SaasPixAttempts WHERE id=?', [id]), payload, config };
  });
  if (selected.existing) {
    if (selected.existing.amount_cents !== invoice.valor || selected.existing.tenant_id !== invoice.tenant_id) {
      throw normalizePaymentError(paymentError('PIX_RECONCILIATION_PENDING'), selected.existing.id);
    }
    if (selected.existing.provider === orders.provider) ordersConfig(selected.existing);
    else if (!token || String(selected.existing.receiver_id) !== String(legacyReceiver)) {
      throw normalizePaymentError(paymentError('PIX_RECONCILIATION_PENDING'), selected.existing.id);
    }
    const attempt = await consult(invoice.id);
    const current = await db.getAsync('SELECT status FROM FaturasSaaS WHERE id=?', [invoice.id]);
    if (['Pendente', 'Atrasada'].includes(current?.status) && attempt?.state === 'pending' && attempt.response_json) {
      let response;
      try { response = JSON.parse(attempt.response_json); } catch { /* Keep invalid cache blocked. */ }
      if (response?.copia_cola && Date.parse(response.expira_em) > Date.now()) return { ...response, reutilizado: true };
    }
    let code = 'PIX_RECONCILIATION_PENDING';
    try {
      if (JSON.parse(attempt?.diagnostic_json || '{}').category === 'PIX_LEGACY_REVIEW_REQUIRED') code = 'PIX_LEGACY_REVIEW_REQUIRED';
    } catch { /* Keep the conservative default for older diagnostics. */ }
    throw normalizePaymentError(paymentError(code), selected.existing.id);
  }
  const { attempt, payload, config } = selected;
  try {
    let response;
    if (attempt.legacy) response = await reconcile(attempt);
    else if (config) {
      await orders.identify(config);
      response = await savePayment(attempt, await orders.create(config, attempt.id, payload, attempt.amount_cents));
    }
    else {
      const payment = await readPaymentResponse(await fetch('https://api.mercadopago.com/v1/payments', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Idempotency-Key': attempt.id },
        body: JSON.stringify(payload),
      }));
      response = await savePayment(attempt, payment);
    }
    if (!response) throw httpError(409, 'Pix encerrado, expirado ou indisponível. Consulte o pagamento da fatura.');
    return { ...response, reutilizado: Boolean(attempt.legacy) };
  } catch (error) { throw await recordFailure(attempt, error); }
}
module.exports = { issue, consult, masterReceiver, savePayment, latestAttempt, nextConsult, pendingStates, prepareLegacyLookup,
  applyProviderNotification, applyOrdersNotification, verifyInvoiceReceiver };
