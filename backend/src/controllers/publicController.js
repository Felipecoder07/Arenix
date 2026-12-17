const logger = require('../utils/safeLogger').forModule('publicController');
const {fetch}=require('../utils/providerHttp');
const { modalities, getReservationPrice, timeMinutes } = require('../utils/bookingPrice');
const db = require('../config/database');
const logAuditEvent = require('../utils/auditLogger');
const { criarCobrancaPix, criarCobrancaCartao, resolverContextoWebhookMercadoPago, liquidarWebhookMercadoPago } = require('../services/gatewayService');
const { getTodayString, getLocalTimeString } = require('../utils/dateUtils');
const { gerarPixEMV, lerValorPixEMVCentavos } = require('../utils/pixPayload');
const { pixBalanceCents, scopeReservations } = require('../services/paymentLedgerService');
const { consultPix, getPixIntent, validatedPixResponse } = require('../services/paymentIntentService');

/**
 * Controller Público — Vitrine do Tenant (Sem Necessidade de Autenticação JWT)
 */

// Helper para normalizar slug
function slugify(text) {
  return (text || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Helper para cancelar automaticamente reservas pendentes vencidas (mais de 15 min ou data no passado)
const expirarReservasAntigas = tenantId => require('../services/bookingCancellationService').expireUnpaid(tenantId);

// 1. Resolver Dados da Arena pelo Slug
const getTenantBySlug = async (req, res) => {
  const { slug } = req.params;

  try {
    const arena = await db.getAsync(
      `SELECT id, nome, endereco, telefone, email, fuso_horario, horario_abertura, horario_fechamento, status, slug, foto_capa, criado_em,
              CASE WHEN gateway_access_token IS NOT NULL AND TRIM(gateway_access_token)!='' THEN gateway_public_key ELSE NULL END AS gateway_public_key
       FROM Arenas 
       WHERE slug = ? AND status != -1`,
      [slug]
    );

    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada. Verifique o link e tente novamente.' });
    }

    if (arena.status === 0) {
      return res.status(403).json({
        blocked: true,
        error: 'Esta arena está com os agendamentos temporariamente suspensos. Entre em contato com o local.'
      });
    }

    // Calcula o horário consolidado de funcionamento da arena com base no menor horário de abertura e maior de fechamento das quadras ativas
    const quadrasHours = await db.getAsync(
      `SELECT MIN(hora_abertura) as min_abertura, MAX(hora_fechamento) as max_fechamento 
       FROM Quadras 
       WHERE tenant_id = ? AND status = 'Ativa'`,
      [arena.id]
    );

    const horaAberturaFinal = (quadrasHours && quadrasHours.min_abertura)
      ? quadrasHours.min_abertura
      : (arena.horario_abertura || '06:00');

    const horaFechamentoFinal = (quadrasHours && quadrasHours.max_fechamento)
      ? quadrasHours.max_fechamento
      : (arena.horario_fechamento || '23:00');

    res.json({
      arena: {
        ...arena,
        horario_abertura: horaAberturaFinal,
        horario_fechamento: horaFechamentoFinal
      }
    });
  } catch (err) {
    logger.error('[Public Controller Error] getTenantBySlug:', err);
    res.status(err.status || 500).json({ error: 'Erro ao carregar dados da arena.' });
  }
};

// 2. Buscar Quadras Ativas pelo Slug da Arena
const getQuadrasBySlug = async (req, res) => {
  const { slug } = req.params;

  try {
    const arena = await db.getAsync('SELECT id FROM Arenas WHERE slug = ? AND status = 1', [slug]);
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    const quadras = await db.allAsync(
      `SELECT id, nome, tipo, modalidades, preco_base, hora_abertura, hora_fechamento, status
       FROM Quadras 
       WHERE tenant_id = ? AND status = 'Ativa'`,
      [arena.id]
    );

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

      const normalized = (Array.isArray(modalidades) ? modalidades : []).map(m => {
        if (typeof m === 'string') return { nome: m, preco: (q.preco_base != null ? q.preco_base : 8000) / 100 };
        return { nome: m.nome, preco: Number(m.preco != null ? m.preco : q.preco_base || 8000) / 100 };
      });

      return { ...q, preco_base: (q.preco_base != null ? q.preco_base : 8000) / 100, modalidades: normalized };
    });

    res.json({ quadras: formatted });
  } catch (err) {
    logger.error('[Public Controller Error] getQuadrasBySlug:', err);
    res.status(500).json({ error: 'Erro ao buscar quadras.' });
  }
};

