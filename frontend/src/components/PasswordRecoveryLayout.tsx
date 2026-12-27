import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

interface PasswordRecoveryLayoutProps {
  loginPath: string;
  children: ReactNode;
  success?: { title: string; message: string; linkLabel: string };
}

export function PasswordRecoveryLayout({ loginPath, children, success }: Readonly<PasswordRecoveryLayoutProps>) {
  return (
    <div className="login-page">
      <div className="login-box">
        <div className="login-logo">
          <div className="brand-icon">CM</div>
          <span className="brand-name">CourtManager</span>
        </div>
        {success ? (
          <div className="login-card shadow-lg" id="success-card" style={{ display: 'block', textAlign: 'center' }}>
            <div
              style={{
                width: '48px', height: '48px', background: 'var(--charcoal-04)', color: 'var(--charcoal)',
                borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: '20px',
                margin: '0 auto var(--s-4)',
              }}
            >
              ✓
            </div>
            <h1 className="login-title">{success.title}</h1>
            <p className="login-sub" style={{ marginBottom: 'var(--s-6)' }}>{success.message}</p>
            <Link to={loginPath} className="btn-ghost btn-full"
              style={{ textDecoration: 'none', display: 'inline-flex', justifyContent: 'center' }}>
              {success.linkLabel}
            </Link>
          </div>
        ) : (
          <div className="login-card shadow-lg" id="form-card">
            {children}
            <div style={{ textAlign: 'center', marginTop: 'var(--s-5)' }}>
              <Link to={loginPath} style={{ fontSize: '14px', color: 'var(--charcoal)', textDecoration: 'none', fontWeight: 500 }}>
                &larr; Voltar para o login
              </Link>
            </div>
          </div>
        )}
        <p className="login-footer-text">CourtManager &copy; 2026 — Gestão de arenas esportivas</p>
      </div>
    </div>
  );
}
