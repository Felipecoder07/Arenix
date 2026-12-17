const logger = require('../utils/safeLogger').forModule('auditoriaController');
const db = require('../config/database');
const logAuditEvent = require('../utils/auditLogger');
const { httpError, publicError } = require('../utils/security');

const tenantActorName = "CASE WHEN u.perfil = 'SuperAdmin' THEN NULL ELSE u.nome END";
const tenantActorIp = "CASE WHEN u.perfil = 'SuperAdmin' THEN NULL ELSE l.ip END";
const tenantLogFields = `l.id, l.tenant_id,
  CASE WHEN u.perfil = 'SuperAdmin' THEN NULL ELSE l.usuario_id END AS usuario_id,
  l.evento, l.detalhes, ${tenantActorIp} AS ip, l.criado_em, ${tenantActorName} AS usuario_nome`;

const EVENTO_FILTERS = {
  'Login': "l.evento IN ('Login bem-sucedido', 'Tentativa de login falha')",
  'Logout': "l.evento = 'Logout'",
  'Criação de reserva': "l.evento = 'Criação de reserva'",
  'Alteração de reserva': "l.evento IN ('Alteração de reserva', 'Reagendamento de Reserva')",
  'Cancelamento de reserva': "l.evento = 'Cancelamento de reserva'",
  'Registro de pagamento': "l.evento = 'Pagamento Registrado'",
  'Aplicação de desconto': "l.evento = 'Desconto Aplicado'",
  'Estorno de pagamento': "l.evento = 'Estorno Realizado'",
  'Gestão de Quadras': "l.evento IN ('Criação de Quadra', 'Edição de Quadra', 'Status de Quadra', 'Exclusão de Quadra', 'Alteração de Preço')",
  'Alteração de preço': "l.evento IN ('Criação de Quadra', 'Edição de Quadra', 'Status de Quadra', 'Exclusão de Quadra', 'Alteração de Preço')",
  'Bloqueio de quadra': "l.evento IN ('Criação de bloqueio', 'Remoção de bloqueio', 'Desbloqueio Parcial')",
  'Gestão de Usuários': "l.evento IN ('Criação de Usuário', 'Edição de Usuário', 'Exclusão de Usuário')",
  'Alteração de permissões': "l.evento IN ('Criação de Usuário', 'Edição de Usuário', 'Exclusão de Usuário')",
  'Gestão de Clientes': "l.evento IN ('Criação de Cliente', 'Edição de Cliente', 'Arquivamento de Cliente', 'Reativação de Cliente', 'Exclusão de Cliente')",
  'Exclusão de cadastro': "l.evento IN ('Exclusão de Usuário', 'Exclusão de Cliente', 'Arquivamento de Cliente', 'Exclusão de Quadra')",
  'Exportação de relatório': "l.evento = 'Exportação de Relatório'"
};

const DAY_MS = 86400000;

function calendarDay(value) {
  if (value === undefined || value === '') return null;
  const stamp = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) {
    throw httpError(400, 'Data inválida. Use AAAA-MM-DD.');
  }
  return stamp;
}

function firstInstantOfDay(day, formatLocalDay) {
  const date = new Date(day);
  const target = date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  let start = day - DAY_MS;
  let end = day + DAY_MS;
  // Find the first instant on or after the calendar boundary, even when a clock change skips midnight.
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (formatLocalDay(mid) < target) start = mid + 1;
    else end = mid;
  }
  return new Date(start).toISOString();
}

function auditPeriod({ data_inicio, data_fim, fuso_horario }) {
  if (fuso_horario === undefined) return { data_inicio, data_fim };
  let formatter;
  try {
    if (typeof fuso_horario !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(fuso_horario)) throw new RangeError();
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso_horario, era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    });
  } catch {
    throw httpError(400, 'Fuso horário inválido.');
  }
  const start = calendarDay(data_inicio);
  const end = calendarDay(data_fim);
  const localDay = instant => {
    const { era, year, month, day } = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    const civilYear = era === 'BC' ? 1 - Number(year) : Number(year);
    return civilYear * 10000 + Number(month) * 100 + Number(day);
  };
  return {
    startUtc: start === null ? null : firstInstantOfDay(start, localDay),
    endUtc: end === null ? null : firstInstantOfDay(end + DAY_MS, localDay),
  };
}

