import { PasswordRecoveryLayout } from '../../components/PasswordRecoveryLayout';
import { errorMessage } from '../../utils/errorMessage';
import { apiFetch as fetch } from '../../utils/apiFetch';
import { useState } from 'react';

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;

    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });

      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Erro ao processar solicitação.');

      setSubmitted(true);
    } catch (err) {
      setErrorMsg(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <PasswordRecoveryLayout loginPath="/login" success={submitted ? {
      title: "E-mail enviado!",
      message: "Se houver uma conta associada a este e-mail, você receberá um link para redefinir sua senha em instantes.",
      linkLabel: "Voltar para o login",
    } : undefined}>
      <h1 className="login-title">Recuperar senha</h1>
      {errorMsg && (
        <div style={{ color: 'red', fontSize: '14px', marginBottom: '15px', backgroundColor: '#FFF5F5', border: '1px solid #FEB2B2', padding: '10px', borderRadius: '5px', textAlign: 'center' }}>
          {errorMsg}
        </div>
      )}

      <form id="recover-form" onSubmit={handleSubmit} noValidate>
        <div className="form-group">
          <label htmlFor="email">E-mail cadastrado</label>
          <input
            type="email"
            id="email"
            name="email"
            placeholder="seu@email.com"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        <button
          type="submit"
          className="btn-primary btn-full"
          id="btn-recover"
          style={{ marginTop: 'var(--s-4)' }}
          disabled={loading}
        >
          {loading ? 'Enviando...' : 'Enviar instruções'}
        </button>
      </form>
    </PasswordRecoveryLayout>
  );
}