// 3. Matriz de Disponibilidade de Horários (100% Privado sem expor nomes de terceiros - RN-02)
const getDisponibilidadeBySlug = async (req, res) => {
  const { slug } = req.params;
  const quadraIdFiltro = req.query.quadra_id ? Number.parseInt(req.query.quadra_id, 10) : null;
  const esporteFiltro = req.query.esporte || null;

  try {
    const arena = await db.getAsync('SELECT id, horario_abertura, horario_fechamento, fuso_horario FROM Arenas WHERE slug = ? AND status = 1', [slug]);
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    const zone = arena.fuso_horario || 'America/Sao_Paulo';
    const dataFiltro = req.query.data || getTodayString(zone);

    // Busca quadras ativas da arena
    let queryQuadras = 'SELECT id, nome, tipo, modalidades, preco_base, hora_abertura, hora_fechamento FROM Quadras WHERE tenant_id = ? AND status = \'Ativa\'';
    const paramsQuadras = [arena.id];
    if (quadraIdFiltro) {
      queryQuadras += ' AND id = ?';
      paramsQuadras.push(quadraIdFiltro);
    }
    const quadras = await db.allAsync(queryQuadras, paramsQuadras);

    // 1. Cancela automaticamente reservas pendentes com mais de 15 minutos sem pagamento ou no passado
    await expirarReservasAntigas(arena.id);

    // Busca reservas ocupadas no dia (NUNCA expõe cliente_id ou nome do atleta - RN-02)
    // Apenas reservas efetivamente CONFIRMADAS/PAGAS ocupam a grade pública
    const reservasOcupadas = await db.allAsync(
      `SELECT quadra_id, hora_inicio, hora_fim
       FROM Reservas
       WHERE tenant_id = ? AND data_reserva = ? AND status != 'Cancelada'`,
      [arena.id, dataFiltro]
    );

    // Busca bloqueios de quadra no dia
    const bloqueios = await db.allAsync(
      `SELECT quadra_id, hora_inicio, hora_fim, motivo
       FROM Bloqueios
       WHERE quadra_id IN (SELECT id FROM Quadras WHERE tenant_id = ?) AND data_bloqueio = ?`,
      [arena.id, dataFiltro]
    );

    const todayStr = getTodayString(zone);
    const currentTimeStr = getLocalTimeString(zone);
    const isHoje = dataFiltro === todayStr;

    const resultadoPorQuadra = quadras.map(q => {
      const normalizedModalidades=modalities(q);
      const requested=esporteFiltro && esporteFiltro!=='Todos' ? esporteFiltro : undefined;
      if(requested && !normalizedModalidades.some(m=>m.nome===requested)) return null;
      const precoSlot=getReservationPrice(q,requested);
      // Define os horários reais da quadra/arena (Ex: das 06:00 às 23:00)
      const hAbertura = q.hora_abertura || arena.horario_abertura || '06:00';
      const hFechamento = q.hora_fechamento || arena.horario_fechamento || '23:00';

      const slotsHorarios=[];
      for(let minute=timeMinutes(hAbertura);minute+60<=timeMinutes(hFechamento);minute+=60) {
        slotsHorarios.push(String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0'));
      }

      const slots = slotsHorarios.map(hInicio => {
        const [h, m] = hInicio.split(':').map(Number);
        const hFim = `${String(h + 1).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

        // Checa se o horário no dia de hoje já passou
        const jaPassou = isHoje && hInicio <= currentTimeStr;

        // Checa se coincide com reserva existente
        const temReserva = reservasOcupadas.some(r => String(r.quadra_id) === String(q.id) && (
          r.hora_inicio < hFim && r.hora_fim > hInicio
        ));

        // Checa se coincide com bloqueio
        const temBloqueio = bloqueios.some(b => String(b.quadra_id) === String(q.id) && (
          b.hora_inicio < hFim && b.hora_fim > hInicio
        ));

        let statusSlot = 'disponivel';
        if (jaPassou) {
          statusSlot = 'passado';
        } else if (temReserva || temBloqueio) {
          statusSlot = 'ocupado';
        }

        return {
          hora_inicio: hInicio,
          hora_fim: hFim,
          status: statusSlot,
          preco: precoSlot / 100
        };
      });

      return {
        quadra_id: q.id,
        quadra_nome: q.nome,
        tipo: q.tipo || 'Areia',
        modalidades: normalizedModalidades,
        preco_base: precoSlot / 100,
        hora_abertura: hAbertura,
        hora_fechamento: hFechamento,
        slots
      };
    });

    res.json({
      arena_id: arena.id,
      data: dataFiltro,
      quadras: resultadoPorQuadra.filter(Boolean)
    });
  } catch (err) {
    logger.error('[Public Controller Error] getDisponibilidadeBySlug:', err);
    res.status(500).json({ error: 'Erro ao verificar disponibilidade.' });
  }
};

function resolverModoPixArena(arena) {
  if (['chave_pix', 'mercado_pago'].includes(arena.pix_checkout_mode)) return arena.pix_checkout_mode;
  return arena.gateway_access_token?.trim() ? 'mercado_pago' : 'chave_pix';
}

// 4. Checkout Rápido sem Senha — Agendamento (Único ou Múltiplos Horários) + Gerar Pix
const agendarReservaPublica = async (req, res) => {
  const { slug } = req.params;
  const { nome, telefone, cpf, email, quadra_id, data_reserva, hora_inicio, hora_fim, itens, esporte } = req.body;
  const paymentMethod = req.body.payment_method === 'card' ? 'card' : 'pix';

  if (paymentMethod === 'card' && process.env.ENABLE_PUBLIC_BOOKING_CARD !== 'true') {
    return res.status(403).json({ error: 'Pagamento com cartão indisponível para reservas. Escolha Pix.' });
  }

  const listaItens = getBookingItems({ itens, quadra_id, data_reserva, hora_inicio, hora_fim, esporte });
  if (!listaItens) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios e selecione ao menos um horário.' });
  }

  if (!nome || !telefone) {
    return res.status(400).json({ error: 'Nome e WhatsApp são obrigatórios.' });
  }

  let reservasCriadasIds = [];
  try {
    const arena = await db.getAsync(
      'SELECT id, nome, email, telefone, chave_pix, titular_pix, cidade_pix, pix_checkout_mode, gateway_access_token, gateway_public_key FROM Arenas WHERE slug = ? AND status = 1',
      [slug]
    );
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada ou indisponível.' });
    }

    const hasGateway = !!(arena.gateway_access_token?.trim());
    const hasChavePix = !!(arena.chave_pix?.trim());
    const pixMode = resolverModoPixArena(arena);

    if (paymentMethod === 'card' && (!hasGateway || !arena.gateway_public_key?.trim())) {
      return res.status(400).json({ error: 'Pagamento com cartão não está configurado para esta arena.' });
    }

    if (paymentMethod === 'pix' && ((pixMode === 'mercado_pago' && !hasGateway) || (pixMode === 'chave_pix' && !hasChavePix))) {
      return res.status(400).json({
        payment_not_configured: true,
        telefone_arena: arena.telefone || null,
        error: pixMode === 'chave_pix'
          ? 'Esta arena ainda não cadastrou uma chave Pix para reservas online. Entre em contato com a recepção.'
          : 'Esta arena ainda não conectou o Mercado Pago para reservas online. Entre em contato com a recepção.'
      });
    }

    const clientCookies=require('../services/sessionService').cookies(req);
    if(clientCookies.cm_session) req.user=await require('../services/sessionService').authenticate(req);
    const clientAccess=require('../services/clientAccessService');
    const created = await db.transaction(async()=>{
      const inserted=await require('../services/bookingService').createBookings({tenantId:arena.id,items:listaItens,actor:req.user,contact:{nome,email,telefone,cpf}});
      const guestAccess=await clientAccess.createGuestAccess(arena.id,inserted.grupoId);
      const placeholders=inserted.reservasCriadasIds.map(() => '?').join(',');
      const staticCopiaCola = paymentMethod === 'pix' && pixMode === 'chave_pix'
        ? gerarPixEMV({ chave: arena.chave_pix.trim(), nome: arena.titular_pix || arena.nome || 'Arena',
          cidade: arena.cidade_pix || 'SAO PAULO', valor: inserted.valorTotalGeral / 100,
          txid: `RES${inserted.reservasCriadasIds[0]}` }) : null;
      await db.runAsync(`UPDATE Reservas SET pix_checkout_mode=?, pix_copia_cola=? WHERE id IN (${placeholders})`,
        [paymentMethod === 'pix' ? pixMode : null, staticCopiaCola, ...inserted.reservasCriadasIds]);
      return {inserted,guestAccess,staticCopiaCola};
    });
    const {inserted,guestAccess,staticCopiaCola}=created;
    const valorTotalGeral = inserted.valorTotalGeral / 100;
    reservasCriadasIds = inserted.reservasCriadasIds;
    const primeiraReservaId = reservasCriadasIds[0];
    clientAccess.setGuestCookies(res,guestAccess);

    let pixData = null;
    let pixFailure = null;
    if (paymentMethod === 'pix') {
      try {
        if (pixMode === 'chave_pix') {
          const amount = lerValorPixEMVCentavos(staticCopiaCola);
          if (amount === inserted.valorTotalGeral) {
            pixData = { gateway_ref: `PIX_ESTATICO_${primeiraReservaId}`, copia_cola: staticCopiaCola,
              manual_confirmation: true, valor_total: amount / 100 };
          }
        } else {
          pixData = await criarCobrancaPix(primeiraReservaId, inserted.valorTotalGeral, arena.id, { requireProvider: true });
        }
        if (pixData) {
          pixData = await validarPixInicial(pixData, arena.id, primeiraReservaId, inserted.valorTotalGeral, pixMode);
        }
      } catch (eGateway) {
        pixData = null;
        pixFailure = require('../utils/paymentProviderError').paymentErrorBody(eGateway);
        const safeMsg = String(eGateway?.message || '').replace(/[\r\n]/g, '');
        logger.warn('[Public Checkout Warning] Falha ao gerar Pix no gateway:', safeMsg);
      }
    }

    if (paymentMethod === 'card') {
      logAuditEvent(0, 'Reserva Publica Multi-Slot', `Atleta agendou ${reservasCriadasIds.length} reserva(s) para pagamento com cartão.`, req.ip);
      return res.status(201).json({
        message: 'Reserva criada. Conclua o pagamento com cartão.',
        reserva_id: primeiraReservaId,
        reservas_ids: reservasCriadasIds,
        valor_total: valorTotalGeral,
        payment_method: 'card'
      });
    }

    if (paymentMethod === 'pix' && !pixData) {
      const placeholders = reservasCriadasIds.map(() => '?').join(',');
      await db.runAsync(`UPDATE Reservas SET observacoes_cancelamento='Cobranca pendente de conciliacao' WHERE id IN (${placeholders})`, reservasCriadasIds);
      return res.status(202).json({
        payment_pending_review: true,
        payment_state: pixFailure?.next_action === 'correct_configuration' ? 'failed' : 'unknown',
        payment_error: pixFailure,
        reserva_id: primeiraReservaId,
        reservas_ids: reservasCriadasIds,
        message: 'Reserva registrada, mas não foi possível confirmar a cobrança Pix. Consulte o status antes de tentar novamente.'
      });
    }

    logAuditEvent(
      0,
      'Reserva Publica Multi-Slot',
      `Atleta '${nome}' agendou ${reservasCriadasIds.length} reserva(s) [IDs: ${reservasCriadasIds.join(', ')}] totalizando R$ ${valorTotalGeral.toFixed(2)}.`,
      req.ip
    );

    res.status(201).json({
      message: 'Reserva(s) realizada(s) com sucesso! Realize o pagamento via Pix para garantir a vaga.',
      reserva_id: primeiraReservaId,
      reservas_ids: reservasCriadasIds,
      gateway_ref: pixData.gateway_ref,
      copia_cola: pixData.copia_cola,
      qr_code: pixData.qr_code,
      manual_confirmation: pixData.manual_confirmation,
      valor_total: pixData.valor_total,
      expira_em: pixData.expira_em,
      expira_em_minutos: pixData.expira_em_segundos === null ? null : Math.ceil(pixData.expira_em_segundos / 60),
      expira_em_segundos: pixData.expira_em_segundos
    });
  } catch (err) {
    if (reservasCriadasIds.length > 0) {
      try {
        const placeholders = reservasCriadasIds.map(() => '?').join(',');
        await db.runAsync(`UPDATE Reservas SET observacoes_cancelamento='Cobranca pendente de conciliacao' WHERE id IN (${placeholders})`, reservasCriadasIds);
      } catch (rollbackErr) {
        logger.warn('[Public Checkout Catch Rollback Error]:', rollbackErr.message);
      }
    }
    logger.error('[Public Controller Error] agendarReservaPublica:', err);
    res.status(err.status||500).json({ error: require('../utils/security').publicError(err,'Erro ao concluir o agendamento.') });
  }
};

const pagarReservaCartaoPublica = async (req, res) => {
  const { slug } = req.params;
  const ids = req.body.reservas_ids;
  const card = req.body.card_data;
  try {
    if (!Array.isArray(ids) || !ids.length || ids.length > 24 || !card ||
        typeof card.token !== 'string' || card.token.length > 8192 ||
        typeof card.payment_method_id !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(card.payment_method_id) ||
        typeof card.cardholderEmail !== 'string' || card.cardholderEmail.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(card.cardholderEmail) ||
        typeof card.identificationNumber !== 'string' || !/^\d{5,20}$/.test(card.identificationNumber) ||
        typeof card.identificationType !== 'string' || !/^[A-Z]{2,8}$/i.test(card.identificationType) ||
        !Number.isInteger(Number(card.installments)) || Number(card.installments) < 1 || Number(card.installments) > 24) {
      return res.status(400).json({ error: 'Dados de pagamento inválidos.' });
    }
    const arena = await db.getAsync('SELECT id,gateway_access_token,gateway_public_key FROM Arenas WHERE slug=? AND status=1',[slug]);
    if (!arena?.gateway_access_token || !arena.gateway_public_key) return res.status(400).json({ error: 'Pagamento com cartão não está configurado para esta arena.' });
    const reservations = await db.allAsync(`SELECT id,tenant_id,grupo_id,valor_total FROM Reservas WHERE tenant_id=? AND id IN (${ids.map(()=>'?').join(',')})`,[arena.id,...ids]);
    if (reservations.length !== ids.length || new Set(reservations.map(row=>row.grupo_id)).size !== 1) return res.status(404).json({ error: 'Reservas não encontradas.' });
    const first = reservations[0];
    if (!first.grupo_id || reservations.some(row=>row.grupo_id!==first.grupo_id)) return res.status(409).json({ error: 'Grupo de reservas inválido.' });
    const group = await db.getAsync('SELECT COUNT(*) AS total FROM Reservas WHERE tenant_id=? AND grupo_id=?', [arena.id, first.grupo_id]);
    if (group.total !== reservations.length) return res.status(409).json({ error: 'Inclua todos os horários da reserva no pagamento.' });
    const total = reservations.reduce((sum,row)=>sum+Number(row.valor_total),0);
    if (!Number.isSafeInteger(total) || total <= 0) return res.status(400).json({ error: 'Valor de pagamento inválido.' });
    const payment = await criarCobrancaCartao(first.id,total,{
      token: card.token,
      payment_method_id: card.payment_method_id,
      issuer_id: card.issuerId,
      installments: Number(card.installments),
      email: card.cardholderEmail.trim().toLowerCase(),
      identification: { type: card.identificationType, number: card.identificationNumber }
    },arena.id,{ publicCheckout: true });
    return res.json({ payment_status: payment.status, gateway_ref: payment.gateway_ref });
  } catch (err) {
    logger.error('[Public Controller Error] pagarReservaCartaoPublica:', err);
    return res.status(err.status || 502).json({ error: require('../utils/security').publicError(err,'Não foi possível confirmar o pagamento. A reserva ficará pendente para verificação.') });
  }
};

const { cadastrarAtletaPublico,loginAtletaPublico,googleAuthAtletaPublico,getPerfilAtleta,atualizarPerfilAtleta,solicitarRecuperacaoSenhaAtleta,redefinirSenhaAtleta } = require('./athleteAuthController');

async function consultarELiquidarMercadoPago(reservaId, arenaId, gatewayAccessToken) {
  const transacao = await db.getAsync('SELECT gateway_ref FROM TransacoesGateway WHERE reserva_id = ? AND status = "Pendente"', [reservaId]);
  if (!transacao?.gateway_ref || transacao.gateway_ref.startsWith('sim_') || transacao.gateway_ref.startsWith('PIX_')) {
    return null;
  }

  try {
    const context = await resolverContextoWebhookMercadoPago(transacao.gateway_ref);
    if (context) {
      await liquidarWebhookMercadoPago(transacao.gateway_ref, context);
      return await db.getAsync('SELECT id, tenant_id, grupo_id, cliente_id, status, status_pagamento FROM Reservas WHERE id = ? AND tenant_id = ?', [reservaId, arenaId]);
    }
  } catch (eMp) {
    logger.warn('[Public Polling Warning] Erro ao consultar API do Mercado Pago:', eMp.message);
  }
  return null;
}

// 11. Consultar Status do Pagamento da Reserva para Polling do Pix
const getStatusReservaPublica = async (req, res) => {
  const { slug, reserva_id } = req.params;

  try {
    let reserva = await db.getAsync('SELECT id, tenant_id, grupo_id, cliente_id, status, status_pagamento FROM Reservas WHERE id = ?', [reserva_id]);
    if (!reserva) {
      return res.status(404).json({ error: 'Reserva não encontrada.' });
    }

    if (slug) {
      const arenaBySlug = await db.getAsync('SELECT id FROM Arenas WHERE slug = ? AND status = 1', [slug]);
      if (!arenaBySlug || Number(arenaBySlug.id) !== Number(reserva.tenant_id)) {
        return res.status(404).json({ error: 'Reserva não encontrada.' });
      }
    }

    const arena = await db.getAsync('SELECT id, gateway_access_token FROM Arenas WHERE id = ? AND status = 1', [reserva.tenant_id]);
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    if (reserva.status_pagamento === 'Pendente') {
      const atualizada = await consultarELiquidarMercadoPago(reserva_id, arena.id, arena.gateway_access_token);
      if (atualizada) {
        reserva = atualizada;
      }
    }

    const grupoParcial = reserva.status_pagamento === 'Pago' && reserva.grupo_id &&
      (await pixBalanceCents(reserva)) !== 0;
    const card = await db.getAsync(`SELECT state FROM PaymentIntents WHERE tenant_id=? AND scope=? AND method='Cartao'
      ORDER BY created DESC, rowid DESC LIMIT 1`, [reserva.tenant_id, reserva.grupo_id || 'reservation:' + reserva.id]);
    res.json({
      reserva_id: reserva.id,
      status: reserva.status,
      status_pagamento: grupoParcial ? 'Parcial' : reserva.status_pagamento,
      card_payment_state: card?.state || null,
    });
  } catch (err) {
    logger.error('[Public Controller Error] getStatusReservaPublica:', err);
    res.status(500).json({ error: 'Erro ao consultar status da reserva.' });
  }
};

// 12. Cancelar Reserva Pendente por Desistência Rápida (Ao Fechar Modal sem Pagar)
const cancelarPendentePublico = async (req,res) => {
  try {
    const arena=await db.getAsync('SELECT id FROM Arenas WHERE slug=? AND status=1',[req.params.slug]);
    if(!arena) return res.status(404).json({error:'Arena não encontrada.'});
    const result=await require('../services/bookingCancellationService').requestCancellation(req.body.reservas_ids || [req.body.reserva_id],{tenantId:arena.id,onlyUnpaid:true,authorize:row=>require('../services/clientAccessService').canAccessReservation(req,row),reason:'Desistência do Cliente',reasonId:-1});
    res.status(result.pending?202:200).json({...result,message:result.pending?'Cancelamento solicitado. O horário permanece reservado até confirmar o pagamento.':'Reserva cancelada. Vaga liberada.'});
  } catch(error) {res.status(error.status||500).json({error:require('../utils/security').publicError(error)});}
};

// 13. Buscar Reservas do Atleta (por Token JWT e vínculo verificado)
const getMinhasReservasAtleta = async (req, res) => {
  const { slug } = req.params;
  const decoded=req.user;

  try {
    const arena = await db.getAsync('SELECT id FROM Arenas WHERE slug = ? AND status = 1', [slug]);
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    await expirarReservasAntigas(arena.id);

    const member = await require('../services/clientAccessService').membership(req.user,arena.id,false);
    if(!member) return res.json([]);
    const clientIds=[member.id];


    const arenaInfo = await db.getAsync('SELECT id, nome, endereco, telefone, email, chave_pix, titular_pix FROM Arenas WHERE id = ?', [arena.id]);

    const reservas = await db.allAsync(
      `SELECT MIN(r.id) as id, r.quadra_id, q.nome as quadra_nome, r.data_reserva, 
              MIN(r.hora_inicio) as hora_inicio, MAX(r.hora_fim) as hora_fim, 
              SUM(r.valor_total)/100.0 as valor_total, COUNT(r.id) as total_horarios,
              c.cpf as cliente_cpf,
              (SELECT i.state FROM PaymentIntents i WHERE i.tenant_id=r.tenant_id
                AND i.scope=COALESCE(NULLIF(r.grupo_id,''),'reservation:' || r.id) AND i.method='Cartao'
                ORDER BY i.created DESC,i.rowid DESC LIMIT 1) AS card_payment_state,
              CASE 
                WHEN MAX(CASE WHEN r.status != 'Cancelada' THEN 1 ELSE 0 END) = 0 THEN 'Cancelada'
                WHEN MAX(CASE WHEN r.status = 'Cancelamento pendente' THEN 1 ELSE 0 END) = 1 THEN 'Cancelamento pendente'
                WHEN MAX(CASE WHEN r.status = 'Confirmada' THEN 1 ELSE 0 END) = 1 THEN 'Confirmada'
                ELSE 'Pendente'
              END as status,
              CASE 
                WHEN MIN(CASE WHEN r.status_pagamento = 'Pago' THEN 1 ELSE 0 END) = 1 THEN 'Pago'
                WHEN MAX(CASE WHEN r.status = 'Cancelada' OR r.status_pagamento IN ('Estornado', 'Expirado', 'Cancelado (Pendente Estorno)', 'Desistência', 'Cancelado') THEN 1 ELSE 0 END) = 1 THEN MAX(r.status_pagamento)
                ELSE 'Pendente'
              END as status_pagamento,
              CASE
                WHEN MIN(CASE WHEN r.status_pagamento = 'Estornado' THEN 1 ELSE 0 END) = 1 THEN 1
                WHEN MIN(CASE
                  WHEN r.status = 'Cancelada'
                    AND r.status_pagamento NOT IN ('Cancelado (Pendente Estorno)', 'Conciliação pendente')
                    AND COALESCE((SELECT SUM(pg.valor) FROM Pagamentos pg WHERE pg.reserva_id = r.id), 0) = 0
                  THEN 1 ELSE 0 END) = 1
                  AND MAX(CASE
                    WHEN r.status_pagamento = 'Estornado' OR EXISTS (
                      SELECT 1 FROM TransacoesGateway tx
                      WHERE tx.reserva_id = r.id AND tx.status = 'Estornado'
                    )
                    THEN 1 ELSE 0 END) = 1
                THEN 1 ELSE 0
              END AS estorno_integral_confirmado,
              MAX(r.criado_em) as criado_em, r.codigo_validacao_cancelamento,
              tg.metodo as metodo_gateway, tg.status as status_gateway, tg.atualizado_em as data_gateway,
              p.metodo as metodo_pagamento, p.registrado_em as data_pagamento
       FROM Reservas r
       JOIN Quadras q ON r.quadra_id = q.id
       JOIN Clientes c ON r.cliente_id = c.id
       LEFT JOIN (
         SELECT tg1.reserva_id, tg1.gateway_ref, tg1.metodo, tg1.status, tg1.atualizado_em
         FROM TransacoesGateway tg1
         INNER JOIN (
           SELECT reserva_id, MAX(id) as max_id FROM TransacoesGateway GROUP BY reserva_id
         ) tg2 ON tg1.id = tg2.max_id
       ) tg ON r.id = tg.reserva_id
       LEFT JOIN (
         SELECT p1.reserva_id, p1.metodo, p1.registrado_em
         FROM Pagamentos p1
         INNER JOIN (
           SELECT reserva_id, MAX(id) as max_id FROM Pagamentos GROUP BY reserva_id
         ) p2 ON p1.id = p2.max_id
       ) p ON r.id = p.reserva_id
       WHERE r.tenant_id = ? AND r.cliente_id IN (${clientIds.map(() => '?').join(',')})
       GROUP BY COALESCE(NULLIF(r.grupo_id, ''), CAST(r.id AS TEXT))
       ORDER BY CASE 
                  WHEN MAX(CASE WHEN r.status = 'Cancelada' OR r.status_pagamento IN ('Estornado', 'Expirado', 'Cancelado (Pendente Estorno)', 'Desistência') THEN 1 ELSE 0 END) = 1 AND MAX(CASE WHEN r.status = 'Confirmada' OR r.status_pagamento = 'Pago' THEN 1 ELSE 0 END) = 0 THEN 3
                  WHEN (MIN(r.status) = 'Pendente' OR MIN(r.status_pagamento) = 'Pendente') AND r.data_reserva >= date('now', 'localtime') THEN 0
                  WHEN r.data_reserva >= date('now', 'localtime') THEN 1
                  ELSE 2 
                END, 
                CASE WHEN r.data_reserva >= date('now', 'localtime') THEN r.data_reserva END ASC,
                CASE WHEN r.data_reserva >= date('now', 'localtime') THEN MIN(r.hora_inicio) END ASC,
                r.data_reserva DESC, 
                MIN(r.hora_inicio) DESC`,
      [arena.id, ...clientIds]
    );

    const result = reservas.map(r => ({
      ...r,
      estorno_integral_confirmado: Boolean(r.estorno_integral_confirmado),
      arena: {
        nome: arenaInfo?.nome || 'Arena',
        endereco: arenaInfo?.endereco || '',
        telefone: arenaInfo?.telefone || '',
        email: arenaInfo?.email || '',
        titular_pix: arenaInfo?.titular_pix || arenaInfo?.nome || ''
      }
    }));

    res.json(result);
  } catch (err) {
    logger.error('[Public Controller Error] getMinhasReservasAtleta:', err);
    res.status(500).json({ error: 'Erro ao buscar reservas do atleta.' });
  }
};

// 14. Solicitar Recuperação de Senha do Atleta


const PIX_REVIEW = { paymentPendingReview: true };

async function resolverPixDados(reserva, arena, balance) {
  if (!balance) return PIX_REVIEW;
  const members = await scopeReservations(reserva);
  const savedCodes = new Set(members.map(row => row.pix_copia_cola).filter(code => code != null));
  if (savedCodes.size > 1 || (savedCodes.size && members.some(row => row.pix_checkout_mode === 'mercado_pago'))) return PIX_REVIEW;
  let [copiaCola] = savedCodes;
  if (!savedCodes.size) {
    const intent = await getPixIntent(reserva.id, arena.id);
    if (intent) {
      if (!members.some(row => row.id === intent.reserva_id)) return PIX_REVIEW;
      if (intent.state === 'failed') {
        const { paymentError, normalizePaymentError, paymentErrorBody } = require('../utils/paymentProviderError');
        return { ...PIX_REVIEW, payment_state: 'failed', payment_error: paymentErrorBody(
          normalizePaymentError(paymentError('PIX_PROVIDER_REJECTED'), intent.id)) };
      }
      const pix = validatedPixResponse(intent, balance);
      if (reserva.pix_checkout_mode === 'mercado_pago' && pix?.manual_confirmation) return PIX_REVIEW;
      return pix || PIX_REVIEW;
    }

    const placeholders = members.map(() => '?').join(',');
    const legacyTransaction = await db.getAsync(`SELECT 1 FROM TransacoesGateway
      WHERE metodo='Pix' AND reserva_id IN (${placeholders}) LIMIT 1`, members.map(row => row.id));
    if (legacyTransaction) return PIX_REVIEW;
    const mode = reserva.pix_checkout_mode || resolverModoPixArena(arena);
    if (mode === 'mercado_pago') return arena.gateway_access_token?.trim() ? PIX_REVIEW : { errorConfig: true };
    if (!arena.chave_pix?.trim()) return { errorConfig: true };
    copiaCola = gerarPixEMV({ chave: arena.chave_pix.trim(), nome: arena.titular_pix || arena.nome || 'Arena',
      cidade: arena.cidade_pix || 'SAO PAULO', valor: balance / 100, txid: `RES${members[0].id}` });
    await db.runAsync(`UPDATE Reservas SET pix_checkout_mode='chave_pix',pix_copia_cola=? WHERE id IN (${placeholders})`,
      [copiaCola, ...members.map(row => row.id)]);
  }
  const amount = lerValorPixEMVCentavos(copiaCola);
  if (amount === null || amount > balance || (!savedCodes.size && amount !== balance)) return PIX_REVIEW;
  return { gateway_ref: `PIX_ESTATICO_${members[0].id}`, copia_cola: copiaCola,
    valor_total: amount / 100, manual_confirmation: true };
}

function loadPixReservation(id, tenant) {
  return db.getAsync(`SELECT r.*, q.nome AS quadra_nome, b.reason AS cancellation_reason
    FROM Reservas r
    JOIN Quadras q ON q.id=r.quadra_id AND q.tenant_id=r.tenant_id
    LEFT JOIN BookingCancellations b ON b.reserva_id=r.id
    WHERE r.id=? AND r.tenant_id=?`, [id, tenant]);
}

function pixReviewResponse(reserva, pix) {
  return { status: 202, body: {
    payment_pending_review: true,
    payment_state: pix?.payment_state || 'unknown',
    payment_error: pix?.payment_error,
    reserva_id: reserva.id,
    message: 'Não foi possível confirmar a cobrança Pix. Consulte o status antes de tentar novamente.'
  } };
}

function pixCancellationResponse(reserva) {
  if (reserva.cancellation_reason === 'Expiração do checkout' || reserva.status_pagamento === 'Expirado') {
    return pixReviewResponse(reserva);
  }
  if (['Cancelada', 'Cancelamento pendente'].includes(reserva.status)) {
    return { status: 400, body: { error: 'Esta reserva foi cancelada ou expirou por falta de pagamento.' } };
  }
  return null;
}

function prazoPix(created, expiresAt) {
  const timestamp = String(created).replace(' ', 'T');
  const utc = /(?:Z|[+-]\d\d:?\d\d)$/i.test(timestamp) ? timestamp : timestamp + 'Z';
  const orderExpiry = Date.parse(utc) + 15 * 60 * 1000;
  return Math.min(orderExpiry, Date.parse(expiresAt));
}

async function validarPixInicial(pix, tenantId, reservaId, amount, mode) {
  const manual = mode === 'chave_pix';
  if (pix.valor_total !== amount / 100 || Boolean(pix.manual_confirmation) !== manual) return null;
  const qrCode = pix.qr_code || await require('qrcode').toDataURL(pix.copia_cola);
  const reserva = await loadPixReservation(reservaId, tenantId);
  if (!reserva || pixCancellationResponse(reserva) || !(amount <= await pixBalanceCents(reserva))) return null;

  const expires = manual ? null : prazoPix(reserva.criado_em, pix.expira_em);
  const seconds = manual ? null : Math.ceil((expires - Date.now()) / 1000);
  if (!manual && !(seconds > 0)) return null;
  return { ...pix, qr_code: qrCode,
    expira_em: manual ? null : new Date(expires).toISOString(), expira_em_segundos: seconds };
}

async function respostaPixAtual(reserva, arena, balance) {
  if (await db.getAsync(`SELECT 1 FROM PaymentIntents WHERE tenant_id=? AND scope=? AND method='Cartao'
    AND state IN ('creating','pending','unknown')`, [reserva.tenant_id, reserva.grupo_id || 'reservation:' + reserva.id])) {
    return { status: 409, body: { error: 'Pagamento no cartão em processamento. Aguarde a confirmação antes de pagar novamente.' } };
  }
  const cancelled = pixCancellationResponse(reserva);
  if (cancelled) return cancelled;
  if (reserva.status_pagamento === 'Pago' && (!reserva.grupo_id || balance === 0)) {
    return { status: 200, body: { reserva_id: reserva.id, status: reserva.status, status_pagamento: 'Pago',
      message: 'Esta reserva já foi paga com sucesso!' } };
  }
  const pix = await resolverPixDados(reserva, arena, balance);
  if (pix.paymentPendingReview) return pixReviewResponse(reserva, pix);
  if (pix.errorConfig) {
    return { status: 400, body: {
      payment_not_configured: true,
      telefone_arena: arena.telefone || null,
      error: 'Esta arena não tem a forma de Pix da reserva configurada. Entre em contato com a recepção.'
    } };
  }
  let qrCode;
  try {
    qrCode = pix.qr_code || await require('qrcode').toDataURL(pix.copia_cola);
  } catch {
    return pixReviewResponse(reserva);
  }
  const manual = Boolean(pix.manual_confirmation);
  const expires = manual ? null : prazoPix(reserva.criado_em, pix.expira_em);
  const seconds = manual ? null : Math.ceil((expires - Date.now()) / 1000);
  if (!manual && !(seconds > 0)) return pixReviewResponse(reserva);
  return { status: 200, body: {
    reserva_id: reserva.id,
    quadra_nome: reserva.quadra_nome,
    data_reserva: reserva.data_reserva,
    hora_inicio: reserva.hora_inicio,
    hora_fim: reserva.hora_fim,
    valor_total: pix.valor_total,
    status: reserva.status,
    status_pagamento: reserva.status_pagamento === 'Pago' ? 'Parcial' : reserva.status_pagamento,
    gateway_ref: pix.gateway_ref,
    copia_cola: pix.copia_cola,
    qr_code: qrCode,
    expira_em: manual ? null : new Date(expires).toISOString(),
    manual_confirmation: manual,
    expira_em_minutos: manual ? null : Math.ceil(seconds / 60),
    expira_em_segundos: seconds
  } };
}

// 16. Recuperar/Obter Dados do Pix de uma Reserva Pendente
const obterPixReservaPendente = async (req, res) => {
  const { slug, reserva_id } = req.params;

  try {
    const arena = await db.getAsync(
      'SELECT id, nome, email, telefone, chave_pix, titular_pix, cidade_pix, pix_checkout_mode, gateway_access_token FROM Arenas WHERE slug = ? AND status = 1',
      [slug]
    );
    if (!arena) {
      return res.status(404).json({ error: 'Arena não encontrada.' });
    }

    await expirarReservasAntigas(arena.id);

    const reserva = await loadPixReservation(reserva_id, arena.id);

    if (!reserva) {
      return res.status(404).json({ error: 'Reserva não encontrada.' });
    }

    if (!pixCancellationResponse(reserva) && !reserva.pix_copia_cola &&
        (reserva.status_pagamento !== 'Pago' || reserva.grupo_id)) {
      await consultPix(reserva.id, arena.id);
    }

    const result = await db.transaction(async () => {
      const current = await loadPixReservation(reserva.id, arena.id);
      if (!current || current.cliente_id !== reserva.cliente_id || current.grupo_id !== reserva.grupo_id) {
        return { status: 404, body: { error: 'Reserva não encontrada.' } };
      }
      return respostaPixAtual(current, arena, await pixBalanceCents(current));
    });
    res.status(result.status).json(result.body);
  } catch (err) {
    logger.error('[Public Controller Error] obterPixReservaPendente:', err);
    res.status(500).json({ error: 'Erro ao consultar dados do Pix da reserva.' });
  }
};

const cancelarReservaAtleta = async (req,res) => {
  try {
    const arena=await db.getAsync('SELECT id,nome,telefone,fuso_horario FROM Arenas WHERE slug=? AND status=1',[req.params.slug]);
    if(!arena) return res.status(404).json({error:'Arena não encontrada.'});
    const owns=row=>require('../services/clientAccessService').ownsReservation(req.user,row);
    const row=await db.getAsync('SELECT r.id,r.tenant_id,r.cliente_id,r.data_reserva,r.hora_inicio,r.hora_fim,r.valor_total,q.nome AS quadra_nome FROM Reservas r JOIN Quadras q ON q.id=r.quadra_id AND q.tenant_id=r.tenant_id WHERE r.id=? AND r.tenant_id=?',[req.params.id,arena.id]);
    if(!row||!await owns(row)) return res.status(404).json({error:'Reserva não encontrada.'});
    const zone = arena.fuso_horario || 'America/Sao_Paulo';
    const today = getTodayString(zone);
    if(row.data_reserva<today || (row.data_reserva===today&&row.hora_inicio<=getLocalTimeString(zone))) return res.status(400).json({error:'O horário já começou.'});
    await require('../services/bookingCancellationService').requestCancellation([row.id],{tenantId:arena.id,authorize:owns,reason:'Desistência do Cliente',reasonId:-1});
    await require('../services/gatewayService').estornarPagamentoPix(row.id,arena.id);
    const state=await db.getAsync('SELECT status,status_pagamento FROM Reservas WHERE id=?',[row.id]);
    const pending=state.status==='Cancelamento pendente';
    res.status(pending?202:200).json({success:true,status:state.status,refund_status:pending?'pending':'none',message:pending?'Cancelamento solicitado. Aguarde confirmação do pagamento ou devolução.':'Reserva cancelada.',arena:{nome:arena.nome,telefone:arena.telefone||''},reserva:{id:row.id,quadra_nome:row.quadra_nome,data_reserva:row.data_reserva,hora_inicio:row.hora_inicio,hora_fim:row.hora_fim,valor_total:row.valor_total/100}});
  }catch(error){res.status(error.status||500).json({error:require('../utils/security').publicError(error)});}
};

const excluirContaAtleta = async (req, res) => {
  const { httpError, publicError } = require('../utils/security');
  const { logout } = require('../services/sessionService');
  const privacy = require('../services/privacyDeletion');
  try {
    const userId = req.user.id;
    const arena = await db.getAsync('SELECT id FROM Arenas WHERE slug=? AND status=1', [req.params.slug]);
    if (!arena) throw httpError(404, 'Arena não encontrada.');
    const { senha } = req.body ?? {};
    const user = await db.getAsync('SELECT senha_hash FROM Usuarios WHERE id=? AND ativo=1', [userId]);
    if (!user) throw httpError(401, 'Sessão expirada ou revogada.');
    if (typeof senha !== 'string' || !senha || Buffer.byteLength(senha, 'utf8') > 72 ||
        !await require('bcrypt').compare(senha, user.senha_hash)) {
      throw httpError(403, 'Senha incorreta. Confirme sua senha atual.');
    }

    await db.transaction(async () => {
      const current = await db.getAsync('SELECT 1 FROM Usuarios WHERE id=? AND ativo=1 AND senha_hash=?', [userId,user.senha_hash]);
      if (!current) throw httpError(401, 'Sessão expirada ou revogada.');
      await privacy.stage(userId);
    });
    await privacy.complete(userId);
    await logout(req, res);
    res.json({ success: true, message: 'Conta desativada. Histórico financeiro preservado.' });
  } catch (error) {
    res.status(error.status || 500).json({ error: publicError(error, 'Não foi possível excluir a conta.') });
  }
};

module.exports = {
  getTenantBySlug,
  getQuadrasBySlug,
  getDisponibilidadeBySlug,
  agendarReservaPublica,
  pagarReservaCartaoPublica,
  cadastrarAtletaPublico,
  loginAtletaPublico,
  googleAuthAtletaPublico,
  getPerfilAtleta,
  atualizarPerfilAtleta,
  getStatusReservaPublica,
  cancelarPendentePublico,
  getMinhasReservasAtleta,
  solicitarRecuperacaoSenhaAtleta,
  redefinirSenhaAtleta,
  obterPixReservaPendente,
  cancelarReservaAtleta,
  excluirContaAtleta
};




function getBookingItems({ itens, quadra_id, data_reserva, hora_inicio, hora_fim, esporte }) {
  if (Array.isArray(itens) && itens.length > 0) return itens;
  if (quadra_id && data_reserva && hora_inicio && hora_fim) return [{ quadra_id, data_reserva, hora_inicio, hora_fim, esporte }];
  return null;
}
