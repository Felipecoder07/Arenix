import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MasterInvoiceReconciliation } from '../src/components/MasterInvoiceReconciliation';
import { MasterFinanceiro } from '../src/screens/MasterFinanceiro';
import type { SaaSInvoice } from '../src/types/api';

vi.mock('../src/components/MasterRevenueChart', () => ({ MasterRevenueChart: () => null }));

const invoice: SaaSInvoice = {
  id: 27,
  arena_nome: 'Arena Estação',
  plano_nome: 'Pro',
  valor: 100,
  status: 'Pendente',
  data_vencimento: '2030-01-10',
};
const reconciliationUrl = `/api/saas/faturas/${invoice.id}/conciliacao`;
const pendingDetail = {
  ...invoice,
  data_pagamento: null,
  metodo_pagamento: null,
  operador: null,
  gateway_ref: '150027',
  pode_consultar: true,
  tentativa: {
    estado: 'pending',
    estado_provedor: 'pending',
    ultima_consulta_em: null,
    proxima_consulta_em: null,
    consultas: 0,
    diagnostico: null,
  },
};

test('mantém o diálogo aberto e recupera os detalhes da fatura após erro no GET', async () => {
  const fetch = vi.fn<(input: RequestInfo | URL, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({}, { status: 500 }))
    .mockResolvedValueOnce(Response.json(pendingDetail));
  vi.stubGlobal('fetch', fetch);
  const onUpdated = vi.fn();
  render(<MasterInvoiceReconciliation invoice={invoice} onClose={vi.fn()} onUpdated={onUpdated} />);

  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Não foi possível carregar os detalhes da fatura.');
  expect(dialog.queryByRole('button', { name: 'Consultar Mercado Pago' })).not.toBeInTheDocument();

  fireEvent.click(dialog.getByRole('button', { name: 'Tentar novamente' }));
  expect(await dialog.findByText(pendingDetail.gateway_ref)).toBeInTheDocument();
  expect(dialog.getByRole('button', { name: 'Consultar Mercado Pago' })).toBeEnabled();
  expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
  expect(fetch.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
    [reconciliationUrl, 'GET'],
    [reconciliationUrl, 'GET'],
  ]);
  expect(onUpdated).not.toHaveBeenCalled();
});

test('envia uma única consulta sem emitir cobrança e mostra a divergência sem conteúdo livre do provedor', async () => {
  let finishConsultation!: (response: Response) => void;
  const consultation = new Promise<Response>(resolve => { finishConsultation = resolve; });
  const fetch = vi.fn<(input: RequestInfo | URL, options?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(pendingDetail))
    .mockReturnValueOnce(consultation);
  vi.stubGlobal('fetch', fetch);
  const onUpdated = vi.fn();
  render(<MasterInvoiceReconciliation invoice={invoice} onClose={vi.fn()} onUpdated={onUpdated} />);

  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(await dialog.findByRole('button', { name: 'Consultar Mercado Pago' }));
  const pendingButton = dialog.getByRole('button', { name: 'Consultando…' });
  const refreshButton = dialog.getByRole('button', { name: 'Atualizar detalhes' });
  expect(pendingButton).toBeDisabled();
  expect(refreshButton).toBeDisabled();
  fireEvent.click(pendingButton);
  fireEvent.click(refreshButton);
  expect(onUpdated).not.toHaveBeenCalled();

  const privateMessage = 'Dados brutos do provedor';
  finishConsultation(Response.json({
    ...pendingDetail,
    tentativa: {
      ...pendingDetail.tentativa,
      estado: 'unknown',
      ultima_consulta_em: Date.UTC(2030, 0, 9, 20),
      consultas: 1,
      diagnostico: {
        category: 'PIX_INVOICE_REFERENCE_MISMATCH',
        http_status: 409,
        cause_codes: ['2034', privateMessage],
        message: privateMessage,
      },
    },
  }));

  expect(await dialog.findByText('A referência recebida diverge da cobrança associada à fatura.')).toBeInTheDocument();
  expect(dialog.getByText('2034')).toBeInTheDocument();
  expect(dialog.queryByText(privateMessage, { exact: false })).not.toBeInTheDocument();
  expect(dialog.getByText('Situação da fatura').nextElementSibling).toHaveTextContent('Pendente');
  expect(dialog.getByRole('status')).toHaveTextContent('Uma nova consulta foi registrada.');
  expect(fetch.mock.calls.map(([url, options]) => [url, options?.method, options?.body])).toEqual([
    [reconciliationUrl, 'GET', undefined],
    [reconciliationUrl, 'POST', undefined],
  ]);
  expect(onUpdated).toHaveBeenCalledTimes(1);
});

test('mostra a baixa Pix no detalhe e recarrega a mesma fatura na lista do Financeiro', async () => {
  const paidInvoice: SaaSInvoice = {
    ...invoice,
    status: 'Paga',
    metodo_pagamento: 'Pix Online',
    data_pagamento: '2030-01-09',
  };
  let paid = false;
  const fetch = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    switch (String(input)) {
      case '/api/saas/faturas': return Response.json([paid ? paidInvoice : invoice]);
      case '/api/saas/metrics': return Response.json({ totalReceitaSaaS: 100 });
      case '/api/saas/planos': return Response.json([]);
      case '/api/saas/configuracoes':
        return Response.json({ dias_tolerancia_bloqueio: 2, data_faturamento: '2030-01-10' });
      case reconciliationUrl:
        if (options?.method === 'GET') return Response.json(pendingDetail);
        if (options?.method === 'POST') {
          paid = true;
          return Response.json({
            ...pendingDetail,
            ...paidInvoice,
            tentativa: { ...pendingDetail.tentativa, estado: 'paid', estado_provedor: 'approved', consultas: 1 },
          });
        }
    }
    throw new Error(`Requisição inesperada: ${options?.method ?? 'GET'} ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetch);
  render(<MasterFinanceiro />);

  const row = await screen.findByRole('row', { name: /Arena Estação/ });
  expect(within(row).getByText('Pendente')).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Detalhes da fatura #27' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(await dialog.findByRole('button', { name: 'Consultar Mercado Pago' }));

  expect(await dialog.findByText('Aprovado')).toBeInTheDocument();
  expect(dialog.getByText('Situação da fatura').nextElementSibling).toHaveTextContent('Paga');
  await waitFor(() => {
    const updatedRow = within(screen.getByRole('row', { name: /Arena Estação/ }));
    expect(updatedRow.getByText('Paga')).toBeInTheDocument();
    expect(updatedRow.getByText('Pago em 09/01/2030')).toBeInTheDocument();
    expect(updatedRow.queryByRole('button', { name: 'Registrar pagamento' })).not.toBeInTheDocument();
  });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/saas/faturas')).toHaveLength(2);
  expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([url]) => url)).toEqual([reconciliationUrl]);
});
