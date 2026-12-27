import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AdminPagamentos } from '../src/screens/admin/AdminPagamentos';

vi.mock('react-router-dom', () => ({ useOutletContext: () => ({}) }));
vi.mock('../src/hooks/useArenaPortal', () => ({
  useArenaPortal: () => ({ arenaName: 'Arena Pix', clientPortalUrl: 'https://example.test/arena/pix' }),
}));
const response = (body: unknown) => ({ ok: true, json: async () => body });

async function setup(manual: boolean) {
  let paid = false;
  const fetchMock = vi.fn(async (...[input]: Parameters<typeof fetch>) => {
    const url = String(input);
    if (url.includes('/gateway/status/')) return response({ status_pagamento: paid ? 'Pago' : 'Parcial', transacao_status: paid ? 'Pago' : 'Pendente' });
    if (url.endsWith('/gateway/cobranca')) return response({ gateway_ref: manual ? 'PIX_ESTATICO_1' : '991', qr_code: 'data:image/png;base64,AA==', copia_cola: 'pix-code', manual_confirmation: manual });
    if (url === '/api/pagamentos') return response({ message: 'Pagamento registrado.' });
    if (url.includes('/pagamentos/reservas?')) return response([{ id: 1, cliente_nome: 'Cliente Pix', quadra_nome: 'Quadra 1', data_reserva: '2030-01-10', hora_inicio: '10:00', hora_fim: '11:00', valor_total: 10000, total_pago: 4000, saldo_devedor: 6000, metodos: 'Pix', status_pagamento: 'Parcial' }]);
    if (url.includes('/pagamentos/resumo')) return response({});
    return response([]);
  });
  vi.stubGlobal('fetch', fetchMock);
  // A busca agendada na montagem pode substituir a linha entre localizar o botão e clicar.
  // Conclua essa atualização antes da interação, sem alterar os timers do gateway.
  vi.useFakeTimers();
  try {
    render(<AdminPagamentos />);
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
  } finally {
    vi.useRealTimers();
  }
  return { fetchMock, approve: () => { paid = true; } };
}

async function createPix() {
  // A lista é assíncrona. Aguarde a reserva e execute a ação uma única vez.
  const register = await screen.findByRole('button', { name: 'Registrar' }, { timeout: 5000 });
  fireEvent.click(register);
  expect(await screen.findByLabelText('Valor a pagar *')).toHaveValue('60,00');
  fireEvent.change(screen.getByLabelText('Método *'), { target: { value: 'Pix Online (Gateway)' } });
  fireEvent.click(screen.getByRole('button', { name: 'Salvar Pagamento' }));
  await screen.findByAltText('Pix QR Code');
}

it('confirms the portal link copy only after the clipboard succeeds and can close the menu', async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await setup(true);
    fireEvent.click(screen.getByRole('button', { name: 'Portal do Cliente' }));
    const copy = screen.getByRole('button', { name: 'Copiar link' });
    fireEvent.click(copy);
    await screen.findByText(/Não foi possível copiar o link/);
    expect(copy).toHaveAccessibleName('Copiar link');
    expect(screen.getByDisplayValue('https://example.test/arena/pix')).toBeInTheDocument();
    fireEvent.click(copy);
    await screen.findByRole('button', { name: 'Link copiado' });
    expect(writeText).toHaveBeenLastCalledWith('https://example.test/arena/pix');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar menu do Portal do Cliente' }));
    expect(screen.queryByDisplayValue('https://example.test/arena/pix')).toBeNull();
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('explains static Pix and only records it after staff confirms the bank receipt', async () => {
  const { fetchMock } = await setup(true);
  await createPix();
  expect(screen.getByText(/Pix por chave, sem confirmação automática/)).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/gateway/status/'))).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/pagamentos')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Conferi no banco: registrar recebimento' }));
  await screen.findByText('Recebimento Pix registrado após conferência.');
  const payments = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/pagamentos');
  expect(payments).toHaveLength(1);
  expect(payments[0][1]?.method).toBe('POST');
  expect(JSON.parse(String(payments[0][1]?.body))).toMatchObject({ reserva_id: 1, valor: 60, metodo: 'Pix' });
});

it('keeps the current Pix available when the Caixa cannot copy the code', async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const { fetchMock } = await setup(true);
    await createPix();
    const copy = screen.getByRole('button', { name: 'Copiar', exact: true });
    fireEvent.click(copy);
    await screen.findByText(/Não foi possível copiar o código Pix/);
    expect(screen.queryByText('Chave Pix copiada!')).toBeNull();
    expect(screen.getByDisplayValue('pix-code')).toBeInTheDocument();
    fireEvent.click(copy);
    await screen.findByText('Chave Pix copiada!');
    expect(writeText).toHaveBeenCalledWith('pix-code');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/gateway/cobranca'))).toHaveLength(1);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('keeps an existing partial payment from confirming a new Pix and closes after this charge is paid', async () => {
  const { fetchMock, approve } = await setup(false);
  await createPix();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/gateway/status/1?gateway_ref=991'))).toBe(true));
  expect(screen.getByAltText('Pix QR Code')).toBeInTheDocument();
  expect(screen.queryByText(/Pagamento parcial registrado no caixa/)).toBeNull();
  approve();
  await screen.findByText('Pagamento confirmado (Quitado) no caixa!', {}, { timeout: 6000 });
  expect(screen.queryByAltText('Pix QR Code')).toBeNull();
});
