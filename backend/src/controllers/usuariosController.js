const logger = require('../utils/safeLogger').forModule('usuariosController');
const bcrypt = require('bcrypt');
const db = require('../config/database');
const logAuditEvent = require('../utils/auditLogger');
const { assertManagedUser } = require('../utils/permissions');
const { revokeUser } = require('../services/sessionService');
const { managedWrite } = require('../services/userManagementService');

// ─── LISTAR USUÁRIOS ─────────────────────────────────────────────────────────
const listarUsuarios = async (req, res) => {
  try {
    const usuarios = await db.allAsync(
      `SELECT id, nome, email, perfil, criado_em, cliente_id, ativo 
       FROM Usuarios 
       WHERE tenant_id = ? AND (perfil IS NULL OR (perfil != 'Cliente' AND perfil != 'cliente')) 
       ORDER BY nome ASC`,
      [req.user.tenant_id]
    );
    res.json(usuarios);
  } catch (error) {
    logger.error(error);
    res.status(500).json({ error: 'Erro ao buscar usuários.' });
  }
};

// ─── CRIAR USUÁRIO ───────────────────────────────────────────────────────────
const criarUsuario = async (req, res) => {
  const { nome, email, perfil } = req.body;
  const admin_id = req.user.id;
  const ip = req.headers['x-forwarded-for'] || req.ip;

  if (!nome || !email || !perfil) {
    return res.status(400).json({ error: 'Todos os campos são obrigatórios para criação.' });
  }

  try {
    const tenant_id = req.user.tenant_id;
    assertManagedUser(req.user, null, perfil);

    // Validar limite de usuários do plano SaaS da arena
    const arenaPlano = await db.getAsync(`
      SELECT p.nome, p.max_usuarios 
      FROM Arenas a
      LEFT JOIN PlanosSaaS p ON a.plano_id = p.id
      WHERE a.id = ?
    `, [tenant_id]);

    if (arenaPlano && arenaPlano.max_usuarios) {
      const usersCount = await db.getAsync(
        "SELECT COUNT(*) as total FROM Usuarios WHERE tenant_id = ? AND (perfil IS NULL OR (perfil != 'Cliente' AND perfil != 'cliente'))",
        [tenant_id]
      );
      if (usersCount && usersCount.total >= arenaPlano.max_usuarios) {
        return res.status(403).json({
          error: `Limite de usuários atingido para o plano ${arenaPlano.nome} (máximo ${arenaPlano.max_usuarios} funcionários). Faça upgrade do seu plano para adicionar novos usuários.`,
          code: 'PLAN_LIMIT_REACHED',
          limite: arenaPlano.max_usuarios,
          atual: usersCount.total
        });
      }
    }

    const { secret } = require('../utils/security');
    const { prepararParaUsuario, enviarComEsperaLimitada } = require('../services/arenaInvitationService');
    const senhaHash = await bcrypt.hash(secret(), 12);
    const { id, tentativa } = await managedWrite(req.user, null, perfil, async () => {
      const user = await db.runAsync('INSERT INTO Usuarios(tenant_id,nome,email,senha_hash,perfil,activation_pending) VALUES(?,?,?,?,?,1)',
        [tenant_id, nome, email.trim().toLowerCase(), senhaHash, perfil]);
      return { id: user.lastID, tentativa: await prepararParaUsuario(user.lastID) };
    });
    logAuditEvent(admin_id, 'Convite de usuario', 'Usuario ID: ' + id, ip);

    const inviteStatus = await enviarComEsperaLimitada(tentativa);
    res.status(201).json({
      message: 'Usuário criado com sucesso.',
      id,
      convite_status: inviteStatus,
      email_enviado: inviteStatus === 'aceito',
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: require('../utils/security').publicError(error) });
    logger.error(error);
    if (error.message && error.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'Já existe um usuário cadastrado com este e-mail.' });
    }
    res.status(500).json({ error: 'Erro ao criar usuário.' });
  }
};

