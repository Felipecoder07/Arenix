const logger = require('../utils/safeLogger').forModule('saasController');
const { encrypt, decrypt, secret: randomSecret, passwordError, frontendUrl, httpError, publicError } = require('../utils/security');
const db = require('../config/database');
const { ensureSecuritySchema } = require('../config/securitySchema');
const { revokeUser } = require('../services/sessionService');
const bcrypt = require('bcrypt');
const crypto = require("node:crypto");
const logAuditEvent = require('../utils/auditLogger');
const { logArenaAuditEvent } = logAuditEvent;
const saasBillingService = require('../services/saasBillingService');
const arenaInvitations = require('../services/arenaInvitationService');

const getArenas = async (req, res) => {
  try {
    const arenas = await db.allAsync(`
      SELECT 
        a.id, 
        a.nome, 
        a.slug,
        COALESCE(a.email, (SELECT email FROM Usuarios WHERE tenant_id = a.id AND perfil = 'Administrador' LIMIT 1)) AS email, 
        a.status,
        a.criado_em,
        a.plano_id,
        a.dia_vencimento,
        a.trial_expira_em,
        a.fuso_horario,
        p.nome as plano_nome,
        (SELECT COUNT(*) FROM Usuarios WHERE tenant_id = a.id AND perfil = 'Administrador') as admins,
        (SELECT COUNT(*) FROM FaturasSaaS WHERE tenant_id = a.id AND status = 'Atrasada') as faturas_atrasadas,
        CASE WHEN a.gateway_access_token IS NOT NULL AND a.gateway_access_token != '' THEN 1 ELSE 0 END AS gateway_conectado
      FROM Arenas a
      LEFT JOIN PlanosSaaS p ON a.plano_id = p.id
      WHERE a.status != -1
      ORDER BY a.criado_em DESC
    `);
    res.json(arenas.map(arena => ({
      ...arena,
      em_trial: arena.status === 1 && Boolean(arena.trial_expira_em) &&
        arena.trial_expira_em.slice(0, 10) > require('../utils/dateUtils').getTodayString()
    })));
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar arenas.' });
  }
};

const getMetrics = async (req, res) => {
  try {
    res.json(await require('../services/saasMetricsService').collectMetrics());
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar métricas.' });
  }
};

const createArena = async (req, res) => {
  const { nome, email, telefone, endereco, plano_id, dia_vencimento } = req.body;

  if (!nome || !email) {
    return res.status(400).json({ error: 'Nome da arena e e-mail do responsável são obrigatórios.' });
  }

  try {
    const service = require('../services/arenaRegistrationService');
    const cadastro = await service.cadastrarArena({
      nome, adminNome: 'Admin ' + nome, email, telefone, endereco,
      planoId: plano_id === undefined ? 1 : plano_id, diaVencimento: dia_vencimento,
      senhaHash: await bcrypt.hash(randomSecret(), 12), convite: true,
      masterActor: { id: req.user.id, ip: req.ip }
    });
    const emailEnviado = await arenaInvitations.enviar(cadastro.tentativaConvite);
    res.status(201).json({ message: 'Arena cadastrada com sucesso.', id: cadastro.tenantId, email_enviado: emailEnviado });
  } catch (err) {
    logger.error('Erro ao criar arena pelo Master:', err);
    if (err.status) return res.status(err.status).json({ error: require('../utils/security').publicError(err) });
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'E-mail do responsável já cadastrado no sistema.' });
    }
    res.status(500).json({ error: 'Erro ao cadastrar arena.' });
  }
};

const resendArenaInvitation = async (req, res) => {
  try {
    const result = await arenaInvitations.reenviar(req.params.id);
    if (!result.email_enviado) return res.status(503).json({ ...result, error: result.ativacao_responsavel.resultado_envio === 'incerto'
      ? 'Envio sem confirmação. Confira com o responsável antes de reenviar.' : 'Falha no envio do convite. Tente novamente.' });
    return res.json(result);
  } catch (err) {
    if (!err.status) logger.error(err);
    return res.status(err.status || 500).json({ error: publicError(err, 'Não foi possível reenviar o convite.') });
  }
};

const toggleArenaStatus = async (req, res) => {
  const { id } = req.params;
  const { status, senha } = req.body; 
  const superAdminId = req.user.id;

  if (![0, 1].includes(status)) {
    return res.status(400).json({ error: 'Informe o estado da arena como 0 ou 1.' });
  }

  if (!senha) {
    return res.status(400).json({ error: 'Senha do Master é obrigatória.' });
  }

  try {
    const master = await db.getAsync('SELECT senha_hash FROM Usuarios WHERE id = ? AND perfil = ?', [superAdminId, 'SuperAdmin']);
    if (!master) return res.status(403).json({ error: 'Usuário master inválido.' });

    const isValid = await bcrypt.compare(senha, master.senha_hash);
    if (!isValid) return res.status(401).json({ error: 'Senha incorreta. Ação negada.' });

    await db.transaction(async () => {
      const arena = await db.getAsync('SELECT status, motivo_bloqueio FROM Arenas WHERE id=? AND status != -1', [id]);
      if (!arena) throw httpError(404, 'Arena não encontrada.');
      await require('../services/arenaClosureService').assertOpen(id);
      if (arena.status === status) return;
      await db.runAsync('UPDATE Arenas SET status=?, motivo_bloqueio=? WHERE id=?', [status, status === 0 ? 'manual' : null, id]);
      await db.runAsync('INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, detalhes, ip) VALUES (?, ?, ?, ?, ?)',
        [id, superAdminId, status === 0 ? 'SaaS: Arena Bloqueada Manualmente' : 'SaaS: Arena Liberada Manualmente',
          `Motivo anterior: ${arena.motivo_bloqueio || 'não registrado'}.`, req.ip]);
    });
    res.json({ message: 'Status da arena atualizado com sucesso.' });
  } catch (err) {
    res.status(err.status || 500).json({ error: publicError(err, 'Erro ao atualizar status da arena.') });
  }
};

