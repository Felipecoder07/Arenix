import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { Checkout } from '../src/screens/public/Checkout';

const statusUrl = '/api/auth/cadastro-comercial';
const terms = 'https://legal.example.test/termos';
const privacy = 'https://legal.example.test/privacidade';

afterEach(() => vi.unstubAllGlobals());

const plans = [
  { id: 1, nome: 'Basic', max_quadras: 8, max_usuarios: 12, valor_mensal: 59.99, valor_anual: 49.99 },
  { id: 2, nome: 'Pro', max_quadras: 10, max_usuarios: 10, valor_mensal: 79.99, valor_anual: 69.99 },
];

function mockCheckout(checkAvailability: () => Promise<Response>, loadPlans = async () => Response.json(plans), url = '/cadastro') {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    switch (String(input)) {
      case statusUrl: return checkAvailability();
      case '/api/auth/planos': return loadPlans();
      default: throw new Error(`Requisição inesperada: ${String(input)}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);

  render(<MemoryRouter initialEntries={[url]}><Checkout /></MemoryRouter>);
  return fetchMock;
}

test('mantém o cadastro fechado enquanto consulta a disponibilidade e quando o servidor o fecha', async () => {
  let resolveStatus!: (response: Response) => void;
  const pendingAvailability = new Promise<Response>(resolve => { resolveStatus = resolve; });
  const fetchMock = mockCheckout(() => pendingAvailability);

  expect(screen.getByRole('status')).toHaveTextContent('Verificando a disponibilidade do cadastro…');
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  expect(fetchMock).toHaveBeenCalledWith(statusUrl, expect.objectContaining({ cache: 'no-store' }));

  resolveStatus(Response.json({ habilitado: false, termos_url: terms, privacidade_url: privacy }));
  expect(await screen.findByText('O cadastro de novas arenas está fechado no momento.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
});

test.each(['HTTP 503', 'resposta com URL inválida'])('recupera a disponibilidade e exibe os links retornados após %s', async failure => {
  const checkAvailability = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(failure === 'HTTP 503'
      ? Response.json({}, { status: 503 })
      : Response.json({ habilitado: true, termos_url: 'http://legal.example.test/termos', privacidade_url: privacy, trial_dias: 14 }))
    .mockResolvedValueOnce(Response.json({ habilitado: true, termos_url: terms, privacidade_url: privacy, trial_dias: 14 }));
  mockCheckout(checkAvailability);

  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível verificar a disponibilidade do cadastro.');
  expect(screen.queryByRole('button', { name: 'Criar conta e começar grátis' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

  fireEvent.click(await screen.findByRole('radio', { name: 'Basic mensal' }));
  expect(screen.getByRole('button', { name: 'Criar conta e começar grátis' })).toBeEnabled();
  expect(screen.getByPlaceholderText('Ex: Arena Beach Prime')).toBeEnabled();
  expect(screen.getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', terms);
  expect(screen.getByRole('link', { name: 'Política de Privacidade' })).toHaveAttribute('href', privacy);
  expect(checkAvailability).toHaveBeenCalledTimes(2);
});

test('preserva a oferta da URL ao carregar o catálogo e permite trocar plano e ciclo', async () => {
  let resolvePlans!: (response: Response) => void;
  const pendingPlans = new Promise<Response>(resolve => { resolvePlans = resolve; });
  mockCheckout(async () => Response.json({ habilitado: true, termos_url: terms, privacidade_url: privacy, trial_dias: 14 }), () => pendingPlans, '/cadastro?plano=1&ciclo=anual');
  expect(await screen.findByRole('button', { name: 'Criar conta e começar grátis' })).toBeDisabled();
  resolvePlans(Response.json(plans));
  await screen.findByText('Até 8 quadras — Até 12 usuários');
  expect(screen.getByRole('radio', { name: 'Basic anual' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: 'Pro mensal' }));
  expect(screen.getByRole('radio', { name: 'Pro mensal' })).toBeChecked();
  expect(screen.getByRole('radio', { name: 'Basic anual' })).not.toBeChecked();
});
