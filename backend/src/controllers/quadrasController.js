const logger = require('../utils/safeLogger').forModule('quadrasController');
const db = require('../config/database');
const logAuditEvent = require('../utils/auditLogger');
const { cents, httpError } = require('../utils/security');
const { contarQuadrasAtivas } = require('../services/arenaPlanService');

async function validarVagaParaQuadraAtiva(tenantId) {
  const plano = await db.getAsync(`
    SELECT p.nome, p.max_quadras FROM Arenas a
    JOIN PlanosSaaS p ON a.plano_id = p.id WHERE a.id = ?
  `, [tenantId]);
  if (!plano || plano.max_quadras <= 0) return;
  const atual = await contarQuadrasAtivas(tenantId);
  if (atual >= plano.max_quadras) {
    throw Object.assign(httpError(403, `O plano ${plano.nome} permite até ${plano.max_quadras} quadras ativas. Desative uma quadra ou troque de plano para continuar.`), {
      code: 'PLAN_LIMIT_REACHED', limite: plano.max_quadras, atual,
    });
  }
}

function responderLimiteDeQuadras(res, { message, code, limite, atual }) {
  return res.status(403).json({ error: message, code, limite, atual });
}

function validCourtHours(opening, closing) {
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return typeof opening === 'string' && typeof closing === 'string'
    && time.test(opening) && (time.test(closing) || closing === '24:00')
    && opening < closing;
}

// Listar quadras filtrando pelo tenant do usuário logado
const listarQuadras = async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const quadras = await db.allAsync("SELECT * FROM Quadras WHERE tenant_id = ? AND status != 'Excluida' ORDER BY nome ASC", [tenant_id]);
    
    const formatted = quadras.map(q => {
      let modalidades = [];
      if (q.modalidades) {
        try {
          modalidades = typeof q.modalidades === 'string' ? JSON.parse(q.modalidades) : q.modalidades;
        } catch {
          modalidades = [{ nome: q.tipo || 'Beach Tennis', preco: q.preco_base || 80 }];
        }
      } else if (q.tipo) {
        modalidades = q.tipo === 'Areia' 
          ? [
              { nome: 'Beach Tennis', preco: q.preco_base || 80 },
              { nome: 'Vôlei de Praia', preco: q.preco_base || 80 },
              { nome: 'Futevôlei', preco: q.preco_base || 80 }
            ]
          : [{ nome: q.tipo, preco: q.preco_base || 80 }];
      }

      const normalizedModalidades = (Array.isArray(modalidades) ? modalidades : []).map(m => {
        if (typeof m === 'string') {
          return { nome: m, preco: (q.preco_base != null ? q.preco_base : 8000) / 100 };
        }
        return { nome: m.nome, preco: Number(m.preco != null ? m.preco : q.preco_base || 8000) / 100 };
      });

      return { ...q, preco_base: (q.preco_base != null ? q.preco_base : 8000) / 100, modalidades: normalizedModalidades };
    });

    res.json(formatted);
  } catch (error) {
    logger.error('Erro ao buscar quadras:', error);
    res.status(500).json({ error: 'Erro ao buscar quadras.' });
  }
};