const getArenaById = async (req, res) => {
  const { id } = req.params;
  try {
    const arena = await db.getAsync(`
      SELECT a.id, a.nome, a.email, a.telefone, a.endereco, a.status, a.motivo_bloqueio, a.criado_em, a.plano_id, a.dia_vencimento, p.nome as plano_nome,
        CASE WHEN a.gateway_access_token IS NOT NULL AND a.gateway_access_token != '' THEN 1 ELSE 0 END AS gateway_conectado
      FROM Arenas a 
      LEFT JOIN PlanosSaaS p ON a.plano_id = p.id
      WHERE a.id = ? AND a.status != -1
    `, [id]);
    if (!arena) return res.status(404).json({ error: 'Arena não encontrada.' });

    const totais = await db.getAsync(`SELECT COUNT(*) as total FROM Quadras WHERE tenant_id = ?`, [id]);
    const clientes = await db.getAsync(`SELECT COUNT(*) as total FROM Clientes WHERE tenant_id = ?`, [id]);
    
    // Buscar todos os usuários do tipo staff (não clientes) para popular a aba do master
    const users = await db.allAsync(`
      SELECT u.id, u.nome, u.email, u.perfil, u.ativo, login.last_access
      FROM Usuarios u
      LEFT JOIN (
        SELECT usuario_id, strftime('%Y-%m-%dT%H:%M:%fZ', MAX(julianday(criado_em))) AS last_access
        FROM LogsAuditoria
        WHERE tenant_id = ? AND evento IN ('Login', 'Login bem-sucedido')
        GROUP BY usuario_id
      ) login ON login.usuario_id = u.id
      WHERE u.tenant_id = ? AND u.perfil != 'Cliente'
    `, [arena.id, arena.id]);
    
    const mappedUsers = users.map(u => ({
      id: String(u.id),
      name: u.nome,
      email: u.email,
      role: u.perfil === 'Administrador' ? 'admin' : u.perfil === 'Gerente' ? 'gerente' : 'recepcionista',
      status: u.ativo === 1 ? 'ativa' : 'bloqueada',
      lastAccess: u.last_access
    }));

    await logArenaAuditEvent(arena.id, req.user.id, 'SaaS: Inspeção de Arena', 'Detalhe da arena consultado.', req.ip)
      .catch(err => logger.error('Falha ao registrar a inspeção da arena.', err));

    // Buscar logs de auditoria recentes específicos desta arena
    const logs = await db.allAsync(`
      SELECT l.id, l.evento as action, l.detalhes, l.ip, l.criado_em as at, u.nome as actor
      FROM LogsAuditoria l
      LEFT JOIN Usuarios u ON l.usuario_id = u.id
      WHERE l.tenant_id = ?
      ORDER BY l.criado_em DESC, l.id DESC
      LIMIT 100
    `, [id]);

    const mappedLogs = logs.map(l => ({
      id: String(l.id),
      arenaId: id,
      action: l.action + (l.detalhes ? ` - ${l.detalhes}` : ''),
      at: l.at,
      actor: l.actor || 'Sistema',
      ip: l.ip || '0.0.0.0'
    }));

    res.json({
      ...arena,
      quadras: totais ? totais.total : 0,
      clientes: clientes ? clientes.total : 0,
      administradores: mappedUsers.filter(u => u.role === 'admin'),
      usuarios: mappedUsers,
      logs: mappedLogs,
      ativacao_responsavel: await arenaInvitations.obterEstado(id),
      bloqueio: await require('../services/saasDelinquencyService').detalharBloqueio(arena)
    });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar detalhes da arena.' });
  }
};

