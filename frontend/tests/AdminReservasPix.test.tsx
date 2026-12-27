import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AdminReservas } from '../src/screens/admin/AdminReservas';

const chargePath = '/api/pagamentos/gateway/cobranca';
const statusPath = '/api/pagamentos/gateway/status/1?gateway_ref=991';
const paymentPath = '/api/pagamentos';
const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(manual: boolean, paymentHistory?: Promise<ReturnType<typeof response>>) {
  vi.stubGlobal('React', React);
  const date = new Date();
  const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const court = { id: 1, nome: 'Quadra A', tipo: 'Areia', status: 'Ativa', hora_abertura: '08:00', hora_fechamento: '22:00', modalidades: [], preco_base: 100 };
  const reservation = {
    id: 1, cliente_id: 2, cliente_nome: 'Cliente Pix Agenda', quadra_id: 1, data_reserva: today,
    hora_inicio: '10:00', hora_fim: '14:00', valor_total: 400, valor_pago: 100,
    status: 'Confirmada', status_pagamento: 'Parcial',
  };
  const charge = Promise.withResolvers<ReturnType<typeof response>>();
  const payment = Promise.withResolvers<ReturnType<typeof response>>();
  let approved = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === chargePath && init?.method === 'POST') return charge.promise;
    if (url === paymentPath && init?.method === 'POST') return payment.promise;
    if (url === statusPath) return response({ status_pagamento: 'Parcial', transacao_status: approved ? 'Pago' : 'Pendente' });
    if (paymentHistory && url === '/api/pagamentos/reserva/1') return paymentHistory;
    if (url.includes('/grade')) return response({ quadras: [court], reservas: [reservation], bloqueios: [] });
    if (url === '/api/quadras') return response([court]);
    return response([]);
  });
  vi.stubGlobal('fetch', fetchMock);
  const { unmount } = render(<MemoryRouter><AdminReservas /></MemoryRouter>);
  return {
    fetchMock,
    unmount,
    approve: () => { approved = true; },
    issueCharge: (expiresAt?: string) => charge.resolve(response({
      gateway_ref: manual ? 'PIX_ESTATICO_1' : '991',
      qr_code: 'data:image/png;base64,AA==',
      copia_cola: 'pix-code',
      manual_confirmation: manual,
      expira_em: expiresAt,
    })),
    recordPayment: () => payment.resolve(response({ message: 'Pagamento registrado.' })),
  };
}

async function requestCharge() {
  fireEvent.click((await screen.findAllByText('Cliente Pix Agenda', { exact: true }))[0]);
  const details = within(document.querySelector('.modal-overlay.open') as HTMLElement);
  fireEvent.click(details.getByRole('button', { name: /Registrar Pagamento/i }));
  const modal = within(document.querySelector('.modal-overlay.open') as HTMLElement);
  const amount = modal.getByLabelText('Valor a pagar *');
  expect(amount).toHaveValue('300,00');
  fireEvent.change(modal.getByLabelText('Método de pagamento *'), { target: { value: 'Pix Online (Gateway)' } });
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar Pagamento' }));
  return amount;
}

it('consulta a referência do Pix de R$ 300 na Agenda e aguarda a baixa da cobrança corrente', async () => {
  const { fetchMock, issueCharge, approve } = setup(false);
  await requestCharge();
  expect(fetchMock.mock.calls.find(([url]) => url === chargePath)?.[1]?.body)
    .toBe(JSON.stringify({ reserva_id: 1, metodo: 'Pix', valor: 300 }));
  issueCharge();

  await screen.findByAltText('QR Code Pix');
  expect(within(document.querySelector('.modal-overlay.open') as HTMLElement).getByText(/^R\$\s*300,00$/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirmar no Caixa' })).toBeNull();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === statusPath)).toBe(true));
  expect(screen.getByAltText('QR Code Pix')).toBeInTheDocument();
  approve();
  await screen.findByText('Pagamento Pix confirmado no caixa!', {}, { timeout: 4500 });
  expect(screen.queryByAltText('QR Code Pix')).toBeNull();
});

it('registra uma vez o Pix por chave no valor da cobrança após a conferência', async () => {
  const { fetchMock, issueCharge, recordPayment } = setup(true);
  const amount = await requestCharge();
  // A requisição em trânsito já capturou o valor enviado à cobrança.
  fireEvent.change(amount, { target: { value: '25000' } });
  issueCharge();

  await screen.findByAltText('QR Code Pix');
  expect(within(document.querySelector('.modal-overlay.open') as HTMLElement).getByText(/^R\$\s*300,00$/)).toBeInTheDocument();
  expect(screen.getByText(/Confira o recebimento no banco/)).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/gateway/status/'))).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => url === paymentPath)).toBe(false);

  const confirm = screen.getByRole('button', { name: 'Confirmar no Caixa' });
  act(() => {
    confirm.click();
    confirm.click();
  });
  expect(confirm).toBeDisabled();
  const payments = fetchMock.mock.calls.filter(([url]) => url === paymentPath);
  expect(payments).toHaveLength(1);
  expect(JSON.parse(String(payments[0][1]?.body))).toEqual({ reserva_id: 1, valor: 300, metodo: 'Pix' });
  recordPayment();
  await screen.findByText('Pagamento confirmado manualmente com sucesso!');
  expect(screen.queryByAltText('QR Code Pix')).toBeNull();
});

it('mantém a cobrança atual quando a área de transferência recusa o Pix', async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const { fetchMock, issueCharge } = setup(true);
    await requestCharge();
    issueCharge();
    const copy = await screen.findByRole('button', { name: 'Copiar', exact: true });
    fireEvent.click(copy);
    await screen.findByText(/Não foi possível copiar o código Pix/);
    expect(screen.getByDisplayValue('pix-code')).toBeInTheDocument();
    expect(screen.queryByText(/Chave Pix copiada/)).toBeNull();
    fireEvent.click(copy);
    await screen.findByText(/Chave Pix copiada/);
    expect(writeText).toHaveBeenLastCalledWith('pix-code');
    expect(fetchMock.mock.calls.filter(([url]) => url === chargePath)).toHaveLength(1);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('cancela a consulta de pagamentos pendente ao sair da Agenda', async () => {
  const history = Promise.withResolvers<ReturnType<typeof response>>();
  const { fetchMock, unmount } = setup(true, history.promise);
  fireEvent.click((await screen.findAllByText('Cliente Pix Agenda', { exact: true }))[0]);
  const historyRequest = () => fetchMock.mock.calls.find(([url]) => url === '/api/pagamentos/reserva/1');
  await waitFor(() => expect(historyRequest()?.[1]?.signal?.aborted).toBe(false));
  unmount();
  expect(historyRequest()?.[1]?.signal?.aborted).toBe(true);
  history.resolve(response([{ valor: 12300 }]));
});

it('retira o código da Agenda quando a cobrança vence com o modal aberto', async () => {
  const { issueCharge } = setup(false);
  await requestCharge();
  vi.useFakeTimers();
  await act(async () => { issueCharge(new Date(Date.now() + 1000).toISOString()); });

  expect(screen.getByAltText('QR Code Pix')).toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText(/Este QR expirou/)).toBeInTheDocument();
  expect(screen.queryByAltText('QR Code Pix')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copiar' })).toBeNull();
});
