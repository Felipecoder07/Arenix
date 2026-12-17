function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function emailValido(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email);
}

async function enviarComEstado(destinatario, assunto, html) {
  try {
    const resultado = await require('../services/emailService').sendEmail(destinatario, assunto, html, { deliveryStatus: true });
    if (resultado === true || resultado === 'enviado') return 'enviado';
    if (resultado === false || resultado === 'falhou') return 'falhou';
  } catch {
    // Uma falha sem resposta do servidor pode acontecer após a aceitação do e-mail.
  }
  return 'incerto';
}

module.exports = { escapeHtml, emailValido, enviarComEstado };
