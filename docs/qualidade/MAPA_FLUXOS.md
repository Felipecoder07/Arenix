# Mapa de fluxos do Arenix

Versão de referência `6471324`, na branch `simulacao-final`, em 11/12/2026. O inventário reúne o site público, o portal do atleta, o painel da arena, o Admin Master e a operação do serviço. Foram identificadas 140 operações nos 15 grupos de rotas Express e a rota de saúde. O mapa agrupa operações que o usuário executa na mesma jornada.

**Evidências usadas**

- **Navegador** indica uma jornada executada no Edge com a aplicação e o SQLite de teste.
- **Automação** indica verificações na API, nos componentes ou nas rotinas de serviço citadas na linha.
- **Sandbox** indica um ensaio com o ambiente de teste do provedor, incluindo entrega de webhook quando registrada.
- **Destino** indica a verificação que deve ser feita no ambiente que atenderá os clientes.

A regressão da versão de referência passou com 660 testes do backend, 186 do painel, 37 do portal, quatro de operação e um pós-build. A jornada do link da arena até a confirmação na Agenda também passou com os builds servidos pelo Express. A CI do mesmo commit passou. [Mapa de testes](../../tests/README.md) · [CI do Arenix](https://github.com/Felipecoder07/Arenix/actions/runs/48880153707)

Durante o mapeamento, foram acrescentados dois testes de navegador para recuperação de senha do atleta e exportação CSV de reservas. Os dois passaram com os builds servidos pelo Express. A suíte padrão de navegador foi repetida e passou com 13 cenários.

## Site público e portal do atleta

| Fluxo | O que está funcionando | Evidência e limite |
| --- | --- | --- |
| Página pública, catálogo e cadastro comercial | Consulta dos planos, abertura e fechamento do cadastro, ativação com trial ou primeira fatura e proteção contra duplicidade. | [Navegador](../../backend/tests/master_final_browser.test.js) · [Preços](../../backend/tests/public_plan_prices.test.js). Piloto por convite. Cadastro público depende da validação dos links legais no destino. |
| Link da arena e disponibilidade | O link copiado no painel abre a arena certa. O visitante vê quadras, modalidades, datas e horários livres conforme o fuso da arena. | [Navegador](../../backend/tests/functional_e2e.test.js) · [Horários de quadra](../../backend/tests/court_hours.test.js) · [Fuso](../../backend/tests/arena_timezone.test.js) |
| Cadastro, login e sessão do atleta | Cadastro com e-mail, login por senha, identificação da conta entre arenas, histórico restrito ao titular e saída da sessão. | [Acesso do atleta](../../backend/tests/athlete_auth.test.js) · [Conta entre arenas](../../backend/tests/universal_account_multiarena.test.js) · [Sessões](../../backend/tests/security_remediation.test.js) |
| Login Google | A API trata a identidade retornada pelo Google e exige verificação do vínculo com uma conta existente. | [Automação com identidade controlada](../../backend/tests/athlete_auth.test.js) · [Vínculo de conta](../../backend/tests/security_audit_regression.test.js). Validar a origem e o login real se o Google estiver habilitado no destino. |
| Recuperação de senha do atleta | O atleta pede um código, redefine a senha e entra com a nova senha. | [Navegador com e-mail simulado](../../backend/tests/functional_e2e.test.js). Conferir entrega real do código pelo SMTP do destino. |
| Perfil e exclusão da conta | Consulta e atualização do perfil, troca de senha e exclusão com revogação de acesso e preservação do histórico aplicável. | [Perfil](../../backend/tests/athlete_auth.test.js) · [Exclusão e privacidade](../../backend/tests/security_block1.test.js). Cobertura principal na API. |
| Reserva com conta ou como visitante | Seleção de quadra, esporte e horários, cálculo no servidor, bloqueio de concorrência e acesso de visitante restrito à própria reserva. | [Navegador](../../backend/tests/functional_e2e.test.js) · [Preço](../../backend/tests/booking_price.test.js) · [Concorrência](../../backend/tests/security_concurrency.test.js) |
| Pix, retomada e comprovante | Emissão do QR, retomada da tentativa, remoção do QR vencido, confirmação por webhook, um único crédito e comprovante em Minhas Reservas. | [Navegador](../../backend/tests/functional_e2e.test.js) · [Ciclo de pagamento](../../backend/tests/payment_lifecycle.test.js) · [Sandbox](../../continuar%20na%20ufc.md#homologação-integrada-de-pix-orders-para-reservas) |
| Cancelamento e estorno | Cancelamento pendente preserva a reserva enquanto o Pix está em conciliação. O cancelamento pago passa por estorno e libera o horário. | [Navegador](../../backend/tests/functional_e2e.test.js) · [Estorno](../../backend/tests/manager_refund.test.js) |

## Painel da arena

| Fluxo | O que está funcionando | Evidência e limite |
| --- | --- | --- |
| Acesso da equipe e permissões | Administrador, gerente e recepcionista acessam os recursos permitidos na própria arena. A desativação e o logout revogam sessões. | [Política](../../backend/src/utils/permissions.js) · [Navegador](../../backend/tests/functional_e2e.test.js) · [Isolamento](../../backend/tests/security_block1.test.js) |
| Dashboard, indicadores e equipe | Resumo de reservas e financeiro, situação da arena, atividades da equipe e tratamento de falhas do painel. | [Painel](../../frontend/tests/AdminDashboard.test.tsx) · [Financeiro](../../backend/tests/dashboard_financial.test.js) · [Atividade](../../backend/tests/team_activity.test.js) |
| Configuração da arena e compartilhamento | Nome, contatos, fuso, capa, endereço público, cópia do link e botão de WhatsApp. | [Dados da arena](../../backend/tests/arena_details.test.js) · [Navegador](../../backend/tests/functional_e2e.test.js) · [Link de WhatsApp](../../frontend/tests/ArenaPortalButton.test.tsx). O envio fica com o usuário. |
| Quadras, modalidades e preços | Criação e edição, ativação e desativação, horários, preços por modalidade e intervalos da Agenda. | [Quadras e reservas](../../backend/tests/lote2_quadras_reservas.test.js) · [Persistência](../../frontend/tests/QuadraPersistence.test.tsx) · [Intervalos](../../frontend/tests/ArenaGradeInterval.test.tsx) |
| Agenda, bloqueios e cancelamentos | Consulta diária e semanal, reserva manual, bloqueio e desbloqueio, cancelamento, motivos e reserva seguinte. | [Agenda](../../backend/tests/reservas.test.js) · [Bloqueios](../../backend/tests/block_routes_security.test.js) · [Cancelamento](../../frontend/tests/ReservationCancellation.test.tsx). Na jornada compartilhada, a confirmação do Pix aparece após atualizar a Agenda. |
| Clientes e histórico | Cadastro e edição, arquivamento e reativação, histórico, saldo e exibição em reais, incluindo a regressão de R$ 300. | [Clientes](../../backend/tests/clientes_arquivar.test.js) · [Navegador](../../backend/tests/functional_e2e.test.js). A transação histórica de R$ 30 mil segue sem identificação. |
| Caixa, pagamento manual e descontos | Consulta de reservas e pagamentos, saldo, baixa manual, desconto e prevenção de crédito duplicado. | [Pagamentos](../../backend/tests/pagamentos.test.js) · [Resumo](../../backend/tests/payment_summary.test.js) · [Concorrência](../../backend/tests/security_concurrency.test.js) |
| Gateway, confirmação e estorno | Configuração de credenciais, Pix por chave com confirmação do caixa, QR dinâmico, consulta de status, diagnóstico e estorno autorizado. | [Navegador](../../backend/tests/functional_e2e.test.js) · [Gateway](../../backend/tests/gateway.test.js) · [OAuth](../../frontend/tests/GatewaySettings.test.tsx) · [Estorno](../../backend/tests/manager_refund.test.js). Validar a conta recebedora e o webhook de produção no destino. |
| Relatórios e CSV | Faturamento, ocupação, reservas, inadimplência, cancelamentos, formas de pagamento, horários de pico e clientes. A exportação de reservas foi conferida no navegador. | [Limites e filtros](../../backend/tests/report_limits.test.js) · [Indicadores](../../backend/tests/lote5_portal_bi_db.test.js) · [CSV de reservas](../../backend/tests/functional_e2e.test.js). Os outros formatos têm evidências da API e de interface conforme a suíte. |
| Equipe, transferência de administração e auditoria | Gestão de usuários permitidos, atividade da equipe, transferência com reautenticação e histórico da arena. | [Permissões e transferência](../../backend/tests/security_block1.test.js) · [Interface](../../frontend/tests/OwnershipTransfer.test.tsx) · [Auditoria](../../backend/tests/security_audit_regression.test.js) |
| Assinatura, planos e recibos | Consulta de plano e faturas, geração e retomada do Pix, mudança de plano, adiantamento, renovação e recibo. | [Faturas na interface](../../frontend/tests/SubscriptionInvoices.test.tsx) · [Troca de plano](../../backend/tests/subscription_change.test.js) · [Adiantamento](../../backend/tests/tenant_assinatura_adiantamento.test.js) · [Upgrade](../../backend/tests/tenant_assinatura_upgrade.test.js) · [Sandbox](../../continuar%20na%20ufc.md#retomada-após-a-pausa) |

## Admin Master

| Fluxo | O que está funcionando | Evidência e limite |
| --- | --- | --- |
| Login, sessões e recuperação | Sessão exclusiva do Master, troca e recuperação de senha, revogação e recusa de rotas Master a outros perfis. | [Sessões](../../backend/tests/master_sessions.test.js) · [Recuperação](../../backend/tests/security_block2.test.js) · [Permissões](../../backend/tests/security_block1.test.js) |
| Dashboard e métricas | Indicadores por arena e tratamento de falha parcial sem preencher métricas indisponíveis com dados fictícios. | [API](../../backend/tests/master_metrics.test.js) · [Painel](../../frontend/tests/MasterDashboard.test.tsx) |
| Gestão de arenas | Criação, edição, plano, classificação de trial, bloqueio e reativação, remoção e conferência do histórico. | [Navegador](../../backend/tests/master_final_browser.test.js) · [Arena e fatura](../../backend/tests/arena_atomic.test.js) · [Trial](../../backend/tests/master_trial.test.js) · [Auditoria](../../backend/tests/master_arena_audit.test.js) |
| Convite e ativação do responsável | Cadastro do responsável, registro de falha de envio, reenvio, invalidação do link anterior e login após ativação. | [Navegador](../../backend/tests/master_final_browser.test.js) · [Convites](../../backend/tests/master_arena_invite.test.js). Validar a entrega e a abertura do link no endereço final. |
| Usuários, recuperação e auditoria | Listagem, ativação e desativação, histórico de acesso, reset com revogação de sessões e auditoria da ação. | [API](../../backend/tests/master_stage4.test.js) · [Interface](../../frontend/tests/MasterStage4.test.tsx) |
| Financeiro SaaS | Faturas, baixa manual, consulta ao provedor, divergência, fila de conciliação, inadimplência e renovação única. | [Operações de cobrança](../../backend/tests/master_billing_operations.test.js) · [Conciliação na interface](../../frontend/tests/MasterInvoiceReconciliation.test.tsx) · [Webhook Orders](../../backend/tests/saas_orders_pix.test.js) |
| Comunicação | Publicação imediata ou agendada, público alvo, registro de entregas e reenvio de falhas sem duplicar envios concluídos. | [Navegador](../../backend/tests/master_final_browser.test.js) · [Envio e falhas](../../backend/tests/master_stage4.test.js) · [Interface](../../frontend/tests/MasterComunicacao.test.tsx). Conferir SMTP e execução agendada no destino. |
| Configurações globais | Planos, motivos de cancelamento, manutenção, credenciais e proteção de segredos. | [Configuração SaaS](../../backend/tests/lote4_saas_gateway.test.js) · [Motivos](../../backend/tests/saas_global_reasons.test.js) · [Rotação](../../backend/tests/secret_rotation.test.js) |

## Processos do serviço e integrações

| Fluxo | O que está funcionando | Evidência e limite |
| --- | --- | --- |
| Inicialização, saúde e arquivos públicos | Provisionamento do Master, verificação do SQLite e esquema, páginas do painel e portal na mesma origem, uploads e bloqueio de ativos inválidos. | [Operação](../../tests/operacao.test.cjs) · [Build servido](../../tests/deploy.test.cjs) · [Arquivos públicos](../../backend/tests/public_files.test.js) |
| Persistência, backup e restauração | Banco, login, upload e leitura de segredo com a chave correspondente foram recuperados em instância isolada. | [Operação](../../tests/operacao.test.cjs) · [Retomada](../../continuar%20na%20ufc.md#verificações-locais-do-piloto). Validar agendamento, cópia externa e restauração com os volumes e chaves do destino. |
| Rotinas agendadas | Geração de faturas, bloqueio por inadimplência, limpeza de cadastros abandonados, comunicados e novas tentativas de conciliação. | [Calendário SaaS](../../backend/tests/saas_calendar.test.js) · [Regras críticas](../../backend/tests/saas_critical_regression.test.js) · [Fila](../../backend/tests/reconciliacao_outbox.test.js) · [Agendamentos](../../backend/src/jobs/cronSaaS.js). Confirmar execução e alertas no destino. |
| Proteções transversais | Isolamento por arena e perfil, CSRF, revogação de sessão, proxy e uploads. | [Permissões](../../backend/tests/security_block1.test.js) · [Navegador](../../backend/tests/security_browser.test.js) · [Proxy](../../backend/tests/proxy_security.test.js) |
| Pix real, SMTP e identidade | Pix de reserva e mensalidade passaram no sandbox. O fluxo de e-mail foi comprovado localmente com integração de teste e houve verificação separada do SMTP. | [Retomada da homologação](../../continuar%20na%20ufc.md). Validar a configuração real no endereço definitivo. Conferir a credencial antiga antes de liberar cobranças reais. |
| Cartão, maquininha e Point | Existem rotas e controles de configuração com cobertura parcial. | [Escopo Pix](../planejamento/PIX_LIBERACAO_2026-09-29.md). Cartão online e Point ficam fora da liberação inicial e exigem homologação própria. |

## Próximas verificações no ambiente do piloto

1. Confirmar os acessos por perfil e repetir no endereço final a jornada do link da arena até a Agenda.
2. Entregar e abrir os links de convite e recuperação usando o SMTP e a URL do destino. Testar o Google se for habilitado.
3. Validar com o Mercado Pago a emissão, confirmação, baixa única e estorno na conta recebedora configurada. Conferir separadamente a mensalidade.
4. Restaurar uma cópia dos volumes do destino e confirmar agendamento e monitoramento. [Checklist de implantação](../operacao/DEPLOYMENT_CHECKLIST.md)

O piloto por convite com Pix tem cobertura local para as funções centrais. As evidências do ambiente definitivo faltam para aprovar a operação com clientes e cobranças reais.

## Índice das rotas da API

Os prefixos são montados no [aplicativo Express](../../backend/src/app.js). As contagens incluem as rotas de compatibilidade e as opções que dependem de configuração.

| Prefixo | Operações | Declarações |
| --- | ---: | --- |
| `/api/auth` | 11 | [Acesso, cadastro comercial e avisos](../../backend/src/routes/authRoutes.js) |
| `/api/public` | 19 | [Arena e portal do atleta](../../backend/src/routes/publicRoutes.js) |
| `/api/arenas` | 3 | [Dados da arena e capa](../../backend/src/routes/arenasRoutes.js) |
| `/api/quadras` | 6 | [Quadras e bloqueios](../../backend/src/routes/quadrasRoutes.js) |
| `/api/reservas` | 8 | [Agenda, reservas e cancelamentos](../../backend/src/routes/reservasRoutes.js) |
| `/api/motivos` | 5 | [Motivos de cancelamento](../../backend/src/routes/motivosRoutes.js) |
| `/api/clientes` | 8 | [Clientes e arquivamento](../../backend/src/routes/clientesRoutes.js) |
| `/api/pagamentos` | 7 | [Caixa, descontos e estornos](../../backend/src/routes/pagamentosRoutes.js) |
| `/api/pagamentos/gateway` | 13 | [Pix, webhook, OAuth e maquininha](../../backend/src/routes/gatewayRoutes.js) |
| `/api/dashboard` | 1 | [Resumo do painel](../../backend/src/routes/dashboardRoutes.js) |
| `/api/relatorios` | 8 | [Indicadores e dados para exportação](../../backend/src/routes/relatoriosRoutes.js) |
| `/api/usuarios` | 6 | [Equipe, atividades e transferência](../../backend/src/routes/usuariosRoutes.js) |
| `/api/auditoria` | 1 | [Auditoria da arena](../../backend/src/routes/auditoriaRoutes.js) |
| `/api/tenant/assinatura` | 10 | [Plano, faturas e comprovantes](../../backend/src/routes/tenantAssinaturaRoutes.js) |
| `/api/saas` | 34 | [Master e webhooks das mensalidades](../../backend/src/routes/saasRoutes.js) |
| `/api/health` | 1 | [Saúde do serviço](../../backend/src/app.js) |
