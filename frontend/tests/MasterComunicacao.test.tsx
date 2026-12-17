import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MasterComunicacao } from '../src/screens/MasterComunicacao';
import type { Announcement } from '../src/types/api';

const historyUrl = '/api/saas/comunicados?historico=1';
const announcement: Announcement = {
  id: 6,
  message: 'Calendário de eventos',
  audience: 'all',
  audienceLabel: 'Toda a rede',
  channel: 'email',
  createdAt: '2026-01-09T12:00:00Z',
  ativo: 1,
};

test('recupera o histórico de comunicados após falha e mantém cancelados e expirados visíveis', async () => {
  const loadHistory = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json([
      { ...announcement, ativo: 0, message: 'Aviso cancelado' },
      { ...announcement, id: 7, channel: 'alerta', message: 'Alerta antigo', expiresAt: '2026-01-10T12:00:00Z' },
    ]));
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case '/api/saas/arenas': return Response.json([]);
      case '/api/saas/comunicados': return Response.json([]);
      case historyUrl: return loadHistory();
      default: throw new Error(`Requisição inesperada: ${String(input)}`);
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MasterComunicacao />);

  fireEvent.click(await screen.findByRole('button', { name: 'Histórico de envios' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Não foi possível carregar o histórico de comunicados.');
  expect(dialog.queryByText('Nenhum comunicado disponível.')).not.toBeInTheDocument();

  fireEvent.click(dialog.getByRole('button', { name: 'Tentar novamente' }));
  const cancelled = within((await dialog.findByText('Aviso cancelado')).closest('li')!);
  expect(cancelled.getByText(/Cancelado/)).toBeInTheDocument();
  expect(cancelled.getByRole('button', { name: 'Ver entregas' })).toBeInTheDocument();
  const expired = within(dialog.getByText('Alerta antigo').closest('li')!);
  expect(expired.getByText(/Expirado/)).toBeInTheDocument();
  expect(expired.queryByRole('button', { name: 'Ver entregas' })).not.toBeInTheDocument();
  expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url === historyUrl)).toHaveLength(2);
});

test('reenvia somente a falha confirmada, preserva as tentativas e atualiza a fila após o aceite', async () => {
  const deliveriesUrl = `/api/saas/comunicados/${announcement.id}/entregas`;
  const resendUrl = `/api/saas/comunicados/${announcement.id}/reenvio`;
  const timestamp = Date.UTC(2026, 0, 9, 15);
  const failed = {
    email: 'falhou@example.test', estado: 'falhou', ultima_tentativa_em: timestamp,
    pode_reenviar: true, tentativas: [{ em: timestamp, estado: 'falhou' }],
  };
  const uncertain = {
    email: 'incerto@example.test', estado: 'incerto', ultima_tentativa_em: timestamp,
    pode_reenviar: false, tentativas: [{ em: timestamp, estado: 'incerto' }],
  };
  let finishResend!: (response: Response) => void;
  const resend = new Promise<Response>(resolve => { finishResend = resolve; });
  const loadDeliveries = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ entregas: [failed, uncertain] }))
    .mockResolvedValueOnce(Response.json({ entregas: [{ ...failed, estado: 'pendente', pode_reenviar: false }, uncertain] }));
  const fetch = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    switch (String(input)) {
      case '/api/saas/arenas': return Response.json([]);
      case '/api/saas/comunicados': return Response.json([]);
      case historyUrl: return Response.json([announcement]);
      case deliveriesUrl: return loadDeliveries();
      case resendUrl:
        if (options?.method === 'POST') return resend;
    }
    throw new Error(`Requisição inesperada: ${options?.method ?? 'GET'} ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetch);
  render(<MasterComunicacao />);

  fireEvent.click(await screen.findByRole('button', { name: 'Histórico de envios' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Ver entregas' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('heading', { name: 'Entregas do comunicado' })).toBeInTheDocument();
  const failure = within((await dialog.findByText(failed.email)).closest('li')!);
  const unconfirmed = within(dialog.getByText(uncertain.email).closest('li')!);
  expect(failure.getByText(/^Falha confirmada/)).toBeInTheDocument();
  expect(unconfirmed.getByText(/^Envio sem confirmação/)).toBeInTheDocument();
  expect(unconfirmed.queryByRole('button', { name: 'Reenviar falha' })).not.toBeInTheDocument();

  fireEvent.click(failure.getByRole('button', { name: 'Reenviar falha' }));
  const resending = failure.getByRole('button', { name: 'Solicitando…' });
  expect(resending).toBeDisabled();
  expect(dialog.getByRole('button', { name: 'Atualizar entregas' })).toBeDisabled();
  fireEvent.click(resending);
  finishResend(Response.json({ message: 'Reenvio colocado na fila.' }, { status: 202 }));

  expect(await failure.findByText(/^Aguardando envio/)).toBeInTheDocument();
  expect(dialog.getByRole('status')).toHaveTextContent('Reenvio colocado na fila.');
  expect(failure.queryByRole('button', { name: 'Reenviar falha' })).not.toBeInTheDocument();
  const summary = failure.getByText('Histórico de tentativas');
  fireEvent.click(summary);
  const attempts = summary.closest('details')!;
  expect(attempts).toHaveAttribute('open');
  expect(within(attempts).getByText(/Falha confirmada$/)).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([url, options]) => [url, options?.body]))
    .toEqual([[resendUrl, JSON.stringify({ email: failed.email })]]);
  expect(fetch.mock.calls.filter(([url]) => url === deliveriesUrl)).toHaveLength(2);

  fireEvent.click(dialog.getByRole('button', { name: 'Fechar' }));
  expect(within(screen.getByRole('dialog')).getByText(announcement.message)).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url === historyUrl)).toHaveLength(1);
});
