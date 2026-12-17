const db = require('../config/database');
const { httpError } = require('../utils/security');
const { ensureSecuritySchema } = require('../config/securitySchema');
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const tentativasEmCurso = new Set();

function estadoEntrega(estado, ultima) {
  if (estado === 'enviando') return ultima && tentativasEmCurso.has(ultima.id) ? 'enviando' : 'incerto';
  if (estado === 'falhou' && ultima?.estado !== 'falhou') return 'incerto';
  return estado;
}

async function criar({ message, audience, channel, scheduledAt, expiresAt }) {
  if (typeof message !== 'string' || !message.trim() || message.length > 1000 ||
      !['email','alerta'].includes(channel) || (audience !== 'all' && !/^[1-9]\d*$/.test(String(audience)))) {
    throw httpError(400, 'Informe mensagem, destino e canal válidos.');
  }
  const now = Date.now();
  const inicio = scheduledAt === undefined ? now : Date.parse(scheduledAt);
  if (scheduledAt !== undefined && (typeof scheduledAt !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(scheduledAt) || !Number.isFinite(inicio) || inicio <= now)) {
    throw httpError(400, 'Escolha uma data futura com fuso horário para o agendamento.');
  }
  const fim = expiresAt === undefined ? inicio + 7 * 86400000 : Date.parse(expiresAt);
  if (!Number.isFinite(fim) || fim <= inicio) throw httpError(400, 'A expiração deve ocorrer após o envio.');
  return db.transaction(async () => {
    if (audience !== 'all' && !await db.getAsync('SELECT id FROM Arenas WHERE id=? AND status!=-1',[audience])) throw httpError(404,'Arena não encontrada.');
    const result = await db.runAsync(`INSERT INTO ComunicadosSaaS (mensagem,destino,canal,expira_em,agendado_em,estado)
      VALUES (?,?,?,?,?,'agendado')`,[message.trim(),String(audience),channel,new Date(fim).toISOString(),new Date(inicio).toISOString()]);
    return { id: result.lastID, agendado: scheduledAt !== undefined };
  });
}

async function processar() {
  await ensureSecuritySchema(db);
  const now = new Date().toISOString();
  await db.transaction(async () => {
    const due = await db.allAsync(`SELECT * FROM ComunicadosSaaS WHERE ativo=1 AND estado='agendado'
      AND julianday(agendado_em)<=julianday(?) AND julianday(expira_em)>julianday(?)`,[now,now]);
    for (const item of due) {
      if (item.canal === 'email') {
        const users = await db.allAsync(`SELECT DISTINCT LOWER(TRIM(u.email)) AS email FROM Usuarios u
          JOIN Arenas a ON a.id=u.tenant_id WHERE u.ativo=1 AND a.status!=-1
          AND u.perfil IN ('Administrador','Gerente') AND u.email IS NOT NULL AND TRIM(u.email)!=''
          AND (?='all' OR u.tenant_id=?)`,[item.destino,item.destino]);
        for (const user of users) await db.runAsync('INSERT OR IGNORE INTO ComunicadoEntregas(comunicado_id,email) VALUES (?,?)',[item.id,user.email]);
      }
      await db.runAsync("UPDATE ComunicadosSaaS SET estado='publicado' WHERE id=?",[item.id]);
    }
  });
  const pending = await db.allAsync("SELECT comunicado_id,email FROM ComunicadoEntregas WHERE estado='pendente'");
  for (const item of pending) {
    const claimed = await db.transaction(async () => {
      const comunicado = await db.getAsync(`SELECT mensagem FROM ComunicadosSaaS WHERE id=? AND ativo=1
        AND estado='publicado' AND julianday(expira_em)>julianday('now')`,[item.comunicado_id]);
      if (!comunicado) return null;
      const updated = await db.runAsync("UPDATE ComunicadoEntregas SET estado='enviando' WHERE comunicado_id=? AND email=? AND estado='pendente'",[item.comunicado_id,item.email]);
      if (!updated.changes) return null;
      const tentativa = await db.runAsync(`INSERT INTO ComunicadoTentativas (comunicado_id,email,em,estado)
        VALUES (?,?,?,'enviando')`, [item.comunicado_id, item.email, Date.now()]);
      return { ...comunicado, tentativaId: tentativa.lastID };
    });
    if (!claimed) continue;
    tentativasEmCurso.add(claimed.tentativaId);
    try {
      let estado = 'incerto';
      try {
        const resultado = await require('./emailService').sendEmail(
          item.email, 'Comunicado Oficial - Arenix CourtManager', `<p>${escapeHtml(claimed.mensagem).replace(/\n/g,'<br>')}</p>`,
          { deliveryStatus: true }
        );
        if (resultado === true || resultado === 'enviado') estado = 'enviado';
        if (resultado === false || resultado === 'falhou') estado = 'falhou';
      } catch { /* Uma falha sem confirmação permanece incerta. */ }

      await db.transaction(async () => {
        await db.runAsync('UPDATE ComunicadoTentativas SET estado=? WHERE id=? AND estado=?', [estado, claimed.tentativaId, 'enviando']);
        // Mantém o estado durável compatível com os contadores antigos e fora da fila.
        const estadoFila = estado === 'incerto' ? 'enviando' : estado;
        await db.runAsync('UPDATE ComunicadoEntregas SET estado=? WHERE comunicado_id=? AND email=? AND estado=?',
          [estadoFila, item.comunicado_id, item.email, 'enviando']);
      });
    } finally {
      tentativasEmCurso.delete(claimed.tentativaId);
    }
  }
}

