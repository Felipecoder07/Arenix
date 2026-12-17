const { createRequire } = require('node:module');
const path = require('node:path');

const backend = createRequire(path.resolve(__dirname, '../../backend/package.json'));
const { OAuth2Client } = backend('google-auth-library');

// Loaded only by the isolated server subprocess. Every token is synthetic.
OAuth2Client.prototype.verifyIdToken = async function ({ idToken, audience }) {
  if (audience !== 'fixture-google-operacao' || !['fixture-google-original', 'fixture-google-renovado'].includes(idToken)) {
    throw new Error('Credencial Google de teste inválida.');
  }
  return { getPayload: () => ({
    iss: 'https://accounts.google.com', aud: audience, sub: process.env.GOOGLE_FIXTURE_SUBJECT,
    email: process.env.GOOGLE_FIXTURE_EMAIL, email_verified: true, name: 'Atleta de teste',
    exp: Math.floor(Date.now() / 1000) + 600,
  }) };
};
