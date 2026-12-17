const logger = require('../utils/safeLogger').forModule('emailService');
const nodemailer = require('nodemailer');

const host = process.env.EMAIL_HOST || 'smtp.gmail.com';
const port = Number.parseInt(process.env.EMAIL_PORT || '465');
const user = process.env.EMAIL_USER;
const pass = process.env.EMAIL_PASS;

const transporter = nodemailer.createTransport({
  host,
  port,
  secure: port === 465, // true para porta 465 com SSL
  auth: {
    user,
    pass,
  },
});

/**
 * Envia um e-mail em background usando SMTP configurado.
 * @param {string} to - Destinatário
 * @param {string} subject - Assunto
 * @param {string} htmlContent - Conteúdo HTML do e-mail
 * @param {{deliveryStatus?: boolean}} options - Retorna o resultado do SMTP quando solicitado
 */
const sendEmail = async (to, subject, htmlContent, { deliveryStatus = false } = {}) => {
  if (!user || !pass) {
    logger.warn('[SMTP] Credenciais de e-mail não configuradas no .env. Ignorando envio.');
    return deliveryStatus ? 'falhou' : false;
  }

  try {
    const info = await transporter.sendMail({
      from: `"Arenix CourtManager" <${user}>`,
      to,
      subject,
      html: htmlContent,
    });
    logger.log('[SMTP] O transporte concluiu uma tentativa de entrega.');
    if (!deliveryStatus) return true;
    if (info?.accepted?.length) return 'enviado';
    if (info?.rejected?.length) return 'falhou';
    return 'incerto';
  } catch (error) {
    const code = Number(error?.responseCode);
    logger.error('[SMTP] A tentativa de entrega retornou erro.', { responseCode: Number.isFinite(code) ? code : null });
    if (!deliveryStatus) return false;
    // Sem rejeição SMTP explícita, a conexão pode ter caído antes da confirmação do DATA.
    return code >= 400 && code <= 599 ? 'falhou' : 'incerto';
  }
};

module.exports = { sendEmail };
