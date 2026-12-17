const { requirePermission } = require('../utils/permissions');
const express = require('express');
const router = express.Router();
const arenasController = require('../controllers/arenasController');
const { verifyToken } = require('../middlewares/auth');
const closing = require('../services/arenaClosureService');
const { recoveryLimiter } = require('../middlewares/rateLimiter');

const closureRoute = handler => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await closing.requireOwner(req.user);
    res.json(await handler(req));
  } catch (error) {
    if (!error.status) require('../utils/safeLogger').forModule('arenaClosure').error('Falha na rota de encerramento.', error);
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Falha no encerramento da arena.') });
  }
};

router.get('/encerramento', verifyToken, closureRoute(req => closing.preview(req.user.tenant_id, req.query.corte)));
router.post('/encerramento', verifyToken, recoveryLimiter, closureRoute(closing.confirm));
router.get('/encerramento/historico', verifyToken, closureRoute(async req => {
  const history = await closing.exportHistory(req.user.tenant_id);
  req.res.attachment('historico-arena.json');
  return history;
}));
router.post('/encerramento/reservas/:id/estorno', verifyToken, recoveryLimiter, closureRoute(closing.recordManualRefund));

// Rotas restritas para Administrador
router.use(verifyToken);
router.use(requirePermission('arena.manage'));

router.get('/minha', arenasController.getMinhaArena);
router.put('/minha', arenasController.atualizarMinhaArena);
router.post('/upload-capa', arenasController.uploadFotoCapa);

module.exports = router;
