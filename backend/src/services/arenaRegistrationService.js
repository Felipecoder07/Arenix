const db = require('../config/database');
const { httpError } = require('../utils/security');
const calendar = require('./saasCalendarService');
const dates = require('../utils/dateUtils');
const invitations = require('./arenaInvitationService');
const { logArenaAuditEvent } = require('../utils/auditLogger');
const { valorDoCiclo, planoPublico } = require('./saasPlanPrice');

async function cadastrarArena({ nome, adminNome, email, senhaHash, telefone, endereco, planoId, diaVencimento,
  convite = false, masterActor, ofertaConfirmada }) {
  if (typeof nome !== 'string' || !nome.trim() || typeof email !== 'string' ||
      email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw httpError(400, 'Informe nome e e-mail válidos.');
  }
  email = email.trim().toLowerCase();
  await require('../config/securitySchema').ensureSecuritySchema(db);
  return db.transaction(async () => {
    const config = await calendar.configurarCadastro();
    const ciclo = ofertaConfirmada?.ciclo ?? 'mensal';
    const plano = await db.getAsync('SELECT * FROM PlanosSaaS WHERE id = ?', [planoId]);
    const valor = plano && valorDoCiclo(plano, ciclo);
    if (ofertaConfirmada) {
      if (!plano || /^(enterprise|empresa)$/i.test(plano.nome) || !Number.isSafeInteger(valor) || valor <= 0) {
        throw Object.assign(httpError(409, 'Esta oferta está indisponível. Escolha outro plano ou ciclo.'), {
          code: 'SIGNUP_OFFER_UNAVAILABLE', diasTrial: config.diasTrial,
        });
      }
      if (ofertaConfirmada.valor !== valor || ofertaConfirmada.trial !== config.diasTrial) {
        throw Object.assign(httpError(409, 'A oferta do cadastro mudou. Confira a condição atualizada e confirme novamente.'), {
          code: ofertaConfirmada.valor !== valor ? 'SIGNUP_PRICE_CHANGED' : 'SIGNUP_TRIAL_CHANGED',
          diasTrial: config.diasTrial,
          plano: planoPublico(plano),
        });
      }
    }
    if (await db.getAsync('SELECT id FROM Usuarios WHERE LOWER(email) = ?', [email])) {
      throw httpError(400, 'E-mail já cadastrado.');
    }
    if (!plano) throw httpError(404, 'Plano não encontrado.');
    if (diaVencimento !== undefined && calendar.validarDia(diaVencimento) !== config.diaVencimento) {
      throw httpError(400, 'No cadastro, o vencimento acompanha o início da assinatura após o trial. Altere o dia depois, na edição da arena.');
    }
    const base = nome.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'arena';
    let slug = base;
    for (let suffix = 2; await db.getAsync('SELECT id FROM Arenas WHERE slug = ?', [slug]); suffix++) slug = `${base}-${suffix}`;
    const status = convite ? 1 : config.arenaStatus;
    const result = await db.runAsync(`INSERT INTO Arenas
      (nome,slug,email,telefone,endereco,plano_id,dia_vencimento,trial_expira_em,status,ciclo_cobranca,motivo_bloqueio,criado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [nome.trim(),slug,email,telefone || null,endereco || null,plano.id,config.diaVencimento,config.trialExpiraEm,status,ciclo,status === 0 ? 'cadastro' : null,config.criadoEm]);
    const tenantId = result.lastID;
    const user = await db.runAsync(`INSERT INTO Usuarios (nome,email,senha_hash,perfil,tenant_id,activation_pending)
      VALUES (?,?,?,'Administrador',?,?)`, [adminNome,email,senhaHash,tenantId,convite ? 1 : 0]);
    await invitations.registrarResponsavel(tenantId, user.lastID);
    const tentativaConvite = convite ? await invitations.prepararParaUsuario(user.lastID) : null;
    if (status === 0) {
      const hoje = dates.getTodayString();
      await db.runAsync(`INSERT INTO FaturasSaaS
        (tenant_id,plano_id,valor,ciclo,descricao,data_vencimento,periodo_fim,status)
        VALUES (?,?,?,?,?,?,?,'Pendente')`, [tenantId,plano.id,valor,ciclo,
        `Assinatura Inicial Plano ${plano.nome}`,hoje,dates.calcularProximaDataVencimento(hoje,config.diaVencimento,ciclo)]);
    }
    if (masterActor) {
      await logArenaAuditEvent(tenantId, masterActor.id, 'SaaS: Arena Criada', 'Cadastro realizado pelo Master.', masterActor.ip);
    }
    return { tenantId, usuarioId: user.lastID, tentativaConvite };
  });
}

module.exports = { cadastrarArena };
