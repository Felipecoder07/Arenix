const db = require('../config/database');
const { ensureSecuritySchema } = require('../config/securitySchema');
const { httpError } = require('../utils/security');
const { sanitizeDiagnostic } = require('../utils/paymentProviderError');
const pix = require('./saasPixService');

function diagnostic(value) {
  try { return sanitizeDiagnostic(JSON.parse(value || '{}') || {}); }
  catch { return {}; }
}

async function getInvoice(id) {
  const invoice = await db.getAsync(`SELECT f.id, f.valor, f.status, f.data_vencimento, f.data_pagamento,
    f.gateway_ref, f.metodo_pagamento, u.nome AS operador, a.nome AS arena_nome
    FROM FaturasSaaS f JOIN Arenas a ON a.id=f.tenant_id
    LEFT JOIN Usuarios u ON u.id=f.registrado_por WHERE f.id=?`, [id]);
  if (!invoice) throw httpError(404, 'Fatura não encontrada.');
  return invoice;
}

async function detail(id, consult = false) {
  await ensureSecuritySchema(db);
  let invoice = await getInvoice(id);
  let attempt = await pix.latestAttempt(invoice.id);
  const legacy = !attempt && /^\d+$/.test(invoice.gateway_ref || '') &&
    ['Paga', 'Pendente', 'Atrasada'].includes(invoice.status) &&
    !(invoice.status === 'Paga' && invoice.metodo_pagamento === 'Manual');
  if (consult && (attempt || legacy)) {
    if (legacy) await pix.prepareLegacyLookup(invoice.id);
    attempt = await pix.consult(invoice.id, { includePaid: true });
    invoice = await getInvoice(id);
  }
  const pode_consultar = Boolean(attempt ? pix.pendingStates.includes(attempt.state) ||
    (attempt.state === 'paid' && attempt.gateway_ref) : legacy);
  return {
    ...invoice, valor: invoice.valor / 100,
    gateway_ref: invoice.gateway_ref || attempt?.gateway_ref || null,
    pode_consultar,
    tentativa: attempt ? {
      estado: attempt.state, estado_provedor: attempt.provider_status,
      ultima_consulta_em: attempt.last_reconciled, proxima_consulta_em: pode_consultar ? pix.nextConsult(attempt) : null,
      consultas: attempt.reconcile_count, diagnostico: diagnostic(attempt.diagnostic_json),
    } : null,
  };
}

module.exports = { detail };
