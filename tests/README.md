# Testes do Arenix

Este é o ponto de entrada para executar as suítes e localizar a cobertura de cada fluxo. Rode os comandos na raiz, com as dependências instaladas nos três projetos. Use `npm.cmd` no PowerShell ou `npm` em outros shells.

| Comando | O que executa |
| --- | --- |
| `npm test` | Todos os testes do backend, painel, portal e operação. |
| `npm test -- --listar` | Lista os nomes dos fluxos executáveis. |
| `npm test -- master pagamentos` | Executa os testes associados aos fluxos escolhidos. Aceita vários nomes e seleciona cada arquivo uma vez por suíte. |
| `npm run test:e2e` | Jornadas do Master, gestor e atleta, mais os testes de segurança em navegador. |
| `npm run test:operacao` | Consistência do catálogo, configuração de inicialização, backup e restauração em diretórios temporários. |
| `npm run test:deploy` | Ensaio local dos dois builds. Requer o painel compilado e o portal compilado com `--base=/athlete/`. |
| `npm run validate` | Executa as suítes completas, tipos, builds, lint, ativos públicos e ensaio pós-build. Gera relatório e logs em `artifacts/homologacao/`. |

O navegador usa Edge no Windows e Chromium instalado pelo Playwright nos demais ambientes. O comando `npm run test:e2e` na pasta `backend` também aponta para esta organização. [Configuração do navegador](../docs/qualidade/functional-e2e.md)

## Mapa dos fluxos

O [mapa funcional do Arenix](../docs/qualidade/MAPA_FLUXOS.md) detalha as jornadas por perfil, as evidências e as verificações que dependem do ambiente de destino.

| Fluxo | Comportamento verificado localmente | Evidência direta |
| --- | --- | --- |
| `cadastro` | Abertura e fechamento do cadastro comercial, links legais, seleção de plano, criação atômica, login após cadastro, convite e ativação após reenvio. | [Cadastro API](../backend/tests/public_arena_signup.test.js) · [Checkout](../frontend/tests/PublicArenaSignup.test.tsx) · [Navegador](../backend/tests/master_final_browser.test.js) |
| `master` | Cadastro e edição de arena, liberação e bloqueio, revogação de sessão, recuperação, último login, auditoria por arena, histórico e reenvio de comunicados, métricas com falha parcial e conciliação das mensalidades. | [Arenas e bloqueios](../backend/tests/master_billing_operations.test.js) · [Acessos](../backend/tests/master_stage4.test.js) · [Auditoria](../backend/tests/master_arena_audit.test.js) · [Dashboard](../frontend/tests/MasterDashboard.test.tsx) · [Comunicados](../frontend/tests/MasterComunicacao.test.tsx) · [Conciliação](../frontend/tests/MasterInvoiceReconciliation.test.tsx) |
| `gestor` | Login e logout, agenda e conflito de horários, quadras e bloqueios, clientes, relatórios, estorno e mudanças de plano. | [Jornada no navegador](../backend/tests/functional_e2e.test.js) · [Agenda](../backend/tests/reservas.test.js) · [Relatórios](../backend/tests/report_limits.test.js) · [Assinatura](../frontend/tests/SubscriptionInvoices.test.tsx) |
| `atleta` | Agenda do portal, autenticação, acesso entre arenas, reserva, checkout de visitante, Pix pendente e aprovado, comprovante em Minhas Reservas e cancelamento. | [Navegador](../backend/tests/functional_e2e.test.js) · [Identidade](../backend/tests/athlete_auth.test.js) · [Visitante](../backend/tests/guest_checkout.test.js) |
| `pagamentos` | Valor correto, recibo da reserva, baixa única, assinatura de webhook, tentativa duplicada, divergência de recebedor, inadimplência, timeout, conciliação e estorno. | [Ciclo financeiro](../backend/tests/payment_lifecycle.test.js) · [Estorno](../backend/tests/manager_refund.test.js) · [Mensalidades](../backend/tests/master_billing_operations.test.js) · [Financeiro Master](../frontend/tests/MasterInvoiceReconciliation.test.tsx) |
| `seguranca` | Autorização por perfil, isolamento entre arenas, proteção de sessão, CSRF, proxy, arquivos e rotação de segredos. | [Permissões](../backend/tests/security_block1.test.js) · [Concorrência](../backend/tests/security_concurrency.test.js) · [Navegador](../backend/tests/security_browser.test.js) |
| `navegador` | Jornadas de cadastro e convites do Master, acesso do gestor, reserva e pagamento do atleta, checkout de visitante e restrições de sessão. | [Master](../backend/tests/master_final_browser.test.js) · [Gestor e atleta](../backend/tests/functional_e2e.test.js) |
| `operacao` | Banco ausente, inválido ou parcial, configuração de proxy, inicialização, cópias concorrentes, restauração de banco, upload, segredo e login Master. O ensaio pós-build verifica as rotas e ativos compilados. | [Operação](operacao.test.cjs) · [Build servido](deploy.test.cjs) |

O [catálogo executável](suites.cjs) associa cada fluxo aos arquivos que serão executados. Os testes de unidade e integração ficam junto ao projeto que fornece seu Vitest e seu ambiente de execução. Os testes de operação e os comandos comuns ficam nesta pasta.

## Verificações ainda abertas

- Homologar Mercado Pago de reserva e mensalidade, SMTP e Google OAuth habilitado no destino. As suítes locais usam respostas controladas, contas fictícias e bancos isolados.
- Executar o checklist no serviço autorizado, incluindo DNS/TLS, disco persistente, agendamento, cópia externa, restauração de SQLite e uploads e documentos legais publicados.
- Completar a cobertura de navegador que atravessa o link compartilhado no painel, a reserva no portal e a confirmação visível na agenda do gestor sob a origem publicada. A confirmação da mensalidade do gestor e as falhas parciais do Master também têm testes de interface independentes da integração de navegador.

As evidências para liberar clientes e cobranças reais ficam no [checklist de produção](../docs/operacao/DEPLOYMENT_CHECKLIST.md).