const updateArena = async (req, res) => {
  const { id } = req.params;
  const { nome, email, telefone, endereco, dia_vencimento } = req.body;

  if (!nome) return res.status(400).json({ error: 'Nome da arena é obrigatório.' });

  try {
    const calendar = require('../services/saasCalendarService');
    if (dia_vencimento !== undefined) calendar.validarDia(dia_vencimento);
    await db.transaction(async () => {
      const arena = await db.getAsync('SELECT * FROM Arenas WHERE id = ? AND status != -1', [id]);
      if (!arena) throw require('../utils/security').httpError(404, 'Arena não encontrada.');
      if (dia_vencimento !== undefined && Number(dia_vencimento) !== arena.dia_vencimento) {
        const faturas = await calendar.congelarPeriodos(arena);
        if (!faturas.length) throw require('../utils/security').httpError(409, 'Aguarde a primeira fatura para alterar o aniversário da assinatura.');
      }
      let query = 'UPDATE Arenas SET nome = ?, email = ?, telefone = ?, endereco = ? WHERE id = ? AND status != -1';
      let params = [nome, email || null, telefone || null, endereco || null, id];

      if (dia_vencimento) {
        query = 'UPDATE Arenas SET nome = ?, email = ?, telefone = ?, endereco = ?, dia_vencimento = ? WHERE id = ? AND status != -1';
        params = [nome, email || null, telefone || null, endereco || null, dia_vencimento, id];
      }

      await db.runAsync(query, params);
      if (req.body.plano_id !== undefined) {
        await require('../services/arenaPlanService').alterarPlano(id, req.body.plano_id);
      }
      await logArenaAuditEvent(arena.id, req.user.id, 'SaaS: Arena Editada', 'Dados da arena atualizados.', req.ip);
    });

    res.json({ message: 'Arena atualizada com sucesso.' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: require('../utils/security').publicError(err) });
    res.status(500).json({ error: 'Erro ao atualizar arena.' });
  }
};

const deleteArena = async (req, res) => {
  const { id } = req.params;
  const { senha_master } = req.body;
  const superAdminId = req.user.id;

  if (!senha_master) return res.status(400).json({ error: 'Senha do Master é obrigatória.' });

  try {
    const master = await db.getAsync('SELECT senha_hash FROM Usuarios WHERE id = ? AND perfil = ?', [superAdminId, 'SuperAdmin']);
    if (!master) return res.status(403).json({ error: 'Usuário master inválido.' });

    const isValid = await bcrypt.compare(senha_master, master.senha_hash);
    if (!isValid) return res.status(401).json({ error: 'Senha incorreta. Exclusão negada.' });

    await ensureSecuritySchema(db);
    await db.transaction(async () => {
      await require('../services/arenaClosureService').assertOpen(id);
      const removed = await db.runAsync('UPDATE Arenas SET status=-1 WHERE id=? AND status != -1', [id]);
      if (!removed.changes) throw httpError(404, 'Arena não encontrada.');
      await db.runAsync('UPDATE AuthSessions SET revoked=1 WHERE tenant_id=? OR usuario_id IN (SELECT id FROM Usuarios WHERE tenant_id=?)', [id, id]);
      await db.runAsync('DELETE FROM SessoesAtivas WHERE tenant_id=?', [id]);
      await db.runAsync("UPDATE Usuarios SET ativo=0, email=CASE WHEN instr(email, '__deleted_')=0 THEN email || '__deleted_' || strftime('%s','now') ELSE email END WHERE tenant_id=?", [id]);
      await db.runAsync('INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, detalhes, ip) VALUES (?, ?, ?, ?, ?)',
        [id, superAdminId, 'SaaS: Arena Excluída', 'Arena removida e sessões revogadas.', req.ip]);
    });

    res.json({ message: 'Arena excluída (soft-delete) com sucesso.' });
  } catch (err) {
    res.status(err.status || 500).json({ error: publicError(err, 'Erro ao excluir arena.') });
  }
};

// --- MÓDULO FINANCEIRO (BILLING) ---

const getPlanosSaaS = async (req, res) => {
  try {
    const planos = await db.allAsync('SELECT * FROM PlanosSaaS ORDER BY valor_mensal ASC');
    res.json(planos.map(p => ({ ...p, valor_mensal: p.valor_mensal / 100, valor_anual: p.valor_anual / 100 })));
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar planos.' });
  }
};

const updateArenaPlan = async (req, res) => {
  try {
    await db.transaction(async () => {
      await require('../services/arenaPlanService').alterarPlano(req.params.id, req.body.plano_id);
      await logArenaAuditEvent(req.params.id, req.user.id, 'SaaS: Plano Alterado', `Plano ID: ${req.body.plano_id}.`, req.ip);
    });
    res.json({ message: 'Plano da arena atualizado com sucesso.' });
  } catch (err) {
    res.status(err.status || 500).json({ error: require('../utils/security').publicError(err, 'Erro ao alterar plano.') });
  }
};

const getFaturasSaaS = async (req, res) => {
  const { id } = req.params;
  try {
    const faturas = await db.allAsync(`
      SELECT f.*, p.nome as plano_nome 
      FROM FaturasSaaS f 
      JOIN PlanosSaaS p ON f.plano_id = p.id
      WHERE f.tenant_id = ? 
      ORDER BY f.data_vencimento DESC
    `, [id]);
    res.json(faturas.map(f => ({ ...f, valor: f.valor / 100 })));
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar faturas.' });
  }
};

