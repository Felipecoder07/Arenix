const db = require('../config/database');
const logger = require('../utils/safeLogger').forModule('bookingConfirmationEmail');
const { escapeHtml, emailValido, enviarComEstado } = require('../utils/transactionalEmail');

async function agendar(tenantId, grupoId, clienteId) {
  const contato = await db.getAsync(`SELECT a.notif_reserva_email, TRIM(c.email) AS email
    FROM Arenas a JOIN Clientes c ON c.tenant_id=a.id
    WHERE a.id=? AND c.id=? AND c.ativo=1`, [tenantId, clienteId]);
  if (contato?.notif_reserva_email !== 1 || !emailValido(contato.email)) return false;
  const evento = await db.runAsync(`INSERT OR IGNORE INTO BookingConfirmationEmails
    (tenant_id,grupo_id,atualizado_em) VALUES (?,?,?)`, [tenantId, grupoId, Date.now()]);
  return Boolean(evento.changes);
}

async function enviar(tenantId, grupoId) {
  const claimed = await db.runAsync(`UPDATE BookingConfirmationEmails SET estado='enviando', atualizado_em=?
    WHERE tenant_id=? AND grupo_id=? AND estado='pendente'`, [Date.now(), tenantId, grupoId]);
  if (!claimed.changes) return;

  let estado = 'incerto';
  try {
    const horarios = await db.allAsync(`SELECT a.nome AS arena, c.nome AS cliente, TRIM(c.email) AS email,
        q.nome AS quadra, r.data_reserva, r.hora_inicio, r.hora_fim
      FROM Reservas r
      JOIN Arenas a ON a.id=r.tenant_id
      JOIN Clientes c ON c.id=r.cliente_id AND c.tenant_id=r.tenant_id
      JOIN Quadras q ON q.id=r.quadra_id AND q.tenant_id=r.tenant_id
      WHERE r.tenant_id=? AND r.grupo_id=? AND r.status='Confirmada'
        AND a.status=1 AND a.notif_reserva_email=1 AND c.ativo=1
      ORDER BY r.data_reserva, r.hora_inicio, r.id`, [tenantId, grupoId]);
    const contato = horarios[0];
    if (!emailValido(contato?.email)) {
      estado = 'ignorado';
    } else {
      const linhas = horarios.map(horario => {
        const data = horario.data_reserva.split('-').reverse().join('/');
        return `<li>${escapeHtml(horario.quadra)} · ${escapeHtml(data)} · ${escapeHtml(horario.hora_inicio)} às ${escapeHtml(horario.hora_fim)}</li>`;
      }).join('');
      const arena = String(contato.arena).replace(/[\r\n]+/g, ' ');
      const html = `<h1>Reserva confirmada</h1>
        <p>Olá, ${escapeHtml(contato.cliente)}. Seu agendamento na arena <strong>${escapeHtml(arena)}</strong> foi confirmado.</p>
        <ul>${linhas}</ul>`;
      estado = await enviarComEstado(contato.email, `Reserva confirmada - ${arena}`, html);
    }
  } catch {
    // Mantém pendente de revisão quando a entrega não puder ser confirmada.
  }
  await db.runAsync(`UPDATE BookingConfirmationEmails SET estado=?, atualizado_em=?
    WHERE tenant_id=? AND grupo_id=? AND estado='enviando'`, [estado, Date.now(), tenantId, grupoId]);
  if (estado === 'falhou' || estado === 'incerto') {
    logger.warn('A confirmação da reserva não teve entrega comprovada.', { arena_id: tenantId, grupo_id: grupoId, estado });
  }
}

async function processarPendentes() {
  // Uma tentativa interrompida pode ter sido aceita pelo SMTP antes da queda.
  const agora = Date.now();
  await db.runAsync(`UPDATE BookingConfirmationEmails SET estado='incerto', atualizado_em=?
    WHERE estado='enviando' AND atualizado_em<?`, [agora, agora - 60 * 60 * 1000]);
  const eventos = await db.allAsync(`SELECT tenant_id, grupo_id FROM BookingConfirmationEmails
    WHERE estado='pendente' ORDER BY atualizado_em LIMIT 50`);
  for (const evento of eventos) await enviar(evento.tenant_id, evento.grupo_id);
}

module.exports = { agendar, enviar, processarPendentes };
