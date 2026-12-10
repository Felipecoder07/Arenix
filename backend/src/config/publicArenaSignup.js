function legalUrl(value) {
  if (typeof value !== 'string' || /[\s\u0000-\u001F\u007F\\]/u.test(value) || /%(?![\da-f]{2})/i.test(value)) return null;
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@')) return null;

  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function publicArenaSignup() {
  const termosUrl = legalUrl(process.env.VITE_TERMS_OF_USE_URL);
  const privacidadeUrl = legalUrl(process.env.VITE_PRIVACY_POLICY_URL);
  const habilitado = process.env.NODE_ENV !== 'production' ||
    (process.env.ENABLE_PUBLIC_ARENA_SIGNUP === 'true' && termosUrl !== null && privacidadeUrl !== null);

  return { habilitado, termos_url: termosUrl, privacidade_url: privacidadeUrl };
}

module.exports = { publicArenaSignup };
