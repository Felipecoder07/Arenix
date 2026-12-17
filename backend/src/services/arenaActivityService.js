const db = require('../config/database');

function recordActivity({ tenantId, reservationId, kind, sourceKey, amount = null, method = null }) {
  return db.runAsync(`INSERT INTO ArenaActivity (tenant_id, reserva_id, kind, source_key, amount_cents, method)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id, kind, source_key) DO NOTHING`,
  [tenantId, reservationId, kind, sourceKey, amount, method]);
}

async function listActivity(tenantId, after) {
  if (after === undefined) {
    const { cursor } = await db.getAsync('SELECT COALESCE(MAX(id), 0) AS cursor FROM ArenaActivity WHERE tenant_id = ?', [tenantId]);
    return { cursor, events: [] };
  }

  const events = await db.allAsync(`SELECT activity.id, activity.kind, activity.reserva_id,
      activity.amount_cents, activity.method, r.data_reserva, r.hora_inicio, q.nome AS quadra_nome
    FROM ArenaActivity activity
    JOIN Reservas r ON r.id = activity.reserva_id AND r.tenant_id = activity.tenant_id
    JOIN Quadras q ON q.id = r.quadra_id AND q.tenant_id = r.tenant_id
    WHERE activity.tenant_id = ? AND activity.id > ?
    ORDER BY activity.id
    LIMIT 50`, [tenantId, after]);
  return { cursor: events.at(-1)?.id ?? after, events };
}

module.exports = { recordActivity, listActivity };
