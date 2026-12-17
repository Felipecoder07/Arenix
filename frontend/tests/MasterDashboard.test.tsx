import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MasterDashboard } from '../src/screens/MasterDashboard';

vi.mock('../src/components/MasterArenasChart', () => ({ MasterArenasChart: () => null }));

const metrics = {
  data_faturamento: '2030-01-10',
  totalQuadras: 0,
  totalClientes: 0,
  totalReceitaSaaS: 0,
  mrrVariacao: null,
  churnRate: null,
  recebimentosMes: 0,
  recebimentosMesAnterior: 0,
  saldoVencido: 0,
  reservasHoje: 0,
  reservasSemana: 0,
  reservasMes: 0,
  reservasVariacao: null,
  growthChart: [],
};

test('Dashboard diferencia métricas indisponíveis de valores zero e repete apenas a consulta com falha', async () => {
  let resolveMetrics!: (response: Response) => void;
  const pendingMetrics = new Promise<Response>(resolve => { resolveMetrics = resolve; });
  const loadMetrics = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ erro: 'Falha no cálculo' }))
    .mockReturnValueOnce(pendingMetrics);
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case '/api/saas/metrics': return loadMetrics();
      case '/api/saas/arenas': return Response.json([{ id: 1, status: 1, faturas_atrasadas: 0 }]);
      case '/api/saas/faturas': return Response.json([]);
      default: throw new Error(`Requisição inesperada: ${String(input)}`);
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MasterDashboard onNavigate={vi.fn()} />);

  const revenue = within(screen.getByRole('region', { name: 'Receita recorrente' }));
  expect(await revenue.findByRole('alert')).toHaveTextContent('Não foi possível carregar as métricas.');
  expect(await screen.findByText('arenas conectadas à plataforma')).toBeInTheDocument();
  expect(screen.getByText('Nenhuma fatura disponível para detalhar.')).toBeInTheDocument();
  expect(screen.getByText('Indicadores de reservas indisponíveis.')).toBeInTheDocument();
  expect(revenue.queryByText('Recebido no mês')).not.toBeInTheDocument();

  fireEvent.click(revenue.getByRole('button', { name: 'Tentar novamente: métricas' }));
  expect(revenue.getByRole('status')).toHaveTextContent('Carregando métricas…');
  expect(screen.getByText('arenas conectadas à plataforma')).toBeInTheDocument();
  resolveMetrics(Response.json(metrics));

  expect(await revenue.findByText('Recebido no mês')).toBeInTheDocument();
  expect(revenue.getAllByText(/^R\$\s*0,00$/)).toHaveLength(3);
  expect(revenue.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('Indicadores de reservas indisponíveis.')).not.toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/saas/metrics', '/api/saas/arenas', '/api/saas/faturas', '/api/saas/metrics',
  ]);
});

test('Dashboard mantém o radar pelas faturas durante falha das arenas e distingue uma lista realmente vazia', async () => {
  const loadArenas = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json([]));
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case '/api/saas/metrics': return Response.json(metrics);
      case '/api/saas/arenas': return loadArenas();
      case '/api/saas/faturas':
        return Response.json([{ id: 9, tenant_id: 3, arena_nome: 'Arena Horizonte', plano_nome: 'Pro',
          valor: 100, status: 'Atrasada', data_vencimento: '2030-01-05' }]);
      default: throw new Error(`Requisição inesperada: ${String(input)}`);
    }
  });
  const onNavigate = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<MasterDashboard onNavigate={onNavigate} />);

  const network = within(screen.getByRole('region', { name: 'Panorama da rede' }));
  expect(await network.findByRole('alert')).toHaveTextContent('Não foi possível carregar as arenas.');
  expect(network.queryByText('Nenhuma arena cadastrada.')).not.toBeInTheDocument();
  const row = await screen.findByRole('button', { name: /Arena Horizonte/ });
  expect(row).toHaveTextContent('5 dias');
  expect(screen.getByText('Radar calculado a partir das faturas disponíveis.')).toBeInTheDocument();
  fireEvent.click(row);
  expect(onNavigate).toHaveBeenCalledWith('arena-detalhe?id=3');

  fireEvent.click(network.getByRole('button', { name: 'Tentar novamente: arenas' }));
  expect(await network.findByText('Nenhuma arena cadastrada.')).toBeInTheDocument();
  expect(screen.getByText('Nenhuma arena inadimplente.')).toBeInTheDocument();
  expect(screen.queryByText('Radar calculado a partir das faturas disponíveis.')).not.toBeInTheDocument();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/saas/metrics', '/api/saas/arenas', '/api/saas/faturas', '/api/saas/arenas',
  ]);
});
