/**
 * Gerador de Payload Pix EMV QRCPS (Padrão Oficial Banco Central do Brasil)
 * Permite gerar Copia e Cola e QR Code Pix Estático para qualquer chave Pix.
 */
function gerarPixEMV({ chave, nome, cidade = 'SAO PAULO', valor, txid = '***' }) {
  const cleanChave = (chave || '').trim();
  if (!cleanChave) return '';

  const cleanNome = (nome || 'ARENA')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 ]/g, '')
    .substring(0, 25)
    .toUpperCase();

  const cleanCidade = (cidade || 'SAO PAULO')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 ]/g, '')
    .substring(0, 15)
    .toUpperCase();

  const valStr = Number.parseFloat(valor).toFixed(2);
  const cleanTxid = (txid || '***').replace(/[^a-zA-Z0-9]/g, '').substring(0, 25) || '***';

  const formatField = (id, value) => {
    const len = String(value.length).padStart(2, '0');
    return `${id}${len}${value}`;
  };

  const gui = formatField('00', 'BR.GOV.BCB.PIX');
  const key = formatField('01', cleanChave);
  const merchantAccount = formatField('26', `${gui}${key}`);

  const payloadParts = [
    formatField('00', '01'),
    merchantAccount,
    formatField('52', '0000'),
    formatField('53', '986'),
    formatField('54', valStr),
    formatField('58', 'BR'),
    formatField('59', cleanNome),
    formatField('60', cleanCidade),
    formatField('62', formatField('05', cleanTxid)),
  ];

  const payloadString = payloadParts.join('') + '6304';
  return `${payloadString}${checksum(payloadString)}`;
}

function checksum(payload) {
  let crc = 0xFFFF;
  for (let i = 0; i < payload.length; i++) {
    crc ^= (payload.charCodeAt(i) << 8);
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = (crc << 1) ^ 0x1021;
      } else {
        crc = crc << 1;
      }
      crc &= 0xFFFF;
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function lerCamposEMV(payload) {
  const fields = new Map();
  for (let offset = 0; offset < payload.length;) {
    const header = payload.slice(offset, offset + 4);
    if (!/^\d{4}$/.test(header)) return null;
    const tag = header.slice(0, 2);
    const end = offset + 4 + Number(header.slice(2));
    if (end > payload.length || fields.has(tag)) return null;
    fields.set(tag, payload.slice(offset + 4, end));
    offset = end;
  }

  return fields;
}

// Read the amount from the top-level EMV field of an Arenix static payload.
function lerValorPixEMVCentavos(payload) {
  if (typeof payload !== 'string' || payload.length > 300) return null;
  const fields = lerCamposEMV(payload);
  if (!fields) return null;
  const crc = fields.get('63');
  const account = lerCamposEMV(fields.get('26') || '');
  if (!/^[\dA-F]{4}$/.test(crc || '') || !payload.endsWith(`6304${crc}`) || checksum(payload.slice(0, -4)) !== crc ||
      fields.get('00') !== '01' || fields.get('53') !== '986' || fields.get('58') !== 'BR' ||
      !/^\d{4}$/.test(fields.get('52') || '') || !fields.get('59') || !fields.get('60') ||
      account?.get('00') !== 'BR.GOV.BCB.PIX' || !account.get('01')?.trim() ||
      (fields.has('01') && fields.get('01') !== '11')) return null;

  const amount = fields.get('54');
  if (!/^\d+\.\d{2}$/.test(amount || '')) return null;
  const cents = Number(amount.replace('.', ''));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

module.exports = { gerarPixEMV, lerValorPixEMVCentavos };
