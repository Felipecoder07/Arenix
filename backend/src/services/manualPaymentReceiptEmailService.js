const db = require('../config/database');
const logger = require('../utils/safeLogger').forModule('manualPaymentReceiptEmail');
const { escapeHtml, emailValido, enviarComEstado } = require('../utils/transactionalEmail');

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dadosPagamento = `
  FROM Pagamentos p
  JOIN Reservas r ON r.id=p.reserva_id
  JOIN Arenas a ON a.id=r.tenant_id AND a.notif_pagamento_email=1 AND a.status=1
  JOIN Clientes c ON c.id=r.cliente_id AND c.tenant_id=r.tenant_id AND c.ativo=1
  WHERE p.id=? AND r.tenant_id=? AND p.valor>0`;

async function agendar(tenantId, pagamentoId, saldoCentavos) {
  const contato = await db.getAsync(`SELECT TRIM(c.email) AS email ${dadosPagamento}`, [pagamentoId, tenantId]);
  if (!emailValido(contato?.email)) return false;
  const evento = await db.runAsync(`INSERT OR IGNORE INTO ManualPaymentReceiptEmails
    (pagamento_id,tenant_id,saldo_centavos,atualizado_em) VALUES (?,?,?,?)`,
  [pagamentoId, tenantId, saldoCentavos, Date.now()]);
  return Boolean(evento.changes);
}

function formatarDataPagamento(registradoEm, fusoHorario) {
  // O CURRENT_TIMESTAMP das baixas manuais é registrado em UTC pelo SQLite.
  const instante = new Date(registradoEm.replace(' ', 'T') + 'Z');
  const options = { dateStyle: 'short', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: fusoHorario || 'America/Sao_Paulo' }).format(instante);
  } catch {
    return new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'America/Sao_Paulo' }).format(instante);
  }
}

async function enviar(tenantId, pagamentoId) {
  const evento = await db.getAsync(`UPDATE ManualPaymentReceiptEmails SET estado='enviando', atualizado_em=?
    WHERE pagamento_id=? AND tenant_id=? AND estado='pendente' RETURNING saldo_centavos`,
  [Date.now(), pagamentoId, tenantId]);
  if (!evento) return;

  let estado = 'incerto';
  try {
    const pagamento = await db.getAsync(`SELECT p.valor,p.metodo,p.registrado_em,r.id AS reserva_id,
        a.nome AS arena,a.fuso_horario,c.nome AS cliente,TRIM(c.email) AS email ${dadosPagamento}`,
    [pagamentoId, tenantId]);
    if (!emailValido(pagamento?.email)) {
      estado = 'ignorado';
    } else {
      const arena = pagamento.arena.replace(/[\r\n]+/g, ' ');
      const data = formatarDataPagamento(pagamento.registrado_em, pagamento.fuso_horario);
      const html = `<h1>Comprovante de pagamento</h1>
        <p>Olá, ${escapeHtml(pagamento.cliente)}. A arena <strong>${escapeHtml(arena)}</strong> registrou o pagamento da reserva #${pagamento.reserva_id}.</p>
        <ul>
          <li>Pagamento #${pagamentoId}</li>
          <li>Data do pagamento: ${escapeHtml(data)}</li>
          <li>Método: ${escapeHtml(pagamento.metodo)}</li>
          <li>Valor recebido: ${escapeHtml(moeda.format(pagamento.valor / 100))}</li>
          <li>Saldo após o lançamento: ${escapeHtml(moeda.format(evento.saldo_centavos / 100))}</li>
        </ul>`;
      estado = await enviarComEstado(pagamento.email, `Comprovante de pagamento - ${arena}`, html);
    }
  } catch {
    // Não repetir automaticamente uma tentativa de resultado incerto.
  }
  await db.runAsync(`UPDATE ManualPaymentReceiptEmails SET estado=?, atualizado_em=?
    WHERE pagamento_id=? AND tenant_id=? AND estado='enviando'`, [estado, Date.now(), pagamentoId, tenantId]);
  if (estado === 'falhou' || estado === 'incerto') {
    logger.warn('O comprovante não teve entrega comprovada.', { arena_id: tenantId, pagamento_id: pagamentoId, estado });
  }
}

async function processarPendentes() {
  const agora = Date.now();
  await db.runAsync(`UPDATE ManualPaymentReceiptEmails SET estado='incerto', atualizado_em=?
    WHERE estado='enviando' AND atualizado_em<?`, [agora, agora - 60 * 60 * 1000]);
  const eventos = await db.allAsync(`SELECT tenant_id,pagamento_id FROM ManualPaymentReceiptEmails
    WHERE estado='pendente' ORDER BY atualizado_em LIMIT 50`);
  for (const evento of eventos) await enviar(evento.tenant_id, evento.pagamento_id);
}

module.exports = { agendar, enviar, processarPendentes };