// Criar nova quadra
const criarQuadra = async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const { nome, tipo, modalidades, preco_base, hora_abertura = '07:00', hora_fechamento = '22:00' } = req.body;

    if (!nome || !tipo) {
      return res.status(400).json({ error: 'Nome e tipo de quadra são obrigatórios.' });
    }
    if (!validCourtHours(hora_abertura, hora_fechamento)) {
      return res.status(400).json({ error: 'Informe horários válidos. O fechamento deve ser depois da abertura.' });
    }

    const basePrice = preco_base != null ? cents(preco_base) : 8000;

    let modalList = [];
    if (Array.isArray(modalidades) && modalidades.length > 0) {
      modalList = modalidades.map(m => {
        if (typeof m === 'string') return { nome: m, preco: basePrice };
        return { nome: m.nome, preco: m.preco != null ? cents(m.preco) : basePrice };
      });
    } else {
      modalList = tipo === 'Areia'
        ? [
            { nome: 'Beach Tennis', preco: basePrice },
            { nome: 'Vôlei de Praia', preco: basePrice },
            { nome: 'Futevôlei', preco: basePrice }
          ]
        : [{ nome: tipo, preco: basePrice }];
    }

    const modalJson = JSON.stringify(modalList);

    const insert = await db.transaction(async () => {
      await validarVagaParaQuadraAtiva(tenant_id);
      return db.runAsync(
        `INSERT INTO Quadras (tenant_id, nome, tipo, modalidades, preco_base, hora_abertura, hora_fechamento, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Ativa')`,
        [tenant_id, nome, tipo, modalJson, basePrice, hora_abertura, hora_fechamento]
      );
    });

    logAuditEvent(req.user.id, 'Criação de Quadra', `Criou a quadra "${nome}" (${tipo})`, req.ip);

    res.status(201).json({ 
      id: insert.lastID, 
      nome, 
      tipo, 
      modalidades: modalList,
      preco_base: basePrice, 
      hora_abertura,
      hora_fechamento,
      status: 'Ativa' 
    });
  } catch (error) {
    if (error.code === 'PLAN_LIMIT_REACHED') return responderLimiteDeQuadras(res, error);
    logger.error('Erro ao criar quadra:', error);
    res.status(500).json({ error: 'Erro ao criar quadra.' });
  }
};

// Atualizar quadra
const atualizarQuadra = async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const quadraId = req.params.id;
    const { nome, tipo, modalidades, preco_base, status } = req.body;

    // Verificar se a quadra existe e pertence ao tenant
    const quadra = await db.getAsync('SELECT id, hora_abertura, hora_fechamento FROM Quadras WHERE id = ? AND tenant_id = ?', [quadraId, tenant_id]);
    if (!quadra) {
      return res.status(404).json({ error: 'Quadra não encontrada.' });
    }

    const { hora_abertura = quadra.hora_abertura, hora_fechamento = quadra.hora_fechamento } = req.body;
    if (!validCourtHours(hora_abertura, hora_fechamento)) {
      return res.status(400).json({ error: 'Informe horários válidos. O fechamento deve ser depois da abertura.' });
    }

    const basePrice = preco_base != null ? cents(preco_base) : 8000;

    let modalList = [];
    if (Array.isArray(modalidades) && modalidades.length > 0) {
      modalList = modalidades.map(m => {
        if (typeof m === 'string') return { nome: m, preco: basePrice };
        return { nome: m.nome, preco: m.preco != null ? cents(m.preco) : basePrice };
      });
    } else {
      modalList = tipo === 'Areia'
        ? [
            { nome: 'Beach Tennis', preco: basePrice },
            { nome: 'Vôlei de Praia', preco: basePrice },
            { nome: 'Futevôlei', preco: basePrice }
          ]
        : [{ nome: tipo || 'Beach Tennis', preco: basePrice }];
    }

    const modalJson = JSON.stringify(modalList);

    await db.transaction(async () => {
      if (status === 'Ativa') {
        const atual = await db.getAsync('SELECT status FROM Quadras WHERE id = ? AND tenant_id = ?', [quadraId, tenant_id]);
        if (atual?.status !== 'Ativa') await validarVagaParaQuadraAtiva(tenant_id);
      }
      await db.runAsync(
        `UPDATE Quadras SET nome = ?, tipo = ?, modalidades = ?, preco_base = ?, hora_abertura = ?, hora_fechamento = ?,
         status = COALESCE(?, status) WHERE id = ? AND tenant_id = ?`,
        [nome, tipo, modalJson, basePrice, hora_abertura, hora_fechamento, status, quadraId, tenant_id]
      );
    });

    logAuditEvent(req.user.id, 'Edição de Quadra', `Atualizou a quadra "${nome}" (ID ${quadraId})`, req.ip);

    res.json({ message: 'Quadra atualizada com sucesso.' });
  } catch (error) {
    if (error.code === 'PLAN_LIMIT_REACHED') return responderLimiteDeQuadras(res, error);
    logger.error('Erro ao atualizar quadra:', error);
    res.status(500).json({ error: 'Erro ao atualizar quadra.' });
  }
};

