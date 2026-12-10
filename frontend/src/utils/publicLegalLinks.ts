function httpsUrl(value: string | undefined) {
  try {
    const url = new URL(value || '');
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export const termsOfUseUrl = httpsUrl(import.meta.env.VITE_TERMS_OF_USE_URL);
export const privacyPolicyUrl = httpsUrl(import.meta.env.VITE_PRIVACY_POLICY_URL);