// ─── EDITAR USUÁRIO ──────────────────────────────────────────────────────────
const editarUsuario = async (req, res) => {
  const { id } = req.params;
  const { nome, email, perfil, senha } = req.body;
  const admin_id = req.user.id;
  const ip = req.headers['x-forwarded-for'] || req.ip;

  if (!nome || !email || !perfil) {
    return res.status(400).json({ error: 'Nome, e-mail e perfil são obrigatórios.' });
  }

  try {
    const target = await db.getAsync('SELECT id, tenant_id, perfil FROM Usuarios WHERE id = ? AND tenant_id = ?', [id, req.user.tenant_id]);
    if (!target) return res.status(404).json({ error: 'Usuário não encontrado.' });
    assertManagedUser(req.user, target, perfil);
    if (senha !== undefined) return res.status(400).json({ error: 'Use a troca de senha pessoal ou recuperação por e-mail.' });
    let sql = `UPDATE Usuarios SET nome = ?, email = ?, perfil = ? WHERE id = ? AND tenant_id = ?`;
    let params = [nome, email, perfil, id, req.user.tenant_id];



    const result = await managedWrite(req.user, id, perfil, async (currentTarget) => {
      if (perfil !== currentTarget.perfil && await db.getAsync('SELECT 1 FROM ResponsaveisCadastroArena WHERE usuario_id=? AND arena_id=?', [id, req.user.tenant_id])) {
        throw require('../utils/security').httpError(409, 'Transfira a titularidade antes de alterar o perfil do titular.');
      }
      const updated = await db.runAsync(sql, params);
      await revokeUser(id);
      return updated;
    });
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Usuário não encontrado.' });
    }

    logAuditEvent(admin_id, 'Edição de Usuário', `Editou os dados do usuário ID ${id}`, ip);
    res.json({ message: 'Usuário atualizado com sucesso.' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: require('../utils/security').publicError(error) });
    logger.error(error);
    if (error.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'O e-mail informado já está em uso por outro usuário.' });
    }
    res.status(500).json({ error: 'Erro ao editar usuário.' });
  }
};

// ─── EXCLUIR USUÁRIO ─────────────────────────────────────────────────────────
const excluirUsuario = async (req, res) => {
  const { id } = req.params;
  const admin_id = req.user.id;
  const ip = req.headers['x-forwarded-for'] || req.ip;

  // Evita que o admin exclua a si mesmo
  if (Number(id) === Number(admin_id)) {
    return res.status(400).json({ error: 'Você não pode excluir a sua própria conta.' });
  }

  try {
    const usuario = await db.getAsync(`SELECT id, tenant_id, perfil FROM Usuarios WHERE id = ? AND tenant_id = ?`, [id, req.user.tenant_id]);
    if (!usuario) return res.status(404).json({ error: 'Usuário não encontrado.' });
    assertManagedUser(req.user, usuario, usuario.perfil);
    if (usuario && usuario.perfil === 'Administrador') {
      return res.status(403).json({ error: 'Não é possível excluir um Administrador.' });
    }

    const result = await managedWrite(req.user, id, null, async () => {
      const tenant = req.user.tenant_id;
      const ownership = await db.getAsync('SELECT 1 FROM ResponsaveisCadastroArena WHERE usuario_id=? AND arena_id=?', [id,tenant]);
      if (ownership) throw require('../utils/security').httpError(409, 'Transfira a titularidade antes de remover o acesso.');
      await db.runAsync('UPDATE AuthSessions SET revoked=1 WHERE usuario_id=? AND tenant_id=?', [id,tenant]);
      await db.runAsync('DELETE FROM SessoesAtivas WHERE usuario_id=? AND tenant_id=?', [id,tenant]);
      await db.runAsync('DELETE FROM ConvitesAtivacao WHERE usuario_id=? AND arena_id=?', [id,tenant]);
      await db.runAsync("UPDATE RecoveryChallenges SET used=1 WHERE usuario_id=? AND purpose='activation'", [id]);
      await db.runAsync("UPDATE ArenaOwnershipTransfers SET estado='cancelada' WHERE tenant_id=? AND destinatario_id=? AND estado='pendente'", [tenant,id]);
      await db.runAsync('UPDATE OAuthStates SET usado=1 WHERE tenant_id=? AND usuario_id=?', [tenant,id]);
      const removed = await db.runAsync('UPDATE Usuarios SET tenant_id=NULL WHERE id=? AND tenant_id=?', [id,tenant]);
      if (removed.changes) await require('../utils/auditLogger').logArenaAuditEvent(tenant, admin_id, 'Acesso à arena removido', `Usuário ID ${id}`, ip);
      return removed;
    });
    
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Usuário não encontrado.' });
    }

    res.json({ message: 'Acesso à arena removido com sucesso.' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: require('../utils/security').publicError(error) });
    logger.error(error);
    res.status(500).json({ error: 'Erro ao excluir usuário.' });
  }
};

module.exports = {
  listarUsuarios,
  criarUsuario,
  editarUsuario,
  excluirUsuario
};
