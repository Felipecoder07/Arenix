const db = require('../config/database');
const { ensureSecuritySchema } = require('../config/securitySchema');
const { frontendUrl, httpError, secret } = require('../utils/security');
const logger = require('../utils/safeLogger').forModule('arenaInvitationService');

const tempoEnvio = 15 * 60 * 1000;
const enviosAtivos = new Set();

async function registrarResponsavel(arenaId, usuarioId) {
  await db.runAsync('INSERT INTO ResponsaveisCadastroArena (arena_id, usuario_id) VALUES (?, ?)', [arenaId, usuarioId]);
}

async function obterResponsavel(arenaId) {
  const vinculo = await db.getAsync('SELECT usuario_id FROM ResponsaveisCadastroArena WHERE arena_id = ?', [arenaId]);
  if (vinculo) {
    return db.getAsync(`SELECT id, email, ativo, activation_pending FROM Usuarios
      WHERE id = ? AND tenant_id = ? AND perfil = 'Administrador'`, [vinculo.usuario_id, arenaId]);
  }
  const admins = await db.allAsync(`SELECT id, email, ativo, activation_pending FROM Usuarios
    WHERE tenant_id = ? AND perfil = 'Administrador' LIMIT 2`, [arenaId]);
  return admins.length === 1 ? admins[0] : undefined;
}

function resultadoEnvio(registro) {
  if (registro?.resultado_envio !== 'enviando') return registro?.resultado_envio ?? null;
  const emCurso = enviosAtivos.has(registro.tentativa_id) || Date.now() - registro.ultimo_envio_em < tempoEnvio;
  return emCurso ? 'enviando' : 'incerto';
}

const obterRegistro = (arenaId, usuarioId) => db.getAsync(`SELECT tentativa_id, ultimo_envio_em, resultado_envio
  FROM ConvitesAtivacao WHERE arena_id = ? AND usuario_id = ?`, [arenaId, usuarioId]);

async function obterEstado(arenaId) {
  await ensureSecuritySchema(db);
  const usuario = await obterResponsavel(arenaId);
  const registro = usuario && await obterRegistro(arenaId, usuario.id);
  const resultado = resultadoEnvio(registro);
  return {
    status: usuario ? (usuario.activation_pending ? 'pendente' : 'ativado') : 'desconhecido',
    ultimo_envio_em: registro?.ultimo_envio_em ?? null,
    resultado_envio: resultado,
    pode_reenviar: usuario?.ativo === 1 && Boolean(usuario.activation_pending) && resultado !== 'enviando'
  };
}

// A checagem, a reserva da tentativa e a troca do link pertencem à mesma transação.
async function prepararTentativa(arenaId, usuario) {
  if (!usuario || usuario.ativo !== 1 || !usuario.activation_pending) {
    throw httpError(409, 'Nenhum responsável ativo com ativação pendente foi identificado.');
  }
  const registro = await obterRegistro(arenaId, usuario.id);
  if (resultadoEnvio(registro) === 'enviando') throw httpError(409, 'Já existe um envio de convite em andamento.');

  const tentativaId = secret();
  await db.runAsync(`INSERT INTO ConvitesAtivacao (arena_id, usuario_id, tentativa_id, ultimo_envio_em, resultado_envio)
    VALUES (?, ?, ?, ?, 'enviando') ON CONFLICT(arena_id, usuario_id) DO UPDATE SET
    tentativa_id = excluded.tentativa_id, ultimo_envio_em = excluded.ultimo_envio_em, resultado_envio = 'enviando'`,
  [arenaId, usuario.id, tentativaId, Date.now()]);
  const code = await require('./recoveryService').createChallenge(usuario.id, 'activation');
  return { arenaId, usuarioId: usuario.id, email: usuario.email, tentativaId, code };
}

async function prepararParaUsuario(usuarioId) {
  await ensureSecuritySchema(db);
  return db.transaction(async () => {
    const usuario = await db.getAsync(`SELECT u.id, u.email, u.tenant_id, u.ativo, u.activation_pending
      FROM Usuarios u JOIN Arenas a ON a.id = u.tenant_id
      WHERE u.id = ? AND u.perfil != 'SuperAdmin' AND a.status != -1`, [usuarioId]);
    if (!usuario) throw httpError(409, 'A conta não está disponível para envio de convite.');
    return prepararTentativa(usuario.tenant_id, usuario);
  });
}

async function enviarComResultado(tentativa) {
  if (enviosAtivos.has(tentativa.tentativaId)) return 'enviando';
  enviosAtivos.add(tentativa.tentativaId);
  let estado = 'falhou';
  try {
    const emissao = await db.getAsync(`SELECT u.email FROM ConvitesAtivacao c
      JOIN Usuarios u ON u.id = c.usuario_id AND u.tenant_id = c.arena_id
      JOIN Arenas a ON a.id = c.arena_id
      WHERE c.arena_id = ? AND c.usuario_id = ? AND c.tentativa_id = ? AND c.resultado_envio = 'enviando'
        AND u.ativo = 1 AND u.activation_pending = 1 AND u.email = ? AND a.status != -1`,
    [tentativa.arenaId, tentativa.usuarioId, tentativa.tentativaId, tentativa.email]);
    if (emissao) {
      const url = `${frontendUrl()}/redefinir-senha?token=${encodeURIComponent(tentativa.code)}`;
      estado = 'incerto';
      const resultado = await require('./emailService').sendEmail(
        emissao.email, 'Ative seu acesso', `Defina sua senha (validade: 1 hora): ${url}`, { deliveryStatus: true }
      );
      if (resultado === true || resultado === 'enviado') estado = 'aceito';
      if (resultado === false || resultado === 'falhou') estado = 'falhou';
    }
  } catch {
    logger.warn('Falha ao enviar convite de ativação.');
  }

  try {
    await db.runAsync(`UPDATE ConvitesAtivacao SET resultado_envio = ?
      WHERE arena_id = ? AND usuario_id = ? AND tentativa_id = ? AND resultado_envio = 'enviando'`,
    [estado, tentativa.arenaId, tentativa.usuarioId, tentativa.tentativaId]);
  } catch (error) {
    logger.error('Falha ao registrar o resultado do convite de ativação.', error);
  } finally {
    enviosAtivos.delete(tentativa.tentativaId);
  }
  return estado;
}

async function enviar(tentativa) {
  return (await enviarComResultado(tentativa)) === 'aceito';
}

async function enviarComEsperaLimitada(tentativa) {
  // A resposta pode sair antes do SMTP. O serviço continua registrando o resultado.
  let timer;
  try {
    return await Promise.race([
      enviarComResultado(tentativa),
      new Promise(resolve => { timer = setTimeout(() => resolve('enviando'), 4000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function reenviar(arenaId) {
  await ensureSecuritySchema(db);
  const tentativa = await db.transaction(async () => {
    if (!await db.getAsync('SELECT id FROM Arenas WHERE id = ? AND status != -1', [arenaId])) {
      throw httpError(404, 'Arena não encontrada.');
    }
    return prepararTentativa(arenaId, await obterResponsavel(arenaId));
  });
  const emailEnviado = await enviar(tentativa);
  return { ativacao_responsavel: await obterEstado(arenaId), email_enviado: emailEnviado };
}

module.exports = { registrarResponsavel, prepararParaUsuario, enviar, enviarComEsperaLimitada, reenviar, obterEstado };