function buildAuditQuery(tenant_id, { data_inicio, data_fim, startUtc, endUtc, busca, evento }) {
  let baseQuery = `
    FROM LogsAuditoria l
    LEFT JOIN Usuarios u ON l.usuario_id = u.id
    WHERE l.tenant_id = ? AND l.evento != 'SaaS: Inspeção de Arena'
  `;
  const params = [tenant_id];

  if (startUtc) {
    baseQuery += ` AND julianday(l.criado_em) >= julianday(?)`;
    params.push(startUtc);
  } else if (data_inicio) {
    baseQuery += ` AND DATE(l.criado_em) >= ?`;
    params.push(data_inicio);
  }
  if (endUtc) {
    baseQuery += ` AND julianday(l.criado_em) < julianday(?)`;
    params.push(endUtc);
  } else if (data_fim) {
    baseQuery += ` AND DATE(l.criado_em) <= ?`;
    params.push(data_fim);
  }
  if (evento) {
    const filter = EVENTO_FILTERS[evento];
    if (filter) {
      baseQuery += ` AND ${filter}`;
    } else {
      baseQuery += ` AND l.evento = ?`;
      params.push(evento);
    }
  }
  if (busca) {
    baseQuery += ` AND ((${tenantActorName}) LIKE ? OR l.detalhes LIKE ? OR l.evento LIKE ?
      OR (${tenantActorIp}) LIKE ? OR ((${tenantActorName}) IS NULL AND ? = 'sistema'))`;
    params.push(`%${busca}%`, `%${busca}%`, `%${busca}%`, `%${busca}%`, busca.toLowerCase().trim());
  }

  return { baseQuery, params };
}

async function fetchAuditStats(tenant_id, period, totalRegistros) {
  const { baseQuery, params } = buildAuditQuery(tenant_id, period);

  const stats = await db.getAsync(`
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN l.evento IN ('Login bem-sucedido', 'Logout', 'Tentativa de login falha') THEN 1 ELSE 0 END) as acessos,
      SUM(CASE WHEN l.evento IN ('Pagamento Registrado', 'Desconto Aplicado', 'Estorno Realizado') THEN 1 ELSE 0 END) as financeiro,
      SUM(CASE WHEN l.evento LIKE '%Usuário%' OR l.evento LIKE '%Cliente%' OR l.evento LIKE '%Quadra%' OR l.evento LIKE '%bloqueio%' OR l.evento LIKE '%Cancelamento%' THEN 1 ELSE 0 END) as cadastrais
    ${baseQuery}
  `, params);

  return {
    total: stats?.total || totalRegistros,
    acessos: stats?.acessos || 0,
    financeiro: stats?.financeiro || 0,
    cadastrais: stats?.cadastrais || 0
  };
}

const listarLogs = async (req, res) => {
  try {
    const { data_inicio, data_fim, busca, evento, pagina = 1, exportar } = req.query;
    const tenant_id = req.user.tenant_id;
    const period = auditPeriod(req.query);
    const { baseQuery, params } = buildAuditQuery(tenant_id, { ...period, busca, evento });

    if (exportar === 'true') {
      logAuditEvent(req.user.id, 'Exportação de Relatório', `Exportou relatório de auditoria (CSV) [Filtro: ${data_inicio || 'Início'} até ${data_fim || 'Hoje'}]`, req.ip);
      const dataQuery = `SELECT ${tenantLogFields} ${baseQuery} ORDER BY l.criado_em DESC LIMIT 10000`;
      const logs = await db.allAsync(dataQuery, params);
      return res.json(logs);
    }

    const limit = 20;
    const offset = (Math.max(1, Number.parseInt(pagina, 10)) - 1) * limit;

    const countResult = await db.getAsync(`SELECT COUNT(*) as total ${baseQuery}`, params);
    const totalRegistros = countResult.total || 0;
    const totalPaginas = Math.ceil(totalRegistros / limit);

    const dataQuery = `SELECT ${tenantLogFields} ${baseQuery} ORDER BY l.criado_em DESC LIMIT ? OFFSET ?`;
    const logs = await db.allAsync(dataQuery, [...params, limit, offset]);

    const estatisticas = await fetchAuditStats(tenant_id, period, totalRegistros);

    res.json({
      logs,
      totalRegistros,
      totalPaginas,
      paginaAtual: Number.parseInt(pagina, 10),
      estatisticas
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: publicError(error) });
    logger.error('Erro ao listar logs de auditoria:', error);
    res.status(500).json({ error: 'Erro interno ao buscar logs.' });
  }
};

module.exports = { listarLogs };
