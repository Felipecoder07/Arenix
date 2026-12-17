const logger = require('../utils/safeLogger').forModule('authController');
const bcrypt = require('bcrypt');
const db = require('../config/database');
const logAuditEvent = require('../utils/auditLogger');
const { publicArenaSignup } = require('../config/publicArenaSignup');

const { issueSession, logout: endSession } = require('../services/sessionService');
const { passwordError, frontendUrl } = require('../utils/security');
const { createChallenge, resetWithChallenge } = require('../services/recoveryService');
const arenaInvitations = require('../services/arenaInvitationService');
const login = async (req,res) => {
  try {
    await require('../config/securitySchema').ensureSecuritySchema(db);
    const {email,senha}=req.body;
    if(typeof email!=='string'||typeof senha!=='string'||email.length>254||Buffer.byteLength(senha,'utf8')>72) return res.status(400).json({error:'Credenciais invalidas.'});
    const user=await db.getAsync('SELECT u.id, u.nome, u.email, u.senha_hash, u.perfil, u.ativo, u.activation_pending, u.tenant_id, u.two_factor_secret, a.nome AS arena_nome, a.slug AS arena_slug, a.status AS arena_status FROM Usuarios u LEFT JOIN Arenas a ON a.id=u.tenant_id WHERE LOWER(u.email)=?',[email.trim().toLowerCase()]);
    if(!user||!await bcrypt.compare(senha,user.senha_hash)) return res.status(401).json({error:'E-mail ou senha invalidos.'});
    if (req.accountOnly && !['Administrador', 'Gerente', 'Recepcionista'].includes(user.perfil)) return res.status(401).json({error:'E-mail ou senha invalidos.'});
    if(user.ativo!==1||user.activation_pending||(!req.accountOnly && user.arena_status===-1)) return res.status(403).json({error:'Conta indisponivel.'});
    if(user.perfil==='Cliente'&&user.tenant_id) await require('../services/clientAccessService').membership(user,user.tenant_id,true);
    await issueSession(user,req,res);
    logAuditEvent(user.id,'Login', 'Sessao iniciada',req.ip);
    res.json({usuario:{id:user.id,nome:user.nome,email:user.email,perfil:user.perfil,tenant_id:user.tenant_id,arena_nome:user.arena_nome,arena_slug:user.arena_slug,arena_status:user.arena_status}});
  } catch(e){ res.status(e.status||500).json({error: require('../utils/security').publicError(e, 'Erro ao iniciar sessao.')}); }
};
const logout=async(req,res)=>{ await endSession(req,res); res.json({message:'Sessao encerrada.'}); };

async function handleRegisterCliente({nome,email,senha_hash,res}) {
  const result=await db.runAsync("INSERT INTO Usuarios(nome,email,senha_hash,perfil) VALUES(?,?,?,'Cliente')",[nome,email.trim().toLowerCase(),senha_hash]);
  res.status(201).json({message:'Cadastro realizado.',id:result.lastID});
}

async function handleRegisterAdministrador({ req, res, nome, email, senha_hash, arena_nome, telefone, arena_cidade, ip }) {
  const { plano_id: planoId, ciclo, valor_confirmado_centavos: valor, trial_dias_confirmados: trial } = req.body;
  if (!Number.isSafeInteger(planoId) || planoId <= 0 || !['mensal', 'anual'].includes(ciclo) ||
      !Number.isSafeInteger(valor) || valor <= 0 || !Number.isInteger(trial) || trial < 0 || trial > 365) {
    return res.status(400).json({ error: 'Selecione um plano e confirme o ciclo, o preço e o período de teste.' });
  }
  const cadastro = await require('../services/arenaRegistrationService').cadastrarArena({
    nome: arena_nome || 'Arena de ' + nome, adminNome: nome, email, senhaHash: senha_hash,
    telefone, endereco: arena_cidade, planoId, ofertaConfirmada: { ciclo, valor, trial },
  });
  logAuditEvent(cadastro.usuarioId, 'Cadastro Administrador', 'Arena ID: ' + cadastro.tenantId, ip);
  res.status(201).json({ message: 'Cadastro de arena realizado com sucesso!' });
}

