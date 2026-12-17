import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ArenaActivityNotifications } from '../src/components/ArenaActivityNotifications';
import { apiFetch } from '../src/utils/apiFetch';

vi.mock('../src/utils/apiFetch', () => ({ apiFetch: vi.fn() }));

it('mantém o Pix mais recente visível até o gestor fechar o aviso', async () => {
  vi.useFakeTimers();
  const respond = (cursor: number, events: object[] = []) => Response.json({ cursor, events });
  const booking = { reserva_id: 40, data_reserva: '2026-12-13', hora_inicio: '18:00', quadra_nome: 'Quadra de teste' };
  const change = vi.fn();
  vi.mocked(apiFetch).mockResolvedValueOnce(respond(0)).mockResolvedValueOnce(respond(2, [
    { ...booking, id: 1, kind: 'booking', method: null, amount_cents: null },
    { ...booking, id: 2, kind: 'payment', method: 'Pix', amount_cents: 10000 },
  ])).mockImplementation(async () => respond(2));

  const { unmount } = render(<MemoryRouter><ArenaActivityNotifications onActivity={change} /></MemoryRouter>);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('link', { name: /Pix confirmado/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /Nova reserva/ })).toBeVisible();
    expect(screen.getByLabelText('Avisos de reservas e pagamentos')).toHaveClass('bottom-4', 'right-4');
    await act(async () => { await vi.advanceTimersByTimeAsync(25000); });
    expect(screen.getByRole('link', { name: /Pix confirmado/ })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Nova reserva/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso de pix confirmado' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByRole('link', { name: /Pix confirmado/ })).not.toBeInTheDocument();
    expect(change).toHaveBeenCalledExactlyOnceWith(2);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});