// Alternar status da quadra (Ativar/Desativar em vez de excluir)
const alterarStatusQuadra = async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const quadraId = req.params.id;
    const { status } = req.body;

    const quadra = await db.transaction(async () => {
      const atual = await db.getAsync('SELECT id, nome, status FROM Quadras WHERE id = ? AND tenant_id = ?', [quadraId, tenant_id]);
      if (!atual) return null;
      if (status === 'Ativa' && atual.status !== 'Ativa') await validarVagaParaQuadraAtiva(tenant_id);
      await db.runAsync('UPDATE Quadras SET status = ? WHERE id = ? AND tenant_id = ?', [status, quadraId, tenant_id]);
      return atual;
    });
    if (!quadra) {
      return res.status(404).json({ error: 'Quadra não encontrada.' });
    }

    logAuditEvent(req.user.id, 'Status de Quadra', `Alterou o status da quadra "${quadra.nome || quadraId}" para ${status}`, req.ip);
    res.json({ message: `Quadra marcada como ${status}` });
  } catch (error) {
    if (error.code === 'PLAN_LIMIT_REACHED') return responderLimiteDeQuadras(res, error);
    logger.error('Erro ao alterar status:', error);
    res.status(500).json({ error: 'Erro interno ao alterar status.' });
  }
};

// Both URLs use the same tenant, reservation-conflict and date checks.
const { criarBloqueio } = require('./reservasController');

// Excluir Quadra (Soft Delete Híbrido)
const deletarQuadra = async (req, res) => {
  try {
    const tenant_id = req.user.tenant_id;
    const quadraId = req.params.id;

    const quadra = await db.getAsync('SELECT id, nome FROM Quadras WHERE id = ? AND tenant_id = ?', [quadraId, tenant_id]);
    if (!quadra) {
      return res.status(404).json({ error: 'Quadra não encontrada.' });
    }

    // Verifica se há histórico de reservas vinculadas
    const reservas = await db.getAsync('SELECT COUNT(*) as count FROM Reservas WHERE quadra_id = ?', [quadraId]);
    if (reservas && reservas.count > 0) {
      // Soft Delete: Marca como 'Excluida' para manter a integridade dos relatórios passados
      await db.runAsync("UPDATE Quadras SET status = 'Excluida' WHERE id = ?", [quadraId]);
      logAuditEvent(req.user.id, 'Exclusão de Quadra', `Arquivou a quadra "${quadra.nome}" (ID ${quadraId}) preservando ${reservas.count} reservas`, req.ip);
      return res.json({ 
        message: `Quadra "${quadra.nome}" arquivada com sucesso! O histórico de ${reservas.count} reservas foi preservado nos relatórios.`,
        action: 'soft_deleted',
        reservas_preservadas: reservas.count
      });
    }

    // Sem histórico: Exclusão física definitiva
    await db.runAsync('DELETE FROM Quadras WHERE id = ?', [quadraId]);
    logAuditEvent(req.user.id, 'Exclusão de Quadra', `Excluiu definitivamente a quadra "${quadra.nome}" (ID ${quadraId})`, req.ip);
    res.json({ 
      message: `Quadra "${quadra.nome}" excluída definitivamente.`,
      action: 'hard_deleted'
    });
  } catch (error) {
    logger.error('Erro ao excluir quadra:', error);
    res.status(500).json({ error: 'Erro interno ao excluir quadra.' });
  }
};

module.exports = { listarQuadras, criarQuadra, atualizarQuadra, alterarStatusQuadra, criarBloqueio, deletarQuadra };