const register = async (req, res) => {
  const { nome, email, senha, perfil, arena_nome, telefone, arena_cidade } = req.body;
  const ip = req.headers['x-forwarded-for'] || req.ip;

  if (perfil === 'Administrador' && !publicArenaSignup().habilitado) {
    return res.status(503).json({ error: 'O cadastro de novas arenas está temporariamente indisponível.' });
  }

  if (!nome || !email || !senha || !perfil) {
    return res.status(400).json({ error: 'Todos os campos são obrigatórios.' });
  }

  if (perfil !== 'Cliente' && perfil !== 'Administrador') {
    return res.status(400).json({ error: 'Perfil inválido para cadastro.' });
  }

  if (passwordError(senha)) return res.status(400).json({error:passwordError(senha)});
  try {
    const senha_hash = await bcrypt.hash(senha, 12);

    if (perfil === 'Cliente') {
      return await handleRegisterCliente({ nome, email, senha_hash, perfil, ip, res });
    }
    return await handleRegisterAdministrador({ req, res, nome, email, senha_hash, perfil, arena_nome, telefone, arena_cidade, ip });
  } catch (error) {
    if (['SIGNUP_TRIAL_CHANGED', 'SIGNUP_PRICE_CHANGED', 'SIGNUP_OFFER_UNAVAILABLE'].includes(error.code)) {
      return res.status(409).set('Cache-Control', 'no-store').json({
        code: error.code, error: require('../utils/security').publicError(error), trial_dias: error.diasTrial, plano: error.plano,
      });
    }
    if (error.status) return res.status(error.status).json({ error: require('../utils/security').publicError(error) });
    if (error.message?.includes('UNIQUE')) return res.status(400).json({ error: 'E-mail ja cadastrado.' });
    res.status(500).json({ error: 'Erro interno durante o cadastro.' });
  }
};

const forgotPassword=async(req,res)=>{
  try {
    await require('../config/securitySchema').ensureSecuritySchema(db);
    const email=typeof req.body.email==='string'?req.body.email.trim().toLowerCase():'';
    if(!email||email.length>254) return res.status(400).json({error:'E-mail invalido.'});
    const user=await db.getAsync('SELECT id,email,perfil,tenant_id,activation_pending FROM Usuarios WHERE LOWER(email)=?',[email]);
    if (user?.activation_pending && user.tenant_id && user.perfil !== 'SuperAdmin') {
      try {
        const tentativa = await arenaInvitations.prepararParaUsuario(user.id);
        void arenaInvitations.enviar(tentativa).catch(() => logger.error('Falha de entrega de ativação.'));
      } catch (error) {
        if (error.status !== 409) throw error;
      }
    } else if (user) {
      const code=await createChallenge(user.id,user.activation_pending ? 'activation' : 'password');
      const link=frontendUrl()+'/redefinir-senha?token='+encodeURIComponent(code)+(user.perfil==='SuperAdmin'?'&master=1':'');
      void require('../services/emailService').sendEmail(user.email,'Recuperacao de senha','Acesse para redefinir sua senha: '+link).catch(() => logger.error('Falha de entrega de recuperação.'));
    }
    res.json({message:'Se o e-mail estiver cadastrado, enviamos as instrucoes de recuperacao.'});
  }catch(e){res.status(e.status||500).json({error:'Nao foi possivel processar a recuperacao.'});}
};
const resetPassword=async(req,res)=>{
  try{
    await require('../config/securitySchema').ensureSecuritySchema(db);
    const token = req.body.token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return res.status(400).json({error:'Token invalido ou expirado.'});
    const challenge = await db.getAsync("SELECT usuario_id,purpose FROM RecoveryChallenges WHERE token_hash=? AND used=0 AND attempts<5 AND expires>? AND purpose IN ('password','activation')", [require('../utils/security').hash(token), Date.now()]);
    await resetWithChallenge(challenge?.usuario_id ?? -1,challenge?.purpose || 'password',token,req.body.novaSenha);
    res.json({message:'Senha redefinida. Faca login novamente.'});
  }catch(e){res.status(e.status||500).json({error: require('../utils/security').publicError(e, 'Erro ao redefinir senha.')});}
};

module.exports = { login, logout, register, forgotPassword, resetPassword };
