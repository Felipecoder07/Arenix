import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { ForgotPassword } from '../src/screens/public/ForgotPassword';
import { ResetPassword } from '../src/screens/public/ResetPassword';

afterEach(() => vi.unstubAllGlobals());

test('solicita recuperação sem mudar o destino de volta para o login', async () => {
  const send = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ email: 'gestor@example.test' });
    return Response.json({});
  });
  vi.stubGlobal('fetch', send);
  render(<MemoryRouter><ForgotPassword /></MemoryRouter>);
  expect(screen.getByRole('link', { name: /Voltar para o login/ })).toHaveAttribute('href', '/login');
  fireEvent.change(screen.getByLabelText('E-mail cadastrado'), { target: { value: 'gestor@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar instruções' }));
  await screen.findByRole('heading', { name: 'E-mail enviado!' });
  expect(send.mock.calls[0][0]).toBe('/api/auth/forgot-password');
  expect(screen.getByRole('link', { name: 'Voltar para o login' })).toHaveAttribute('href', '/login');
});

test('preserva validação e retorno ao Master na redefinição de senha', async () => {
  const send = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ token: 'fixture', novaSenha: 'SenhaTeste#91' });
    return Response.json({});
  });
  vi.stubGlobal('fetch', send);
  render(<MemoryRouter initialEntries={['/redefinir-senha?token=fixture&master=1']}><ResetPassword /></MemoryRouter>);
  expect(screen.getByRole('link', { name: /Voltar para o login/ })).toHaveAttribute('href', '/master-login');
  fireEvent.change(screen.getByLabelText('Nova senha', { exact: true }), { target: { value: 'SenhaTeste#91' } });
  fireEvent.change(screen.getByLabelText('Confirmar nova senha', { exact: true }), { target: { value: 'OutraSenha#91' } });
  fireEvent.click(screen.getByRole('button', { name: 'Alterar Senha' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('As senhas digitadas não coincidem.');
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Confirmar nova senha', { exact: true }), { target: { value: 'SenhaTeste#91' } });
  fireEvent.click(screen.getByRole('button', { name: 'Alterar Senha' }));
  await screen.findByRole('heading', { name: 'Senha alterada!' });
  expect(send.mock.calls[0][0]).toBe('/api/auth/reset-password');
  expect(screen.getByRole('link', { name: 'Ir para o login' })).toHaveAttribute('href', '/master-login');
});
