const db=require('../config/database');
const {ensureSecuritySchema}=require('../config/securitySchema');
const {httpError,secret}=require('../utils/security');
const {paymentError,normalizePaymentError}=require('../utils/paymentProviderError');
const { isOrderId } = require('./mercadoPagoOrdersSandbox');
function cachedResponse(intent) {
  if (!intent?.response_json || intent.state !== 'pending') return null;
  let response;
  try { response = JSON.parse(intent.response_json); } catch { return null; }
  if (!response?.gateway_ref || response.error) return null;
  if (intent.method === 'Pix' && (!response.copia_cola ||
      (intent.expires_at && !(Date.parse(intent.expires_at) > Date.now())))) return null;
  return response;
}

function validatedPixResponse(intent, balance) {
  const response = cachedResponse(intent);
  const amount = intent?.amount_cents;
  if (!response || typeof response.copia_cola !== 'string' || !response.copia_cola.trim() || response.gateway_ref !== intent.gateway_ref ||
      !Number.isSafeInteger(balance) || !Number.isSafeInteger(amount) || amount <= 0 || amount > balance) return null;

  if (response.gateway_ref.startsWith('PIX_ESTATICO_')) {
    const { lerValorPixEMVCentavos } = require('../utils/pixPayload');
    if (lerValorPixEMVCentavos(response.copia_cola) !== amount) return null;
    return { ...response, manual_confirmation: true, valor_total: amount / 100 };
  }

  const expiry = Math.min(Date.parse(intent.expires_at || response.expira_em),
    Date.parse(response.expira_em || intent.expires_at));
  if ((!/^\d+$/.test(response.gateway_ref) && !isOrderId(response.gateway_ref)) || !(expiry > Date.now())) return null;
  return { ...response, expira_em: new Date(expiry).toISOString(), manual_confirmation: false, valor_total: amount / 100 };
}

