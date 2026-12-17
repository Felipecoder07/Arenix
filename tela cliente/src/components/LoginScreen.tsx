import { apiFetch as fetch } from '../utils/apiFetch';
import { useState, useEffect, useRef } from 'react';
import { Mail, Lock, Eye, EyeOff, Loader2, AlertCircle, ArrowRight, X, Phone, User, KeyRound, CheckCircle2 } from 'lucide-react';
import type { ArenaInfo } from '../types';
import { maskPhone } from '../lib/format';

import { BACKEND_URL } from '../lib/backendUrl';
const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string) || '';


interface Props {
  arena: ArenaInfo;
  slug: string;
  onAuthed: (user: { name: string; email: string; phone: string;  }) => void;
  onClose?: () => void;
  onGuestCheckout?: () => void;
  recoveryEmail?: string;
  onPasswordReset?: () => void;
}

declare global {
 interface Window { google?: { accounts?: { id?: {
 initialize: (config:{client_id:string;callback:(response:{credential:string})=>void})=>void;
 renderButton: (element: HTMLElement, options: {theme:string;size:string;text:string;shape:string;width:number})=>void;
 } } } }
}

export default function LoginScreen({ arena, slug, onAuthed, onClose, onGuestCheckout, recoveryEmail, onPasswordReset }: Readonly<Props>) {
  const googleButtonRef = useRef<HTMLDivElement>(null);
  const googleCallbackData = useRef({ onAuthed, password: '' });
  useEffect(() => {
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    };
  }, []);
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'reset'>(recoveryEmail === undefined ? 'signin' : 'forgot');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(recoveryEmail ?? '');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  googleCallbackData.current = { onAuthed, password };
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState<'google' | 'email' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || !googleButtonRef.current || !['signin', 'signup'].includes(mode)) return;
    let active = true;
    const render = () => {
      const identity = window.google?.accounts?.id;
      const container = googleButtonRef.current;
      if (!active || !identity || !container) return false;
      try {
      container.replaceChildren();
      identity.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async ({ credential }) => {
          setLoading('google');
          setError(null);
          try {
            const res = await fetch(BACKEND_URL + '/api/public/tenant/' + slug + '/google', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ credential, senha: googleCallbackData.current.password || undefined })
            });
            const data = await res.json();
            if (!res.ok) { setError(data.error || 'Falha na identidade Google.'); return; }
            googleCallbackData.current.onAuthed({ name: data.usuario.nome, email: data.usuario.email, phone: data.usuario.telefone || '' });
          } catch { setError('Falha de conexão com o servidor.'); }
          finally { setLoading(null); }
        }
      });
      identity.renderButton(container, { theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', width: Math.max(220, Math.floor(container.clientWidth)) });
      setError(null);
      return true;
      } catch {
        setError('Não foi possível iniciar o login do Google. Confira o Client ID e a origem autorizada.');
        return false;
      }
    };
    if (render()) return () => { active = false; };
    const timer = window.setInterval(() => { if (render()) window.clearInterval(timer); }, 250);
    const timeout = window.setTimeout(() => {
      window.clearInterval(timer);
      if (active && !window.google?.accounts?.id) setError('Não foi possível carregar o login do Google. Verifique a conexão e tente novamente.');
    }, 10000);
    return () => { active = false; window.clearInterval(timer); window.clearTimeout(timeout); };
  }, [slug, mode]);

  const openResetForm = () => {
    setCode('');
    setNewPassword('');
    setMode('reset');
  };

  const handleForgotSubmit = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/public/tenant/${slug}/esqueci-senha`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() })
      });
      const data = await res.json();
      if (res.ok) {
        setSuccessMsg(data.message || 'Código enviado com sucesso! Verifique seu e-mail.');
        openResetForm();
      } else {
        setError(data.error || 'Erro ao solicitar código de recuperação.');
      }
    } catch {
      setError('Falha de conexão com o servidor.');
    } finally {
      setLoading(null);
    }
  };

  const handleResetSubmit = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/public/tenant/${slug}/redefinir-senha`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), codigo: code.trim(), nova_senha: newPassword })
      });
      const data = await res.json();
      if (res.ok) {
        onPasswordReset?.();
        setSuccessMsg('Senha redefinida com sucesso! Você já pode entrar com sua nova senha.');
        setMode('signin');
        setPassword('');
        setCode('');
        setNewPassword('');
      } else {
        setError(data.error || 'Código inválido ou erro ao redefinir a senha.');
      }
    } catch {
      setError('Falha de conexão com o servidor.');
    } finally {
      setLoading(null);
    }
  };

  const handleAuthSubmit = async () => {
    const isSignup = mode === 'signup';
    const endpoint = isSignup
      ? `${BACKEND_URL}/api/public/tenant/${slug}/cadastro`
      : `${BACKEND_URL}/api/public/tenant/${slug}/login`;

    const bodyData = isSignup
      ? { nome: name.trim(), email: email.trim(), senha: password, telefone: phone.trim() }
      : { email: email.trim(), senha: password };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyData)
      });
      const data = await res.json();
      if (res.ok && data.usuario) {
        onAuthed({
          name: data.usuario.nome,
          email: data.usuario.email,
          phone: data.usuario.telefone || phone
        });
      } else {
        setError(data.error || 'Erro ao realizar operação. Tente novamente.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'erro de rede';
      setError(`Falha de conexão (${msg}). Verifique o servidor.`);
    } finally {
      setLoading(null);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setLoading('email');

    if (mode === 'forgot') {
      return handleForgotSubmit();
    }
    if (mode === 'reset') {
      return handleResetSubmit();
    }
    return handleAuthSubmit();
  };


  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-charcoal/60 backdrop-blur-sm animate-fadeIn">
      <div className="relative w-full max-w-md bg-cream rounded-3xl overflow-hidden shadow-sheet flex flex-col max-h-[90vh]">
        {/* Banner com a capa real da arena */}
        <div className="relative h-36 w-full overflow-hidden shrink-0">
          <img src={arena.cover} alt={arena.name} className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-b from-charcoal/30 to-charcoal/80" />

          {onClose && (
            <button
              onClick={onClose}
              className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/40 text-white flex items-center justify-center backdrop-blur-sm active:scale-95 transition"
            >
              <X size={18} />
            </button>
          )}

          <div className="absolute bottom-3 left-4 text-white">
            <span className="text-[10px] font-bold uppercase tracking-widest text-amber-400 bg-black/40 px-2 py-0.5 rounded-full">
              Reserva de Quadra
            </span>
            <h1 className="text-lg font-bold tracking-tight mt-0.5">{arena.name}</h1>
          </div>
        </div>

        <div className="p-5 overflow-y-auto flex-1 flex flex-col">
          <h2 className="text-xl font-bold text-charcoal mb-1">
            {mode === 'signin' && 'Identifique-se para agendar'}
            {mode === 'signup' && 'Criar conta de atleta'}
            {mode === 'forgot' && 'Recuperar sua senha'}
            {mode === 'reset' && 'Redefinir nova senha'}
          </h2>
          <p className="text-xs text-muted mb-4">
            {mode === 'signin' && 'Acesse para confirmar sua reserva e pagar com Pix.'}
            {mode === 'signup' && 'Cadastre-se para garantir sua vaga na arena.'}
            {mode === 'forgot' && 'Informe o e-mail cadastrado para receber o código de verificação.'}
            {mode === 'reset' && 'Insira o código de 6 dígitos recebido e escolha sua nova senha.'}
          </p>

          {(mode === 'signin' || mode === 'signup') && (
            <>
              <div ref={googleButtonRef} className="w-full min-h-12 flex justify-center items-center" aria-label="Continuar com Google">
                {!GOOGLE_CLIENT_ID && <p className="text-xs text-red-600">Login Google indisponível. Use e-mail e senha.</p>}
              </div>

              <div className="flex items-center gap-3 my-3">
                <div className="flex-1 h-px bg-edge" />
                <span className="text-[11px] text-muted">ou com e-mail</span>
                <div className="flex-1 h-px bg-edge" />
              </div>
            </>
          )}

          {successMsg && (
            <div className="flex items-start gap-2 rounded-xl bg-available-bg/80 border border-available-border px-3 py-2.5 text-xs text-available-text mb-3 animate-fadeIn">
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleFormSubmit} className="space-y-3">
            {mode === 'signup' && (
              <>
                <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                  <User size={16} className="text-muted" />
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Seu Nome Completo"
                    className="flex-1 bg-transparent outline-none text-sm text-charcoal placeholder:text-muted/60"
                  />
                </div>

                <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                  <Phone size={16} className="text-muted" />
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(maskPhone(e.target.value))}
                    placeholder="WhatsApp (00) 900000000"
                    className="flex-1 bg-transparent outline-none text-sm text-charcoal placeholder:text-muted/60"
                  />
                </div>
              </>
            )}

            {(mode === 'signin' || mode === 'signup' || mode === 'forgot' || mode === 'reset') && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                <Mail size={16} className="text-muted" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="seu@email.com"
                  className="flex-1 bg-transparent outline-none text-sm text-charcoal placeholder:text-muted/60"
                />
              </div>
            )}

            {mode === 'reset' && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                <KeyRound size={16} className="text-muted" />
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Código de 6 dígitos"
                  className="flex-1 bg-transparent outline-none text-sm text-charcoal tracking-widest font-bold placeholder:text-muted/60 placeholder:font-normal placeholder:tracking-normal"
                />
              </div>
            )}

            {(mode === 'signin' || mode === 'signup') && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                <Lock size={16} className="text-muted" />
                <input
                  type={showPwd ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Sua Senha (mín. 8 caracteres)"
                  className="flex-1 bg-transparent outline-none text-sm text-charcoal placeholder:text-muted/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((s) => !s)}
                  className="tap -mr-2 flex items-center justify-center text-muted"
                  aria-label={showPwd ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {showPwd ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            )}

            {mode === 'reset' && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-edge bg-card px-3.5 h-12 focus-within:border-charcoal/40 transition">
                <Lock size={16} className="text-muted" />
                <input
                  type={showPwd ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nova Senha (mín. 8 caracteres)"
                  className="flex-1 bg-transparent outline-none text-sm text-charcoal placeholder:text-muted/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((s) => !s)}
                  className="tap -mr-2 flex items-center justify-center text-muted"
                >
                  {showPwd ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            )}

            {mode === 'signin' && (
              <div className="flex justify-end -mt-1 mb-2">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSuccessMsg(null);
                    setMode('forgot');
                  }}
                  className="text-xs font-semibold text-available-text hover:underline"
                >
                  Esqueceu a senha?
                </button>
              </div>
            )}

            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-xl bg-error-bg px-3 py-2 text-xs text-error-text">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={loading !== null}
              className="tap w-full flex items-center justify-center gap-2 rounded-2xl bg-available-text text-white font-bold active:scale-[0.98] transition disabled:opacity-60 h-12 text-sm"
            >
              {loading === 'email' ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <>
                  {mode === 'signin' && 'Entrar e Continuar'}
                  {mode === 'signup' && 'Criar Conta e Continuar'}
                  {mode === 'forgot' && 'Enviar Código de Recuperação'}
                  {mode === 'reset' && 'Redefinir Senha e Entrar'}
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>

          <div className="mt-4 text-center text-xs text-muted">
            {mode === 'signin' && (
              <>
              <p>
                Novo por aqui?{' '}
                <button
                  onClick={() => {
                    setMode('signup');
                    setError(null);
                    setSuccessMsg(null);
                  }}
                  className="font-semibold text-available-text underline-offset-2 active:underline"
                >
                  Criar conta grátis
                </button>
              </p>
              {onGuestCheckout && (
                <div className="mt-3 border-t border-edge pt-3">
                  <p className="text-[11px] text-muted mb-1.5">Apenas quer fazer uma reserva rápida?</p>
                  <button
                    onClick={onGuestCheckout}
                    className="font-semibold text-charcoal underline-offset-2 active:underline px-4 py-2 bg-charcoal/5 rounded-xl transition hover:bg-charcoal/10"
                  >
                    Continuar como visitante
                  </button>
                </div>
              )}
              </>
            )}

            {mode === 'signup' && (
              <p>
                Já tem uma conta?{' '}
                <button
                  onClick={() => {
                    setMode('signin');
                    setError(null);
                    setSuccessMsg(null);
                  }}
                  className="font-semibold text-available-text underline-offset-2 active:underline"
                >
                  Fazer login
                </button>
              </p>
            )}

            {mode === 'forgot' && (
              <button
                type="button"
                disabled={loading !== null}
                onClick={() => {
                  setError(null);
                  setSuccessMsg(null);
                  openResetForm();
                }}
                className="mb-2 font-semibold text-available-text hover:underline disabled:opacity-60"
              >
                Já tenho um código
              </button>
            )}
            {(mode === 'forgot' || mode === 'reset') && (
              <p>
                Lembrou da senha?{' '}
                <button
                  onClick={() => {
                    setMode('signin');
                    setError(null);
                    setSuccessMsg(null);
                  }}
                  className="font-semibold text-available-text underline-offset-2 active:underline"
                >
                  Voltar para o login
                </button>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
