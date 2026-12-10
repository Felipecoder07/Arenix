const logger = require('../utils/safeLogger').forModule('authRoutes');
const express = require('express');
const router = express.Router();
const { login, logout, register, forgotPassword, resetPassword } = require('../controllers/authController');
const { loginLimiter, recoveryLimiter } = require('../middlewares/rateLimiter');
const { verifyToken } = require('../middlewares/auth');
const db = require('../config/database');
const { publicArenaSignup } = require('../config/publicArenaSignup');

router.post('/login', loginLimiter, login);
router.post('/register', recoveryLimiter, register);
router.post('/alterar-senha', verifyToken, recoveryLimiter, require('../controllers/passwordController').changeOwnPassword);
router.post('/logout', verifyToken, logout);
router.post('/forgot-password', recoveryLimiter, forgotPassword);
router.post('/reset-password', recoveryLimiter, resetPassword);

router.get('/cadastro-comercial', (req, res) => {
  res.set('Cache-Control', 'no-store').json(publicArenaSignup());
});

// Rota pública para obter planos na Landing Page
router.get('/planos', async (req, res) => {
  try {
    const planos = await db.allAsync('SELECT * FROM PlanosSaaS ORDER BY valor_mensal ASC');
    res.json(planos.map(plano => ({
      ...plano,
      valor_mensal: plano.valor_mensal / 100,
      valor_anual: plano.valor_anual / 100,
    })));
  } catch (err) {
    res.status(500).json({ error: 'Erro ao buscar planos públicos.' });
  }
});

// Rota pública para verificar estado de manutenção do sistema
router.get('/manutencao', async (req, res) => {
  try {
    const config = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave = 'manutencao_ativa'");
    const msg = await db.getAsync("SELECT valor FROM ConfiguracoesSaaS WHERE chave = 'manutencao_mensagem'");
    res.json({
      ativa: config && config.valor === '1',
      mensagem: msg ? msg.valor : 'Estamos em manutenção programada. Voltamos em instantes.'
    });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar estado de manutenção.' });
  }
});

// Rota para obter detalhes do usuário logado (Validação segura de sessão)
router.get('/me', verifyToken, async (req, res) => {
  try {
    const user = await db.getAsync(`
      SELECT u.id, u.nome, u.email, u.perfil, u.tenant_id, a.nome as arena_nome, a.slug as arena_slug, a.status as arena_status
      FROM Usuarios u
      LEFT JOIN Arenas a ON u.tenant_id = a.id
      WHERE u.id = ?
    `, [req.user.id]);

    if (!user) {
      return res.status(404).json({ error: 'Usuário não encontrado.' });
    }

    res.json({
      autenticado: true,
      usuario: {
        id: user.id,
        nome: user.nome,
        email: user.email,
        perfil: user.perfil,
        tenant_id: user.tenant_id,
        arena_nome: user.arena_nome,
        arena_slug: user.arena_slug,
        arena_status: user.arena_status
      }
    });
  } catch (err) {
    logger.error('Erro no endpoint /me:', err);
    res.status(500).json({ error: 'Erro interno ao validar sessão.' });
  }
});

// Rota para obter comunicados ativos da arena logada
router.get('/comunicados/ativos', verifyToken, require('../utils/permissions').requirePermission('staff.read'), async (req, res) => {
  const tenantId = req.user.tenant_id;
  try {
    const query = `
      SELECT id, mensagem as message, canal as channel, criado_em as createdAt
      FROM ComunicadosSaaS
      WHERE (destino = 'all' OR destino = ?)
        AND ativo = 1
        AND estado = 'publicado' AND canal = 'alerta'
        AND julianday(expira_em) > julianday('now')
      ORDER BY criado_em DESC
    `;
    const rows = await db.allAsync(query, [String(tenantId || '')]);
    res.json(rows);
  } catch (err) {
    logger.error(err);
    res.status(500).json({ error: 'Erro ao buscar comunicados ativos.' });
  }
});

module.exports = router;