async function recoverPix(reservation, intent) {
  const anchor = await db.getAsync('SELECT cliente_id,grupo_id FROM Reservas WHERE id=? AND tenant_id=?',
    [intent.reserva_id, reservation.tenant_id]);
  if (!anchor || anchor.cliente_id !== reservation.cliente_id ||
      (intent.reserva_id !== reservation.id && (!reservation.grupo_id || anchor.grupo_id !== reservation.grupo_id))) return null;
  const balance = await require('./paymentLedgerService').pixBalanceCents(reservation);
  return validatedPixResponse(intent, balance);
}
async function withIntent(method,reservationId,value,tenantId,create) {
  await ensureSecuritySchema(db);
  // Callers pass integer centavos, matching Reservations, Pagamentos and the gateway API.
  const amount=Number(value);
  if(!Number.isSafeInteger(amount)||amount<=0) throw httpError(400,'Valor monetário inválido.');
  const selected=await db.transaction(async()=>{
    await require('./arenaClosureService').assertOpen(tenantId);
    const reservation=await db.getAsync('SELECT * FROM Reservas WHERE id=? AND tenant_id=?',[reservationId,tenantId]);
    if(!reservation||['Cancelada','Cancelamento pendente'].includes(reservation.status)) throw httpError(400,'Reserva indisponível para pagamento.');
    const scope=reservation.grupo_id||'reservation:'+reservation.id;
    if (await db.getAsync(`SELECT 1 FROM PaymentIntents WHERE tenant_id=? AND scope=? AND method<>?
      AND (method='Cartao' OR ?='Cartao') AND state IN ('creating','pending','unknown')`, [tenantId,scope,method,method])) {
      throw httpError(409, 'Existe um pagamento em processamento para esta reserva. Acompanhe a confirmação antes de pagar novamente.');
    }
    const existing=await db.getAsync("SELECT * FROM PaymentIntents WHERE tenant_id=? AND scope=? AND method=? AND state IN ('creating','pending','unknown')",[tenantId,scope,method]);
    if(existing) {
      if(existing.amount_cents!==amount && method!=='Pix') throw httpError(409,'Já existe uma cobrança em andamento para este pedido.');
      const cached = existing.amount_cents===amount && (method==='Pix'
        ? await recoverPix(reservation, existing) : cachedResponse(existing));
      if(cached) return {cached};
      // Age is not proof of failure. Never POST again from a request/polling path.
      // The outbox recovers the original operation by its reference.
      throw normalizePaymentError(paymentError('PIX_RECONCILIATION_PENDING'), existing.id);
    }
    const ledger = require('./paymentLedgerService');
    const rows=await ledger.scopeReservations(reservation);
    if(rows.some(r=>['Cancelada','Cancelamento pendente'].includes(r.status))) throw httpError(409,'Pedido contém reserva cancelada.');
    if (method === 'Cartao' && rows.some(row => row.pix_copia_cola)) {
      throw httpError(409, 'Esta reserva já tem um Pix emitido. Verifique o pagamento antes de cobrar no cartão.');
    }
    let balance;
    if (method === 'Pix') {
      balance = await ledger.pixBalanceCents(reservation);
      if (balance === null) throw httpError(409,'Saldo da reserva inválido; é necessária uma conciliação.');
    } else {
      balance=0;
      for(const r of rows) {
        const paid=await db.getAsync('SELECT COALESCE(SUM(valor),0) AS total FROM Pagamentos WHERE reserva_id=?',[r.id]);
        const totalCents=Number(r.valor_total),paidCents=Number(paid.total);
        if(!Number.isSafeInteger(totalCents)||totalCents<=0||!Number.isSafeInteger(paidCents)||paidCents<0) throw httpError(409,'Saldo da reserva inválido; é necessária uma conciliação.');
        balance+=Math.max(0,totalCents-paidCents);
      }
    }
    if(amount>balance) throw httpError(400,'Valor acima do saldo do pedido.');
    const id=secret();
    await db.runAsync('INSERT INTO PaymentIntents(id,tenant_id,reserva_id,scope,method,amount_cents,created,updated) VALUES(?,?,?,?,?,?,?,?)',[id,tenantId,reservationId,scope,method,amount,Date.now(),Date.now()]);
    return {id};
  });
  if(selected.cached) return selected.cached;
  try {
    const response=await create(selected.id);
    const responseState = ['rejected','cancelled'].includes(response.status) ? 'failed' : 'pending';
    await db.runAsync("UPDATE PaymentIntents SET state=CASE WHEN state='paid' OR EXISTS(SELECT 1 FROM TransacoesGateway t WHERE t.gateway_ref=? AND t.status IN ('Pago','Estornado','Chargeback')) THEN 'paid' ELSE ? END,gateway_ref=?,response_json=?,updated=? WHERE id=? AND state IN ('creating','pending','unknown','paid')",[response.gateway_ref,responseState,response.gateway_ref,JSON.stringify(response),Date.now(),selected.id]);
    await require('./arenaClosureService').assertOpen(tenantId);
    if (method === 'Pix') {
      const pix = await db.transaction(async () => {
        const intent = await db.getAsync('SELECT * FROM PaymentIntents WHERE id=?', [selected.id]);
        const current = await db.getAsync('SELECT * FROM Reservas WHERE id=? AND tenant_id=?', [reservationId, tenantId]);
        if (!intent || !current || current.status_pagamento === 'Pago' ||
            ['Cancelada', 'Cancelamento pendente'].includes(current.status)) return null;
        return recoverPix(current, intent);
      });
      if (!pix) throw paymentError('PIX_RECONCILIATION_PENDING');
      return pix;
    }
    return response;
  } catch(error) {
    const failure = method === 'Pix' ? normalizePaymentError(error, selected.id) : error;
    const state = failure.outcome === 'definitive_rejection' ? 'failed' : 'unknown';
    await db.runAsync(`UPDATE PaymentIntents SET state=?,diagnostic_json=?,updated=?
      WHERE id=? AND state IN ('creating','unknown') AND NOT EXISTS
      (SELECT 1 FROM TransacoesGateway t WHERE t.gateway_ref=PaymentIntents.gateway_ref AND t.status IN ('Pago','Estornado','Chargeback'))`,
    [state, JSON.stringify(failure.diagnostic || {}), Date.now(), selected.id]);
    require('../utils/safeLogger').payment(failure.diagnostic);
    throw failure;
  }
}
async function getPixIntent(reservationId, tenantId) {
  await ensureSecuritySchema(db);
  const reservation = await db.getAsync('SELECT * FROM Reservas WHERE id=? AND tenant_id=?', [reservationId, tenantId]);
  if (!reservation) throw httpError(404, 'Reserva não encontrada.');
  return db.getAsync(`SELECT i.* FROM PaymentIntents i
    JOIN Reservas r ON r.id=i.reserva_id AND r.tenant_id=i.tenant_id
    WHERE i.tenant_id=? AND i.scope=? AND i.method='Pix'
      AND (r.id=? OR (? != '' AND r.grupo_id=? AND r.cliente_id IS ?))
    ORDER BY i.created DESC,i.rowid DESC LIMIT 1`, [tenantId, reservation.grupo_id || 'reservation:' + reservation.id,
    reservation.id, reservation.grupo_id, reservation.grupo_id, reservation.cliente_id]);
}
async function consultPix(reservationId, tenantId) {
  const intent = await getPixIntent(reservationId, tenantId);
  if (!intent || !['creating','pending','unknown'].includes(intent.state)) return intent;
  // Static QR codes have no provider transaction to consult. Known online
  // charges can be checked promptly while ambiguous creation keeps its backoff.
  if (intent.gateway_ref?.startsWith('PIX_ESTATICO_')) return intent;
  const interval = intent.gateway_ref ? 5000 : 30000;
  if (Date.now() - intent.updated < interval) return intent;
  const now = Date.now();
  const claim = await db.runAsync(`UPDATE PaymentIntents SET next_reconcile=?,last_reconciled=?,reconcile_count=reconcile_count+1
    WHERE id=? AND (next_reconcile IS NULL OR next_reconcile<=?)`, [now + interval, now, intent.id, now]);
  if (!claim.changes) return intent;
  try {
    const gateway = require('./gatewayService');
    if (!intent.gateway_ref) await gateway.reconciliarPagamentoSemReferencia(intent.id);
    else if (/^\d+$/.test(intent.gateway_ref) || isOrderId(intent.gateway_ref)) {
      const context = await gateway.resolverContextoWebhookMercadoPago(intent.gateway_ref);
      if (context) await gateway.liquidarWebhookMercadoPago(intent.gateway_ref, context);
    }
  } catch (error) {
    const failure = normalizePaymentError(error, intent.id);
    await db.runAsync('UPDATE PaymentIntents SET diagnostic_json=? WHERE id=?', [JSON.stringify(failure.diagnostic), intent.id]);
    require('../utils/safeLogger').payment(failure.diagnostic);
  }
  return getPixIntent(reservationId, tenantId);
}
module.exports={withIntent,cachedResponse,validatedPixResponse,recoverPix,getPixIntent,consultPix};
