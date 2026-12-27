import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PixRecovery } from './PixRecovery';

const api = vi.hoisted(() => vi.fn());
vi.mock('../utils/apiFetch', () => ({ apiFetch: api }));
afterEach(() => { cleanup(); api.mockReset(); });
const mount = () => render(<PixRecovery recovery={{ url: '/existing-pix', issue: { error: 'Em verificação', reference: 'safe-reference' } }} onClose={() => {}} />);
const result = (body: unknown) => ({ ok: true, json: async () => body });

it('reports clipboard failure and keeps the same recovered Pix available', async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    api.mockResolvedValueOnce(result({ copia_cola: 'existing-code' }));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Consultar pagamento' }));
    const copy = await screen.findByRole('button', { name: 'Copiar Pix' });
    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith('existing-code');
    fireEvent.click(copy);
    await screen.findByText('Não foi possível copiar o código.');
    expect(copy).toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('removes the recovered code after a definitive refusal with an unreadable response', async () => {
  api.mockResolvedValueOnce(result({ copia_cola: 'existing-code' }));
  mount();
  const consult = () => fireEvent.click(screen.getByRole('button', { name: 'Consultar pagamento' }));
  consult();
  await screen.findByRole('button', { name: 'Copiar Pix' });

  api.mockResolvedValueOnce({ status: 403, ok: false, json: async () => { throw new SyntaxError('Invalid JSON'); } });
  consult();
  await screen.findByText('Não foi possível consultar. Tente consultar novamente.');
  expect(screen.queryByRole('button', { name: 'Copiar Pix' })).toBeNull();
});

it('queries the existing payment only after an explicit click and preserves QR during a transient failure', async () => {
  mount();
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValueOnce(result({ pix: { copia_cola: 'code', qr_code: 'data:image/png;base64,AA==', expira_em: '2099-01-01' } }));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByAltText('QR Code Pix recuperado');
  expect(api).toHaveBeenCalledWith('/existing-pix');
  api.mockRejectedValueOnce(new Error('Falha temporária'));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText('Falha temporária');
  expect(screen.getByAltText('QR Code Pix recuperado')).toBeTruthy();
  api.mockResolvedValueOnce(result({ status_pagamento: 'Pago' }));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText(/Pagamento confirmado/);
  expect(screen.queryByAltText('QR Code Pix recuperado')).toBeNull();
});

it('does not offer an expired QR for copying', async () => {
  api.mockResolvedValueOnce(result({ pix: { copia_cola: 'code', expira_em: '2000-01-01' } }));
  mount();
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText(/Este QR expirou/);
  expect(screen.queryByText('Copiar Pix')).toBeNull();
});

it('removes a recovered QR when the next consultation requires review', async () => {
  mount();
  api.mockResolvedValueOnce(result({ pix: { copia_cola: 'code', qr_code: 'data:image/png;base64,AA==' } }));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByAltText('QR Code Pix recuperado');

  api.mockResolvedValueOnce(result({ payment_pending_review: true, pix: null }));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText(/A cobrança continua em verificação/);
  expect(screen.queryByAltText('QR Code Pix recuperado')).toBeNull();
  expect(screen.queryByText('Copiar Pix')).toBeNull();
});

it('removes a recovered QR after the reservation is cancelled', async () => {
  mount();
  api.mockResolvedValueOnce(result({ copia_cola: 'code' }));
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText('Copiar Pix');

  api.mockResolvedValueOnce({ status: 400, ok: false, json: async () => ({ error: 'Reserva cancelada.' }) });
  fireEvent.click(screen.getByText('Consultar pagamento'));
  await screen.findByText('Reserva cancelada.');
  expect(screen.queryByText('Copiar Pix')).toBeNull();
});

it('blocks concurrent queries and handles definitive refusal', async () => {
  let complete!: (value: unknown) => void;
  api.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  mount();
  fireEvent.click(screen.getByText('Consultar pagamento'));
  fireEvent.click(screen.getByText('Consultando…'));
  expect(api).toHaveBeenCalledTimes(1);
  complete(result({ payment_state: 'failed' }));
  await waitFor(() => expect(screen.getByText(/Esta cobrança foi encerrada/)).toBeTruthy());
});

