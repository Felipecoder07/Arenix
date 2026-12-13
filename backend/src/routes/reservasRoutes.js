const { requirePermission } = require('../utils/permissions');
const express = require('express');
const router = express.Router();
const { 
  listarGrade, 
  criarReserva, 
  minhasReservas, 
  cancelarReserva, 
  criarBloqueio, 
  removerBloqueio, 
  desbloquearParcialmente,
  desbloquearHoraDelete
} = require('../controllers/reservasController');
const { verifyToken } = require('../middlewares/auth');
const { listActivity } = require('../services/arenaActivityService');

router.get('/grade', verifyToken, requirePermission('reservations.manage'), listarGrade);
router.get('/atividade', verifyToken, requirePermission('reservations.manage'), async (req, res, next) => {
  const raw = req.query.apos;
  const after = raw === undefined ? undefined : Number(raw);
  if (raw !== undefined && (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(after))) {
    return res.status(400).json({ error: 'Referência de atividade inválida.' });
  }
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await listActivity(req.user.tenant_id, after));
  } catch (error) {
    next(error);
  }
});
router.post('/', verifyToken, requirePermission('reservations.manage'), criarReserva);
router.post('/bloqueios', verifyToken, requirePermission('blocks.manage'), criarBloqueio);
router.delete('/bloqueios/:id', verifyToken, requirePermission('blocks.manage'), removerBloqueio);
router.delete('/bloqueios/:id/horario', verifyToken, requirePermission('blocks.manage'), desbloquearHoraDelete);
router.patch('/bloqueios/:id/desbloquear-hora', verifyToken, requirePermission('blocks.manage'), desbloquearParcialmente);

// Listar reservas do cliente logado (Issue 2)
router.get('/minhas', verifyToken, requirePermission('athlete.self'), minhasReservas);

router.patch('/:id/cancelar', verifyToken, requirePermission('reservations.manage'), cancelarReserva);

module.exports = router;
