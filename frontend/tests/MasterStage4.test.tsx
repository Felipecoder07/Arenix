import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MasterComunicacao } from '../src/screens/MasterComunicacao';
import { MasterUsuarios } from '../src/screens/MasterUsuarios';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('mantém o histórico do usuário atual quando chega uma resposta de outra arena', async () => {
  const old = Promise.withResolvers<{ ok: boolean; json: () => Promise<unknown> }>();
  const users = [
    { id: 1, nome: 'Gestor A', email: 'a@example.test', role: 'Administrador', ativo: 1, arenaId: 1, arenaName: 'Arena A' },
    { id: 2, nome: 'Gestor B', email: 'b@example.test', role: 'Administrador', ativo: 1, arenaId: 2, arenaName: 'Arena B' },
  ];
  const result = (body: unknown) => ({ ok: true, json: async () => body });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/1/acessos')) return old.promise;
    if (url.endsWith('/2/acessos')) return result([{ evento: 'Acesso Arena B', criado_em: '2026-12-17T12:00:00Z' }]);
    return result(url.endsWith('/usuarios') ? users : []);
  }));
  render(<MasterUsuarios />);
  const open = async (email: string) => {
    const row = (await screen.findByText(email)).closest('tr');
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole('button', { name: 'Consultar acessos' }));
  };
  await open('a@example.test');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Fechar' }));
  await open('b@example.test');
  await screen.findByText('Acesso Arena B');
  expect(screen.getByRole('dialog', { name: 'Últimos acessos', description: 'b@example.test' })).toBeInTheDocument();
  await act(async () => {
    old.resolve(result([{ evento: 'Acesso Arena A', criado_em: '2026-12-17T12:00:00Z' }]));
  });
  expect(screen.getByText('Acesso Arena B')).toBeInTheDocument();
  expect(screen.queryByText('Acesso Arena A')).toBeNull();
});

test('agendar exige horário futuro e transmite o instante com fuso', async () => {
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch',vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method==='POST') {
      writes.push(JSON.parse(String(init.body)));
      return {ok:true,json:async()=>({agendado:true})};
    }
    return {ok:true,json:async()=>[]};
  }));
  render(<MasterComunicacao />);
  fireEvent.change(await screen.findByLabelText('Quando enviar'),{target:{value:'later'}});
  fireEvent.change(screen.getByPlaceholderText('Escreva o comunicado que todas as arenas receberão...'),{target:{value:'Agendado'}});
  fireEvent.click(screen.getByRole('button',{name:'Agendar envio'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('data e hora futuras');
  expect(writes).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Data e hora do envio (horário local)'),{target:{value:'2099-03-10T14:30'}});
  fireEvent.click(screen.getByRole('button',{name:'Agendar envio'}));
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0].scheduledAt).toBe(new Date('2099-03-10T14:30').toISOString());
  expect(await screen.findByText('Comunicado agendado.')).toBeInTheDocument();
});

test('recuperação promete link por e-mail, sem senha padrão ou temporária',async () => {
  vi.stubGlobal('fetch',vi.fn(async (input: RequestInfo | URL) => ({ok:true,json:async()=>String(input).endsWith('/usuarios')
    ? [{id:1,nome:'Gestor',email:'gestor@example.test',role:'Administrador',ativo:1,arenaId:1,arenaName:'Arena'}] : []})));
  render(<MasterUsuarios />);
  fireEvent.click(await screen.findByTitle('Resetar senha'));
  expect(screen.getByText(/Um link individual será enviado/)).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Enviar link por e-mail'})).toBeInTheDocument();
  expect(screen.queryByText(/arena123|Gerar senha temporária/)).not.toBeInTheDocument();
});
