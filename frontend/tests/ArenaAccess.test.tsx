import { render, screen } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import App from '../src/App';

test('orienta o recepcionista de arena suspensa a procurar a administração sem abrir a assinatura', async () => {
  window.history.replaceState({}, '', '/admin/dashboard');
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    autenticado: true,
    usuario: { id: 7, tenant_id: 1, perfil: 'Recepcionista', arena_status: 0 },
  }));
  vi.stubGlobal('fetch', fetchMock);

  render(<BrowserRouter><App /></BrowserRouter>);

  expect(await screen.findByRole('heading', { name: 'Acesso Suspenso' })).toBeInTheDocument();
  expect(screen.getByText('Peça à administração da arena para regularizar o acesso.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /regularizar/i })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Voltar para o Login' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/admin/dashboard');
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({ credentials: 'same-origin' }));
});