async function listarEntregas(id) {
  await ensureSecuritySchema(db);
  const rows = await db.allAsync(`SELECT e.email, e.estado AS estado_entrega, t.id, t.em, t.estado,
      (c.ativo=1 AND c.estado='publicado' AND c.canal='email' AND julianday(c.expira_em)>julianday('now')) AS reenviavel
    FROM ComunicadosSaaS c
    LEFT JOIN ComunicadoEntregas e ON e.comunicado_id=c.id
    LEFT JOIN ComunicadoTentativas t ON t.comunicado_id=c.id AND t.email=e.email
    WHERE c.id=? ORDER BY e.email,t.id DESC`, [id]);
  if (!rows.length) throw httpError(404, 'Comunicado não encontrado.');

  const entregas = new Map();
  for (const row of rows) {
    if (row.email === null) continue;
    if (!entregas.has(row.email)) {
      const estado = estadoEntrega(row.estado_entrega, row.id === null ? undefined : row);
      entregas.set(row.email, {
        email: row.email, estado, ultima_tentativa_em: row.em,
        pode_reenviar: row.reenviavel === 1 && estado === 'falhou', tentativas: []
      });
    }
    if (row.id !== null) {
      const interrompido = row.estado === 'enviando' && !tentativasEmCurso.has(row.id);
      entregas.get(row.email).tentativas.push({ em: row.em, estado: interrompido ? 'incerto' : row.estado });
    }
  }
  return [...entregas.values()];
}

async function reagendarEntrega(id, email) {
  if (typeof email !== 'string' || !email.trim() || email.length > 254) throw httpError(400, 'Informe o e-mail do destinatário.');
  await ensureSecuritySchema(db);
  const result = await db.runAsync(`UPDATE ComunicadoEntregas SET estado='pendente'
    WHERE comunicado_id=? AND email=? AND estado='falhou'
      AND EXISTS (SELECT 1 FROM ComunicadosSaaS c WHERE c.id=ComunicadoEntregas.comunicado_id
        AND c.ativo=1 AND c.estado='publicado' AND c.canal='email' AND julianday(c.expira_em)>julianday('now'))
      AND (SELECT t.estado FROM ComunicadoTentativas t WHERE t.comunicado_id=ComunicadoEntregas.comunicado_id
        AND t.email=ComunicadoEntregas.email ORDER BY t.id DESC LIMIT 1)='falhou'`, [id, email.trim().toLowerCase()]);
  if (!result.changes) throw httpError(409, 'A entrega não está disponível para reenvio.');
}

module.exports = { criar, processar, listarEntregas, reagendarEntrega };