const payFaturaSaaS = async (req, res) => {
  const { id } = req.params; // ID da fatura
  const superAdminId = req.user.id;
  try {
    const resultado = await require('../services/saasSettlementService').registrarPagamentoManual(id, superAdminId, req.ip);
    const arenaReativada = resultado.arena_desbloqueada;

    res.json({ 
      message: arenaReativada 
        ? 'Pagamento registrado com sucesso. A arena foi reativada automaticamente!' 
        : 'Pagamento registrado com sucesso.' 
    });
  } catch (err) {
    logger.error('[payFaturaSaaS Error]', err);
    res.status(err.status || 500).json({ error: require('../utils/security').publicError(err, 'Erro ao registrar pagamento.') });
  }
};

/**
 * Obtém o segredo do Webhook do Mercado Pago Master configurado no banco ou .env.
 */
const getMasterWebhookSecret = () => require('../services/credentialService').readCredential('mp_webhook_secret');

/**
 * Valida a autenticidade da notificação de Webhook do Mercado Pago via HMAC-SHA256.
 * Utiliza crypto.timingSafeEqual para prevenção contra timing attacks.
 */
function verificarAssinaturaMP(req, secret) {
  if (!secret) return false;
  const xSignature = req.headers['x-signature'];
  const xRequestId = req.headers['x-request-id'] || '';

  if (!xSignature) return false;

  const parts = {};
  xSignature.split(',').forEach(part => {
    const [k, ...v] = part.trim().split('=');
    if (k && v.length) {
      parts[k.trim()] = v.join('=').trim();
    }
  });

  const ts = parts['ts'] || parts['t'];
  const v1 = parts['v1'];
  if (!ts || !v1) return false;

  // Proteção contra Replay Attacks: tolerância máxima de 15 minutos (900 segundos)
  const nowSec = Math.floor(Date.now() / 1000);
  const tsNum = Number.parseInt(ts, 10);
  if (isNaN(tsNum) || Math.abs(nowSec - tsNum) > 900) {
    logger.warn(`[SaaS Webhook] Rejeitado por Replay Attack / Timestamp expirado: ts=${ts}, now=${nowSec}`);
    return false;
  }

  const dataId = req.body?.data?.id || req.query?.id || req.query?.['data.id'] || req.body?.id || '';
  const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`;

  const hmac = crypto.createHmac('sha256', secret)
    .update(manifest)
    .digest('hex');

  try {
    const hmacBuf = Buffer.from(hmac, 'hex');
    const v1Buf = Buffer.from(v1, 'hex');
    if (hmacBuf.length !== v1Buf.length) {
      return false;
    }
    return crypto.timingSafeEqual(hmacBuf, v1Buf);
  } catch (err) {
    return false;
  }
}

/**
 * Webhook público do Mercado Pago para notificação de pagamentos de mensalidade do SaaS Master.
 * Rota: POST /api/saas/webhook-pagamento
 */
const handleSaaSWebhook=async(req,res)=>{
 try {
  if(!await require('../utils/mpWebhook').validateWebhook(req)) return res.sendStatus(401);
  const id=String(req.query['data.id']||req.body?.data?.id||'');
  if(!/^\d+$/.test(id)) return res.sendStatus(400);
  await require('../services/saasPixService').applyProviderNotification(id);
  res.sendStatus(200);
 }catch(e){res.sendStatus(e.status||503);}
};

const handleSaaSOrdersWebhook = async (req, res) => {
  const orders = require('../services/mercadoPagoOrdersSandbox');
  const config = orders.settings(undefined, 'saas');
  if (!config?.secret) return res.sendStatus(404);
  const id = String(req.query['data.id'] || req.body?.data?.id || '');
  if (!orders.isOrderId(id) || req.body?.live_mode === true ||
      !require('../utils/mpWebhook').matchesWebhookSignature(req, config.secret)) return res.sendStatus(403);
  if (req.body?.type !== 'order' && req.query.type !== 'order') return res.sendStatus(200);
  try {
    await require('../services/saasPixService').applyOrdersNotification(id);
    return res.sendStatus(200);
  } catch (error) { return res.sendStatus(error.status || 503); }
};

const invoiceReconciliation = consult => async (req, res) => {
  try {
    res.json(await require('../services/saasReconciliationService').detail(req.params.id, consult));
  } catch (err) {
    if (!err.status) logger.error(err);
    res.status(err.status || 500).json({ error: publicError(err, 'Não foi possível consultar a fatura.') });
  }
};

const getAllFaturasSaaS = async (req, res) => {
  try {
    const faturas = await db.allAsync(`
      SELECT f.*, p.nome as plano_nome, a.nome as arena_nome
      FROM FaturasSaaS f
      JOIN PlanosSaaS p ON f.plano_id = p.id
      JOIN Arenas a ON f.tenant_id = a.id
      ORDER BY f.data_vencimento DESC
    `);
    res.json(faturas.map(f => ({ ...f, valor: f.valor / 100 })));
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar todas as faturas.' });
  }
};

const getAuditoriaMaster = async (req, res) => {
  try {
    // Busca os últimos 500 logs globais para o Master
    const logs = await db.allAsync(`
      SELECT l.*, u.nome as usuario_nome, u.email as usuario_email, a.nome as arena_nome
      FROM LogsAuditoria l
      LEFT JOIN Usuarios u ON l.usuario_id = u.id
      LEFT JOIN Arenas a ON l.tenant_id = a.id
      ORDER BY l.criado_em DESC
      LIMIT 500
    `);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar auditoria global.' });
  }
};

const updatePlanoSaaS = async (req, res) => {
  const { id } = req.params;
  let { nome, max_quadras, max_usuarios, valor_mensal, valor_anual } = req.body;

  // Fallback seguro de valores numéricos para evitar erros de validação
  if (max_quadras === null || max_quadras === undefined || isNaN(Number(max_quadras))) max_quadras = 0;
  if (max_usuarios === null || max_usuarios === undefined || isNaN(Number(max_usuarios))) max_usuarios = 0;
  if (valor_mensal === null || valor_mensal === undefined || isNaN(Number(valor_mensal))) valor_mensal = 0;
  if (valor_anual === null || valor_anual === undefined || isNaN(Number(valor_anual))) valor_anual = 0;

  const { cents } = require('../utils/security');
  let mensalCents = 0;
  let anualCents = 0;
  try {
    mensalCents = cents(valor_mensal);
    anualCents = cents(valor_anual);
  } catch (e) {
    return res.status(400).json({ error: 'Valores monetários inválidos.' });
  }

  if (!nome || nome.trim() === '') {
    return res.status(400).json({ error: 'O nome do plano é obrigatório.' });
  }

  if (valor_mensal !== undefined && Number(valor_mensal) < 0) {
    return res.status(400).json({ error: 'O valor mensal do plano não pode ser negativo.' });
  }

  try {
    await db.runAsync(`
      UPDATE PlanosSaaS 
      SET nome = ?, max_quadras = ?, max_usuarios = ?, valor_mensal = ?, valor_anual = ? 
      WHERE id = ?
    `, [nome, max_quadras, max_usuarios, mensalCents, anualCents, id]);

    logAuditEvent(req.user.id, 'SaaS: Plano Editado', `Plano ID: ${id}, Nome: ${nome}, Valor: ${valor_mensal}, Anual: ${valor_anual}`, req.ip);
    res.json({ message: 'Plano atualizado com sucesso.' });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao atualizar plano.' });
  }
};

// Helper para decodificar chave Base32 usada no 2FA (TOTP)
function base32Decode(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  let hex = '';
  for (let i = 0; i < base32.length; i++) {
    const val = alphabet.indexOf(base32.charAt(i).toUpperCase());
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    const chunk = bits.substring(i, i + 8);
    hex = hex + Number.parseInt(chunk, 2).toString(16).padStart(2, '0');
  }
  return Buffer.from(hex, 'hex');
}

// Validador TOTP de 6 dígitos baseado em tempo (janela de aceitação de 30s)
function verifyTOTP(secret, code, window = 1) {
  try {
    const key = base32Decode(secret);
    const epoch = Math.round(new Date().getTime() / 1000.0);
    const timeStep = Math.floor(epoch / 30);

    for (let i = -window; i <= window; i++) {
      const step = timeStep + i;
      const timeBuffer = Buffer.alloc(8);
      timeBuffer.writeUInt32BE(Math.floor(step / 0x100000000), 0);
      timeBuffer.writeUInt32BE(step & 0xffffffff, 4);

      const hmac = crypto.createHmac('sha1', key).update(timeBuffer).digest();
      const offset = hmac[hmac.length - 1] & 0xf;
      const binary = ((hmac[offset] & 0x7f) << 24) |
                     ((hmac[offset + 1] & 0xff) << 16) |
                     ((hmac[offset + 2] & 0xff) << 8) |
                     (hmac[offset + 3] & 0xff);

      const otp = (binary % 1000000).toString().padStart(6, '0');
      if (otp === code) {
        return true;
      }
    }
  } catch (err) {
    logger.error('Erro na validação TOTP:', err);
  }
  return false;
}

const getActiveSessions = async (req, res) => {
  try {
    // Valid sessions are not an assertion of online presence.
    const sessions = await db.allAsync(`
      SELECT s.usuario_id, s.tenant_id, s.created, s.password_hash, u.senha_hash,
             a.nome AS arena_name
      FROM AuthSessions s JOIN Usuarios u ON u.id=s.usuario_id
      LEFT JOIN Arenas a ON a.id=s.tenant_id
      WHERE s.revoked=0 AND s.expires>? AND u.ativo=1
        AND COALESCE(u.activation_pending,0)=0 AND s.perfil=u.perfil
        AND s.tenant_id IS u.tenant_id
    `, [Date.now()]);

    const groups = new Map();
    for (const session of sessions) {
      if (session.password_hash !== require('../utils/security').hash(session.senha_hash)) continue;
      const id = session.tenant_id || 0;
      if (!groups.has(id)) groups.set(id, { arenaId: id, arenaName: session.arena_name || 'Conta sem arena / Master', users: new Set(), created: session.created });
      const group = groups.get(id);
      group.users.add(session.usuario_id);
      group.created = Math.min(group.created, session.created);
    }
    const formattedSessions = [...groups.values()].map(group => ({
      arenaId: group.arenaId, arenaName: group.arenaName,
      users: group.users.size, since: new Date(group.created).toISOString()
    }));

    res.json(formattedSessions);
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar sessões ativas.' });
  }
};

const changeMasterPassword = require('./passwordController').changeOwnPassword;

const getUsuariosSaaS = async (req, res) => {
  try {
    const users = await db.allAsync(`
      SELECT u.id, u.nome, u.email, u.perfil as role, u.ativo, u.tenant_id as arenaId, a.nome as arenaName, u.criado_em
      FROM Usuarios u
      LEFT JOIN Arenas a ON u.tenant_id = a.id
      WHERE u.perfil != 'SuperAdmin'
      ORDER BY u.criado_em DESC
    `);
    res.json(users);
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao listar usuários.' });
  }
};

const auditManagedUser = (req, user, event, details) => db.runAsync(
  'INSERT INTO LogsAuditoria (tenant_id, usuario_id, evento, detalhes, ip) VALUES (?, ?, ?, ?, ?)',
  [user.tenant_id, req.user.id, event, `Usuário ID: ${user.id}. ${details}`, req.ip]
);

const toggleUsuarioStatus = async (req, res) => {
  const ativo = req.body?.ativo;
  if (ativo !== 0 && ativo !== 1) return res.status(400).json({ error: 'Informe ativo como 0 ou 1.' });

  try {
    await ensureSecuritySchema(db);
    await db.transaction(async () => {
      const user = await db.getAsync('SELECT id, ativo, perfil, tenant_id, account_deleted_at FROM Usuarios WHERE id = ?', [req.params.id]);
      if (!user) throw httpError(404, 'Usuário não encontrado.');
      if (user.perfil === 'SuperAdmin') throw httpError(403, 'O status de um SuperAdmin não pode ser alterado aqui.');
      if (user.account_deleted_at) throw httpError(409, 'Esta conta foi excluída.');
      if (!ativo && await db.getAsync(`SELECT 1 FROM ResponsaveisCadastroArena r JOIN Arenas a ON a.id=r.arena_id
        LEFT JOIN ArenaClosures c ON c.tenant_id=a.id WHERE r.usuario_id=? AND a.status!=-1 AND c.finalizado_em IS NULL`, [user.id])) {
        throw httpError(409, 'A arena precisa de um titular ativo até concluir o encerramento ou a transferência.');
      }
      if (user.ativo !== ativo) await db.runAsync('UPDATE Usuarios SET ativo = ? WHERE id = ?', [ativo, user.id]);
      if (ativo === 0 || user.ativo !== ativo) await revokeUser(user.id);
      await auditManagedUser(req, user, 'SaaS: Status Usuário Alterado', `Estado solicitado: ${ativo === 1 ? 'Ativo' : 'Inativo'}.`);
    });
    res.json({ message: 'Status do usuário atualizado com sucesso.', ativo });
  } catch (err) {
    if (!err.status) logger.error(err);
    res.status(err.status || 500).json({ error: publicError(err, 'Erro ao alterar status do usuário.') });
  }
};

const resetUsuarioPassword = async (req, res) => {
  let recovery;
  try {
    await ensureSecuritySchema(db);
    recovery = await db.transaction(async () => {
      const user = await db.getAsync('SELECT id, email, perfil, tenant_id, activation_pending FROM Usuarios WHERE id = ?', [req.params.id]);
      if (!user) throw httpError(404, 'Usuário não encontrado.');
      if (user.perfil === 'SuperAdmin') throw httpError(403, 'Use a recuperação pessoal pelo e-mail cadastrado.');
      const origin = frontendUrl();
      const tentativa = user.activation_pending && user.tenant_id ? await arenaInvitations.prepararParaUsuario(user.id) : null;
      const code = tentativa ? null : await require('../services/recoveryService').createChallenge(user.id, user.activation_pending ? 'activation' : 'password');
      await revokeUser(user.id);
      await auditManagedUser(req, user, 'SaaS: Recuperação Solicitada', 'Sessões revogadas.');
      return { user, tentativa, url: code ? `${origin}/redefinir-senha?token=${encodeURIComponent(code)}` : null };
    });
  } catch (err) {
    if (!err.status) logger.error(err);
    return res.status(err.status || 500).json({ error: publicError(err, 'Falha ao preparar a recuperação.') });
  }

  let enviado = false;
  try {
    enviado = recovery.tentativa ? await arenaInvitations.enviar(recovery.tentativa) : Boolean(await require('../services/emailService').sendEmail(
      recovery.user.email, 'Redefinir senha', `Defina sua senha (validade: 1 hora): ${recovery.url}`
    ));
  } catch {
    logger.warn('Falha ao enviar e-mail de recuperação pelo Master.');
  }
  try {
    await auditManagedUser(req, recovery.user, 'SaaS: Envio de Recuperação', enviado ? 'Envio aceito pelo SMTP.' : 'O SMTP não confirmou o envio.');
  } catch (err) {
    logger.error('Falha ao registrar o resultado do envio de recuperação.', err);
  }
  const resultado = { sessoes_revogadas: true, email_enviado: enviado };
  if (!enviado) return res.status(503).json({ ...resultado, error: 'Falha no envio do link. Tente novamente.' });
  return res.json({ ...resultado, message: 'Link individual de redefinição enviado ao e-mail cadastrado.' });
};

const getUsuarioAcessos = async (req, res) => {
  const { id } = req.params;
  try {
    const logs = await db.allAsync(`
      SELECT evento, detalhes, ip, criado_em
      FROM LogsAuditoria
      WHERE usuario_id = ?
      ORDER BY criado_em DESC
      LIMIT 10
    `, [id]);
    res.json(logs);
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar acessos do usuário.' });
  }
};

const getComunicadosSaaS = async (req, res) => {
  try {
    const query = `
      SELECT c.id, c.mensagem as message, c.destino as audience, c.canal as channel, c.criado_em as createdAt, c.expira_em as expiresAt, c.ativo, c.agendado_em as scheduledAt, c.estado as state,
             (SELECT COUNT(*) FROM ComunicadoEntregas e WHERE e.comunicado_id=c.id AND e.estado='falhou') as failedDeliveries,
             (SELECT COUNT(*) FROM ComunicadoEntregas e WHERE e.comunicado_id=c.id AND e.estado='enviando') as uncertainDeliveries,
             CASE WHEN c.destino = 'all' THEN 'Todas as arenas' ELSE a.nome END as audienceLabel
      FROM ComunicadosSaaS c
      LEFT JOIN Arenas a ON c.destino = a.id
      WHERE c.ativo = 1 OR ? = 1
      ORDER BY c.criado_em DESC
    `;
    const rows = await db.allAsync(query, [req.query.historico === '1' ? 1 : 0]);
    res.json(rows);
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao listar comunicados.' });
  }
};

const createComunicadoSaaS = async (req, res) => {
  try {
    const service = require('../services/comunicadoService');
    const result = await service.criar(req.body);
    logAuditEvent(req.user.id, 'SaaS: Novo Comunicado', 'Comunicado ID: ' + result.id, req.ip);
    if (!result.agendado) service.processar().catch(error => logger.error('[Comunicados]', error));
    res.json({ ...result, message: result.agendado ? 'Comunicado agendado.' : 'Comunicado recebido para envio.' });
  } catch (err) {
    res.status(err.status || 500).json({ error: require('../utils/security').publicError(err, 'Erro ao criar comunicado.') });
  }
};

const deleteComunicadoSaaS = async (req, res) => {
  const { id } = req.params;
  try {
    await db.runAsync('UPDATE ComunicadosSaaS SET ativo = 0 WHERE id = ?', [id]);
    logAuditEvent(req.user.id, 'SaaS: Remover Comunicado', `Comunicado ID: ${id} desativado`, req.ip);
    res.json({ message: 'Comunicado removido com sucesso.' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao remover comunicado.' });
  }
};

const syncEnvFile = (keyValues) => {
  try {
    const fs = require("node:fs");
    const path = require("node:path");
    const envPath = path.join(__dirname, '../../.env');
    if (!fs.existsSync(envPath)) return;

    let content = fs.readFileSync(envPath, 'utf8');
    for (const [key, val] of Object.entries(keyValues)) {
      if (val === undefined || val === null) continue;
      const regex = new RegExp(`^${key}=.*$`, 'm');
      if (regex.test(content)) {
        content = content.replace(regex, `${key}=${val}`);
      } else {
        content += `\n${key}=${val}`;
      }
      process.env[key] = String(val);
    }
    fs.writeFileSync(envPath, content, 'utf8');
    logger.log('[SaaS Config] Arquivo .env e process.env sincronizados com sucesso!');
  } catch (err) {
    logger.error('Erro ao sincronizar .env:', err);
  }
};

const getConfiguracoesSaaS = async (req, res) => {
  try {
    const politica = await require('../services/saasCalendarService').lerPolitica();
    const configs = await db.allAsync('SELECT chave, valor FROM ConfiguracoesSaaS');
    const reasonsRows = await db.allAsync('SELECT motivo FROM MotivosCancelamento WHERE tenant_id IS NULL OR tenant_id = 0 ORDER BY id');

    const configMap = {};
    configs.forEach(c => {
      configMap[c.chave] = c.valor;
    });

    const dbClientId = configMap['mp_client_id'] || process.env.MERCADO_PAGO_CLIENT_ID || '';
    const dbClientSecret = await require('../services/credentialService').readCredential('mp_client_secret');
    const dbMasterToken = await require('../services/credentialService').readCredential('mp_master_access_token');
    const dbWebhookSecret = await require('../services/credentialService').readCredential('mp_webhook_secret');

    res.json({
      dias_trial: String(politica.diasTrial),
      trial_ativo: politica.trialAtivo ? '1' : '0',
      dias_tolerancia_bloqueio: politica.diasTolerancia,
      data_faturamento: require('../utils/dateUtils').getTodayString(),
      manutencao_ativa: configMap['manutencao_ativa'] || '0',
      manutencao_mensagem: configMap['manutencao_mensagem'] || '',
      mp_client_id: dbClientId,
      has_mp_client_secret: Boolean(dbClientSecret),
      has_mp_master_access_token: Boolean(dbMasterToken),
      has_mp_webhook_secret: Boolean(dbWebhookSecret),
      reasons: reasonsRows.map(r => r.motivo)
    });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar configurações.' });
  }
};

async function updateGeneralConfigs(body) {
  const { trial_ativo, dias_trial, dias_abandono_cadastro, manutencao_ativa, manutencao_mensagem } = body;

  if (trial_ativo !== undefined) {
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['trial_ativo', trial_ativo === '1' || trial_ativo === true ? '1' : '0']);
  }
  if (dias_trial !== undefined) {
    const trialNum = Number(dias_trial);
    if (!/^\d+$/.test(String(dias_trial)) || !Number.isInteger(trialNum) || trialNum < 0 || trialNum > 365) {
      throw require('../utils/security').httpError(400, 'O período de trial deve ser um inteiro entre 0 e 365 dias.');
    }
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['dias_trial', String(trialNum)]);
  }
  if (body.dias_tolerancia_bloqueio !== undefined) {
    const value = body.dias_tolerancia_bloqueio;
    if (!/^\d+$/.test(String(value)) || Number(value) > 365) {
      throw require('../utils/security').httpError(400, 'A tolerância deve ser um inteiro entre 0 e 365 dias.');
    }
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['dias_tolerancia_bloqueio', String(Number(value))]);
  }
  if (dias_abandono_cadastro !== undefined) {
    const diasNum = Math.max(1, Number.parseInt(dias_abandono_cadastro, 10) || 7);
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['dias_abandono_cadastro', String(diasNum)]);
  }
  if (manutencao_ativa !== undefined) {
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['manutencao_ativa', String(manutencao_ativa)]);
  }
  if (manutencao_mensagem !== undefined) {
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS (chave, valor) VALUES (?, ?)', ['manutencao_mensagem', String(manutencao_mensagem)]);
  }
}

async function updateMercadoPagoConfigs(body) {
  if (body.mp_client_id !== undefined) {
    const value = String(body.mp_client_id).trim();
    if (value && !/^\d{16}$/.test(value)) throw require('../utils/security').httpError(400, 'Mercado Pago: Client ID invalido.');
    await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES(?,?)',['mp_client_id',value]);
  }
  for (const key of ['mp_client_secret','mp_master_access_token','mp_webhook_secret']) {
    if (typeof body[key] === 'string' && body[key].trim()) {
      await db.runAsync('INSERT OR REPLACE INTO ConfiguracoesSaaS(chave,valor) VALUES(?,?)',[key,encrypt(body[key].trim())]);
    }
  }
}

async function updateReasonsList(reasons) {
  if (!Array.isArray(reasons)) return;
  if (reasons.some(reason => typeof reason !== 'string')) {
    throw require('../utils/security').httpError(400, 'Os motivos devem ser textos.');
  }
  await db.runAsync('DELETE FROM MotivosCancelamento WHERE tenant_id IS NULL OR tenant_id = 0');
  for (const r of reasons) {
    if (r.trim()) {
      await db.runAsync('INSERT INTO MotivosCancelamento (tenant_id, motivo) VALUES (NULL, ?)', [r.trim()]);
    }
  }
}

const updateConfiguracoesSaaS = async (req, res) => {
  try {
    await db.transaction(async () => {
      await updateGeneralConfigs(req.body);
      await updateMercadoPagoConfigs(req.body);
      await updateReasonsList(req.body.reasons);
    });

    logAuditEvent(req.user.id, 'SaaS: Configurações Atualizadas', 'Parâmetros globais do sistema e credenciais de gateway foram salvos', req.ip);
    res.json({ message: 'Configurações atualizadas com sucesso!' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: require('../utils/security').publicError(err) });
    logger.error(err);
    res.status(500).json({ error: 'Erro ao salvar configurações.' });
  }
};

const triggerAutoBlockCron = async (req, res) => {
  try {
    const { executarBloqueioInadimplencia } = require('../jobs/bloqueioInadimplencia');
    const result = await executarBloqueioInadimplencia();
    res.json({ message: 'Verificação de inadimplência executada com sucesso.', result });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao executar verificação de inadimplência.' });
  }
};

module.exports = { 
  getInvoiceReconciliation: invoiceReconciliation(false), consultInvoiceReconciliation: invoiceReconciliation(true),
  getArenas, getMetrics, toggleArenaStatus, getArenaById, resendArenaInvitation,
  createArena, updateArena, deleteArena,
  getPlanosSaaS, updatePlanoSaaS, updateArenaPlan, getFaturasSaaS, getAllFaturasSaaS, payFaturaSaaS, getAuditoriaMaster,
  getActiveSessions, changeMasterPassword,
  getUsuariosSaaS, toggleUsuarioStatus, resetUsuarioPassword, getUsuarioAcessos,
  getComunicadosSaaS, createComunicadoSaaS, deleteComunicadoSaaS,
  getConfiguracoesSaaS, updateConfiguracoesSaaS,
  triggerAutoBlockCron, handleSaaSWebhook, handleSaaSOrdersWebhook
};
