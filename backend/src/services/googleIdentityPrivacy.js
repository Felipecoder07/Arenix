const db = require('../config/database');
const journal = require('./privacyJournal');
const { httpError } = require('../utils/security');

const refusal = 'Não foi possível entrar com esta conta Google.';

async function digestsForAccount(userId) {
  const identities = await db.allAsync("SELECT subject FROM ExternalIdentities WHERE provider='google' AND usuario_id=? ORDER BY subject", [userId]);
  return identities.map(({ subject }) => journal.googleIdentityDigest(subject));
}

async function remember(digests) {
  for (const digest of digests) {
    if (typeof digest !== 'string' || !/^v1:[0-9a-f]{64}$/.test(digest)) {
      throw new journal.PrivacyRestoreError('Identificador de privacidade Google inválido.');
    }
    await db.runAsync('INSERT OR IGNORE INTO PrivacyDeniedGoogleIdentities(digest) VALUES (?)', [digest]);
  }
}

async function assertAllowed(subject) {
  let blocked;
  try {
    const digest = journal.googleIdentityDigest(subject);
    blocked = await db.getAsync('SELECT 1 FROM PrivacyDeniedGoogleIdentities WHERE digest=?', [digest]);
  } catch {
    throw httpError(503, 'Não foi possível verificar o acesso com Google. Tente novamente.');
  }
  if (blocked) throw httpError(403, refusal);
}

module.exports = { digestsForAccount, remember, assertAllowed, refusal };
