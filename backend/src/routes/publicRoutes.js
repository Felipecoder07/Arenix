const { requirePermission } = require('../utils/permissions');
const express = require('express');
const router = express.Router();
const {
  getTenantBySlug,
  getQuadrasBySlug,
  getDisponibilidadeBySlug,
  agendarReservaPublica,
  pagarReservaCartaoPublica,
  getStatusReservaPublica,
  cancelarPendentePublico,
  getMinhasReservasAtleta,
  obterPixReservaPendente,
  cancelarReservaAtleta,
  excluirContaAtleta
} = require('../controllers/publicController');
const { cadastrarAtletaPublico, loginAtletaPublico, googleAuthAtletaPublico, getPerfilAtleta, atualizarPerfilAtleta, solicitarRecuperacaoSenhaAtleta, redefinirSenhaAtleta } = require('../controllers/athleteAuthController');
const { verifyToken } = require('../middlewares/auth');
const { requireReservationAccess } = require('../services/clientAccessService');
const athlete = [verifyToken, requirePermission('athlete.self')];

async function verificarVigenciaDoPortal(req, res, next) {
  const encerrada = await require('../config/database').getAsync(`SELECT 1 FROM Arenas
    WHERE slug=? AND status != -1 AND (assinatura_encerra_em<=? OR EXISTS
      (SELECT 1 FROM ArenaClosures c WHERE c.tenant_id=Arenas.id))`,
  [req.params.slug, require('../utils/dateUtils').getTodayString()]);
  if (encerrada) return res.status(403).json({ blocked: true, error: 'Os agendamentos desta arena estão encerrados.' });
  next();
}

const {
  loginIpLimiter,
  loginLimiter,
  athleteRecoveryIpLimiter,
  athleteRecoveryEmailLimiter,
  publicApiLimiter,
  publicAuthLimiter,
  publicBookingLimiter
} = require('../middlewares/rateLimiter');

// Rotas públicas de consulta geral com proteção contra DDoS
router.get('/tenant/:slug', publicApiLimiter, verificarVigenciaDoPortal, getTenantBySlug);
router.get('/tenant/:slug/quadras', publicApiLimiter, verificarVigenciaDoPortal, getQuadrasBySlug);
router.get('/tenant/:slug/disponibilidade', publicApiLimiter, verificarVigenciaDoPortal, getDisponibilidadeBySlug);
router.get('/tenant/:slug/minhas-reservas', publicApiLimiter, ...athlete, getMinhasReservasAtleta);
router.get('/tenant/:slug/status-reserva/:reserva_id', publicApiLimiter, requireReservationAccess, getStatusReservaPublica);
router.get('/status-reserva/:reserva_id', publicApiLimiter, requireReservationAccess, getStatusReservaPublica);
router.get('/tenant/:slug/reserva-pix/:reserva_id', publicApiLimiter, verificarVigenciaDoPortal, requireReservationAccess, obterPixReservaPendente);

// Rotas públicas sensíveis com proteção contra Brute Force & Bot Spam
router.post('/tenant/:slug/login', loginIpLimiter, loginLimiter, loginAtletaPublico);
router.post('/tenant/:slug/cadastro', loginIpLimiter, publicAuthLimiter, loginLimiter, cadastrarAtletaPublico);
router.post('/tenant/:slug/google', publicAuthLimiter, googleAuthAtletaPublico);
router.post('/tenant/:slug/esqueci-senha', athleteRecoveryIpLimiter, athleteRecoveryEmailLimiter, solicitarRecuperacaoSenhaAtleta);
router.post('/tenant/:slug/redefinir-senha', publicAuthLimiter, redefinirSenhaAtleta);
router.post('/tenant/:slug/cancelar-reserva/:id', publicBookingLimiter, ...athlete, cancelarReservaAtleta);
router.post('/tenant/:slug/excluir-conta', publicAuthLimiter, ...athlete, excluirContaAtleta);


// Rota de criação de reserva com limite de agendamento por IP
router.post('/tenant/:slug/agendar', publicBookingLimiter, verificarVigenciaDoPortal, agendarReservaPublica);
router.post('/tenant/:slug/reserva-cartao', publicBookingLimiter, verificarVigenciaDoPortal, requireReservationAccess, (req, res, next) => {
  if (process.env.ENABLE_PUBLIC_BOOKING_CARD !== 'true') {
    return res.status(403).json({ error: 'Pagamento com cartão indisponível para reservas. Escolha Pix.' });
  }
  return pagarReservaCartaoPublica(req, res, next);
});

// Rota de cancelamento de reservas expiradas/pendentes não pagas
router.post('/tenant/:slug/cancelar-pendente', publicApiLimiter, requireReservationAccess, cancelarPendentePublico);

// Rota de alteração de perfil
router.get('/tenant/:slug/meu-perfil', publicApiLimiter, ...athlete, getPerfilAtleta);
router.put('/tenant/:slug/meu-perfil', publicApiLimiter, ...athlete, atualizarPerfilAtleta);

module.exports = router;
