# Testes E2E funcionais

Execute na raiz do repositório:

```powershell
npm.cmd run test:e2e
```

A suíte usa Playwright com Edge invisível no Windows. Em outros ambientes,
é necessário ter o Chromium do Playwright instalado. A variável
`SECURITY_BROWSER_CHANNEL` permite selecionar outro canal instalado.
O comando da raiz reúne as jornadas funcionais, do Admin Master e de segurança de navegador. [Central de testes](../../tests/README.md)

Os dois portais são servidos pelo Vite em portas locais aleatórias, com a API
Express real e SQLite em memória. O teste não abre o banco de desenvolvimento,
não carrega `.env` e bloqueia tráfego externo do navegador. E-mails são
substituídos por uma implementação de teste. A confirmação de Pix usa respostas
simuladas do provedor, passando pelo webhook assinado e pelo processamento real
da aplicação; nenhum dinheiro é movimentado.

## Cenários

- Gestor: rejeição de senha incorreta, login pela tela, clientes da própria
  arena e logout com rejeição da credencial anterior.
- Atleta: login pela tela, escolha de data e horário, checkout de R$ 100,
  geração de Pix e correspondência com os 10.000 centavos no banco.
- Bloqueio de consulta da compra por outro navegador sem autenticação.
- Desistência com cobrança pendente no provedor: mantém a reserva retida para
  conciliação, sem criar crédito de pagamento.
- Visitante: faz o checkout sem conta e recebe acesso restrito à própria compra.
- Pix aprovado: webhook assinado, atualização da tela e da disponibilidade,
  comprovante em **Minhas Reservas** e crédito único com entrega duplicada.
- Estorno: cancelamento da reserva paga, devolução simulada e reabertura do horário.
- Master: criação e edição da arena, baixa manual, comunicados, reenvio de
  convite, ativação do responsável e login pelo link recebido.
- Cadastro comercial: checkout fechado, cadastro com trial e cadastro com
  fatura inicial, incluindo encaminhamento direto para a regularização.
- Segurança de navegador já existente: conteúdo de cliente renderizado como
  texto, cookie HttpOnly, exigência de CSRF e bloqueio de upload ativo.

## Jornada do link da arena com os builds reais

O ensaio abre a Agenda como gestor, copia o link da arena e abre esse mesmo endereço em uma sessão separada de atleta. Depois da reserva e do webhook assinado, confere o comprovante do atleta, um único crédito e o pagamento confirmado na Agenda. A aplicação usa SQLite em memória e respostas simuladas do provedor.

Para repetir com o painel e o portal servidos pelo Express na mesma origem local, compile primeiro os dois frontends e execute o cenário com `ARENIX_E2E_BUILDS=1`.

```powershell
npm.cmd run build --prefix frontend
npm.cmd run build --prefix "tela cliente" -- --base=/athlete/
$env:ARENIX_E2E_BUILDS = '1'
npm.cmd run test --prefix backend -- tests/functional_e2e.test.js -t 'vai do link compartilhado'
Remove-Item Env:ARENIX_E2E_BUILDS
```

## Limites e lacunas

Esta cobertura não representa todas as funcionalidades do sistema. Google real,
e-mail real, Mercado Pago real, outros navegadores e topologia de produção
continuam exigindo validação específica.

O ensaio pós-build verifica as rotas e os ativos do painel e do portal na mesma origem Node. A execução padrão dos testes de navegador usa Vite e banco isolado. A topologia Nginx ou Render publicada continua a ser verificada no destino. [Matriz e limites](../../tests/README.md)

## Correção encontrada pela suíte

O checkout público convertia o total em centavos para reais antes de chamar
`criarCobrancaPix`, cujo contrato recebe centavos. Isso produzia uma cobrança
de R$ 1 para uma reserva de R$ 100. A chamada agora passa o total original
em centavos, mantendo a resposta HTTP em reais. O cenário de provedor simulado
verifica o valor enviado ao Mercado Pago e o crédito registrado no banco.
