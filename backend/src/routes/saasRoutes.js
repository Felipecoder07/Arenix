const express = require('express');
const router = express.Router();
const saasController = require('../controllers/saasController');
const { verifyToken, verifySuperAdmin } = require('../middlewares/auth');

// Webhook público do Mercado Pago para mensalidades do SaaS (sem autenticação JWT)
router.post('/webhook-pagamento', saasController.handleSaaSWebhook);
router.post('/webhook-pagamento/orders', require('../middlewares/rateLimiter').webhookLimiter, saasController.handleSaaSOrdersWebhook);

router.use(verifyToken);
router.use(verifySuperAdmin);

router.get('/arenas', saasController.getArenas);
router.post('/arenas', saasController.createArena);
router.get('/arenas/:id', saasController.getArenaById);
router.post('/arenas/:id/convite/reenvio', saasController.resendArenaInvitation);
router.put('/arenas/:id', saasController.updateArena);
router.delete('/arenas/:id', saasController.deleteArena);
router.patch('/arenas/:id/status', saasController.toggleArenaStatus);
const closure = require('../services/arenaClosureService');
const closureAdmin = handler => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await handler(req)); }
  catch (error) {
    res.status(error.status || 500).json({ error: require('../utils/security').publicError(error, 'Encerramento indisponível.') });
  }
};
router.get('/arenas/:id/encerramento', closureAdmin(async req => {
  const tenantId = Number(req.params.id);
  const state = await closure.preview(tenantId);
  const owner = await require('../config/database').getAsync('SELECT usuario_id FROM ResponsaveisCadastroArena WHERE arena_id=?', [tenantId]);
  return { ...state, titular_id: owner?.usuario_id ?? null };
}));
router.post('/arenas/:id/titular-verificado', require('../middlewares/rateLimiter').recoveryLimiter, closureAdmin(closure.verifyLegacyOwner));

router.get('/planos', saasController.getPlanosSaaS);
router.put('/planos/:id', saasController.updatePlanoSaaS);
router.patch('/arenas/:id/plano', saasController.updateArenaPlan);
router.get('/arenas/:id/faturas', saasController.getFaturasSaaS);
router.post('/faturas/:id/pagar', saasController.payFaturaSaaS);
router.get('/faturas/:id/conciliacao', saasController.getInvoiceReconciliation);
router.post('/faturas/:id/conciliacao', saasController.consultInvoiceReconciliation);

router.get('/metrics', saasController.getMetrics);

router.get('/faturas', saasController.getAllFaturasSaaS);
router.get('/auditoria', saasController.getAuditoriaMaster);
router.get('/sessoes', saasController.getActiveSessions);
router.post('/alterar-senha', saasController.changeMasterPassword);

router.get('/usuarios', saasController.getUsuariosSaaS);
router.patch('/usuarios/:id/status', saasController.toggleUsuarioStatus);
router.post('/usuarios/:id/reset-senha', saasController.resetUsuarioPassword);
router.get('/usuarios/:id/acessos', saasController.getUsuarioAcessos);

router.get('/comunicados', saasController.getComunicadosSaaS);
router.post('/comunicados', saasController.createComunicadoSaaS);
router.get('/comunicados/:id/entregas', async (req, res, next) => {
  try {
    const entregas = await require('../services/comunicadoService').listarEntregas(req.params.id);
    res.json({ entregas });
  } catch (error) { next(error); }
});
router.post('/comunicados/:id/reenvio', async (req, res, next) => {
  try {
    await require('../services/comunicadoService').reagendarEntrega(req.params.id, req.body?.email);
    res.status(202).json({ message: 'Entrega enfileirada para reenvio.' });
  } catch (error) { next(error); }
});
router.delete('/comunicados/:id', saasController.deleteComunicadoSaaS);

router.get('/configuracoes', saasController.getConfiguracoesSaaS);
router.put('/configuracoes', saasController.updateConfiguracoesSaaS);
router.delete('/credenciais/:key', require('../middlewares/rateLimiter').recoveryLimiter, require('../services/credentialService').removeCredential);
router.post('/executar-bloqueio-inadimplencia', saasController.triggerAutoBlockCron);

module.exports = router;
