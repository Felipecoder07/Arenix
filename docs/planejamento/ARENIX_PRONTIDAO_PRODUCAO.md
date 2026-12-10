# Arenix — Prontidão para produção

**Situação em 10 de dezembro de 2026.** Acompanhamento estimado em **20%**, com a versão de homologação publicada em branch dedicada e a validação automatizada aprovada. A liberação a clientes e cobranças reais segue pendente de homologação e evidências do ambiente de destino. [Registro atual](#10-de-dezembro-de-2026--cadastro-público-e-preparação-do-repositório) · [Marco de 10%](#marco-de-10)

## Diagnóstico inicial em 9 de dezembro de 2026

Na análise inicial de produto, arquitetura e QA, o Admin Master já reunia Dashboard, Arenas, Financeiro, Usuários, Comunicação, Auditoria e Configurações. As lacunas mais urgentes envolviam recuperar um convite, investigar uma cobrança e liberar uma arena. Também havia bloqueios no portal, no deploy e na validação. As seções até o registro de execução preservam os critérios e achados daquela análise. [Rotas do Master](../../frontend/src/App.tsx#L245)

## Prioridades do Admin Master

| Quando | Entrega | Critério de aceite |
| --- | --- | --- |
| Antes do piloto | **Desativação e recuperação de usuários** | Desativar revoga todas as sessões na mesma transação. Repetir a ação mantém a conta inativa. Reativar exige um novo login, inclusive nos navegadores que já estavam autenticados. Na recuperação, o painel informa separadamente se as sessões foram revogadas e se o e-mail foi enviado. [Controle de usuários](../../backend/src/controllers/saasController.js#L666) |
| Antes do piloto | **Ativação de arena e reenvio de convite** | O detalhe da arena mostra o estado de ativação do responsável, a hora da última tentativa e seu resultado. Enquanto a ativação estiver pendente, reenviar gera um novo link para o mesmo responsável, invalida o anterior e impede envios concorrentes sem duplicar arena, usuário ou fatura. [Cadastro](../../backend/src/services/arenaRegistrationService.js#L27) · [Detalhe da arena](../../frontend/src/screens/MasterArenaDetalhe.tsx#L230) |
| Antes de cobrar mensalidades | **Conciliação no Financeiro** | O cron já consulta pagamentos e persiste retentativas. O detalhe da fatura deve mostrar referência do Mercado Pago, última consulta, próxima tentativa e divergências. Consulta do Master, cron e webhook devem compartilhar a regra de baixa. Confirmar crédito único e uma única atualização de vigência. [Rotas financeiras](../../backend/src/routes/saasRoutes.js#L19) · [Conciliação](../../backend/src/services/saasPixService.js#L79) |
| Antes de cobrar mensalidades | **Diagnóstico e liberação de arenas bloqueadas** | Mostrar motivo, horário, responsável e faturas que sustentam o bloqueio. Usar a mesma tolerância para bloquear e liberar por inadimplência. Preservar os bloqueios manuais e aplicar as regras próprias de cadastro e estorno. [Bloqueio](../../backend/src/jobs/bloqueioInadimplencia.js#L12) · [Liberação](../../backend/src/services/saasSettlementService.js#L21) |

## Condições para liberar clientes

- **Portal de reservas.** O link `/arena/:slug` abre o portal completo no Nginx e um formulário simplificado no Render. Definir a experiência de produção e testar pelo próprio link compartilhado pelo Master e pelo gestor. A jornada deve confirmar a arena correta, o agendamento e o Pix. [Roteamento Render](../../backend/src/server.js#L21) · [Roteamento Nginx](../../deploy/nginx.conf.template#L52)
- **Inicialização, dados e restauração.** O health check responde sucesso sem verificar o SQLite ou as migrações, e uma base nova pode incluir comunicados demonstrativos, entre eles um aviso de manutenção. Fazer a instância aceitar tráfego após validar o banco e o esquema, preparar a base de produção, provisionar o primeiro Master e ensaiar a restauração de banco e uploads com as chaves correspondentes. Conferir HTTPS, persistência, reinício e monitoramento dos jobs no destino. [Health check](../../backend/src/app.js#L66) · [Comunicados iniciais](../../backend/src/config/init_db.js#L221) · [Bootstrap do Master](../operacao/RENDER_DEPLOY.md#L15) · [Checklist de operação](../operacao/DEPLOYMENT_CHECKLIST.md#L77)
- **Homologação de Pix e e-mail.** Comprovar aprovação, baixa, repetição sem crédito duplicado e estorno no provedor e no Arenix, tanto para reserva quanto para mensalidade. Conferir entrega e links de convite e recuperação por SMTP. Validar Google OAuth no domínio final se o recurso estiver habilitado. [Roteiro de homologação](../qualidade/HOMOLOGACAO.md#L19) · [Checklist dos provedores](../operacao/DEPLOYMENT_CHECKLIST.md#L59)
- **Cadastro público.** Publicar os Termos de Uso e a Política de Privacidade citados no checkout e vinculá-los ao fluxo antes de abrir o cadastro comercial. [Checkout](../../frontend/src/screens/public/Checkout.tsx#L684)

## Melhorias operacionais do Master

- **Dashboard.** Separar falha de consulta de ausência de dados, oferecer nova tentativa e revisar as definições de receita recorrente mensal (MRR) e cancelamentos (churn). [Dashboard](../../frontend/src/screens/MasterDashboard.tsx#L35) · [Cálculo de métricas](../../backend/src/controllers/saasController.js#L50)
- **Auditoria.** Registrar a arena afetada pelas ações do Master e do cron e mostrar o último acesso real do usuário no detalhe da arena. [Registro de auditoria](../../backend/src/utils/auditLogger.js#L4) · [Histórico por arena](../../backend/src/controllers/saasController.js#L245)
- **Comunicados.** Mostrar resultado, horário e histórico por destinatário. Permitir reenvio de falhas confirmadas e deixar entregas sem confirmação disponíveis para conferência. [Tela de comunicação](../../frontend/src/screens/MasterComunicacao.tsx#L185) · [Processamento das entregas](../../backend/src/services/comunicadoService.js#L25)

## Validação inicial

| Suíte | Testes aprovados |
| --- | ---: |
| Backend | 595 |
| Painel administrativo | 168 |
| Portal do atleta | 35 |
| **Total** | **798** |

Na execução inicial, o `npm run validate` passou em **8 de 10 etapas**. As quatro falhas de testes registradas em 7 de dezembro não apareceram nessa execução. O build do portal com `--base=/athlete/`, usado no Render, também passou numa execução separada. [Relatório da execução inicial](../../artifacts/homologacao/2026-12-10T01-49-38-778Z/summary.json) · [Relatório de 7 de dezembro](../qualidade/RELATORIO_FALHAS_TESTES_2026-12-07.md)

- **Tipos.** O TypeScript aponta uma comparação redundante com o modo semanal em `AdminReservas.tsx`. [Trecho com a falha](../../frontend/src/screens/admin/AdminReservas.tsx#L1955)
- **Lint.** O ESLint aponta dois parâmetros `_init` sem uso em `QuadraPersistence.test.tsx`. [Primeira ocorrência](../../frontend/tests/QuadraPersistence.test.tsx#L12) · [Segunda ocorrência](../../frontend/tests/QuadraPersistence.test.tsx#L41)
- **CI.** O workflow versionado executa apenas SonarCloud. Incluir a validação completa no pipeline e conferir o build com o caminho da topologia publicada. [Workflow](../../.github/workflows/build.yml#L10) · [Build do Render](../../deploy/render-paid.yaml#L9)

A cópia analisada veio sem metadados Git. O relatório registra os hashes dos fontes e confirma que ficaram estáveis durante a execução. A aprovação de produção depende da homologação externa e das evidências do ambiente de destino.

## Ordem proposta de implementação

1. Corrigir tipos e lint, integrar a validação à CI, unificar o portal e preparar o deploy.
2. Corrigir revogação de sessões, recuperação e convites no Admin Master.
3. Concluir a conciliação de mensalidades e o diagnóstico de bloqueios antes da cobrança.
4. Homologar o piloto com Pix e SMTP no destino e registrar os resultados.

## Registro de execução

### 9 de dezembro de 2026 — Validação, portal e acesso Master

- Removida a condição duplicada de visualização semanal em Reservas. Os testes de persistência de quadras mantêm o tipo original do `fetch` e passam a tratar apenas o argumento usado pelo mock.
- A CI agora instala dependências e Chromium para executar `npm run validate`. A validação gera o portal com `--base=/athlete/`, como o deploy.
- A rota compartilhada `/arena/:slug` passou a apontar para o portal do atleta também na origem servida pelo Node. O portal aceita `/athlete/arena/:slug` nos dois modelos de deploy. O checkout simplificado continua disponível em `/v/:slug`.
- O Master passou a solicitar o estado explícito do usuário. A desativação revoga sessões na mesma transação, o status de SuperAdmin fica protegido e a recuperação separa a revogação do resultado do e-mail.

### 9 de dezembro de 2026 — Ativação, conciliação e operação do Master

| Frente | Resultado implementado | Evidência focada |
| --- | --- | --- |
| Usuários | Desativação idempotente e revogação das sessões antigas. A recuperação informa o resultado do SMTP e registra o pedido e o resultado sem guardar o link na auditoria. | [Sessões](../../backend/src/services/sessionService.js) · [Regressões de usuários e recuperação](../../backend/tests/master_stage4.test.js) |
| Convites | O detalhe mostra o responsável identificado, o estado de ativação e a última tentativa. O reenvio reutiliza a arena, troca o link e compartilha a trava com a recuperação. Registros ambíguos ficam para revisão. Um envio interrompido aparece sem confirmação. | [Serviço de convites](../../backend/src/services/arenaInvitationService.js) · [Regressões de convite](../../backend/tests/master_arena_invite.test.js) |
| Bloqueio e liberação | Bloqueio e reativação por inadimplência usam a mesma tolerância. O detalhe exibe motivo, responsável, horário e faturas que impedem a liberação. Bloqueios manuais mantêm liberação explícita. A exclusão lógica da arena revoga sessões e registra o alvo na mesma transação. | [Regra de bloqueio](../../backend/src/services/saasDelinquencyService.js) · [Regressões financeiras](../../backend/tests/master_billing_operations.test.js) |
| Financeiro | O Master consulta o estado do Pix por fatura, inclusive referências legadas conhecidas, sem emitir outra cobrança. Cron, consulta e notificações usam validação de fatura, valor, referência e recebedor. A baixa manual fica preservada e mostra o operador e a divergência quando aplicável. | [Conciliação](../../backend/src/services/saasReconciliationService.js) · [Processamento Pix](../../backend/src/services/saasPixService.js) |
| Dashboard | As consultas têm estados e repetição independentes. Semana e mês desconsideram reservas futuras. MRR das arenas ativas fora do trial, recebimentos por data de pagamento e saldo vencido são exibidos separadamente. Variação histórica de MRR e churn comercial permanecem indisponíveis sem registros que sustentem o cálculo. | [Métricas](../../backend/src/services/saasMetricsService.js) · [Regressões de calendário e valores](../../backend/tests/master_metrics.test.js) |
| Comunicados | Histórico por destinatário e tentativa. A fila aceita reenvio de falhas confirmadas, bloqueia pedidos concorrentes e preserva o resultado incerto para conferência. Comunicados cancelados ou expirados ficam no histórico. | [Serviço de comunicados](../../backend/src/services/comunicadoService.js) · [Regressões de SMTP](../../backend/tests/email_delivery_status.test.js) |
| Implantação | O processo espera SQLite e migrações antes de aceitar tráfego e iniciar os jobs. A saúde responde `503` quando indisponível. A inicialização de bases novas não cria comunicados fictícios. O portal canônico foi verificado no servidor Node com o bundle real e respostas `404` para arquivos ausentes. | [Startup](../../backend/src/server.js) · [Checklist](../operacao/DEPLOYMENT_CHECKLIST.md) |
| Cadastro comercial | Landing e checkout aceitam endereços HTTPS de Termos de Uso e Política de Privacidade. Os textos aprovados, a publicação e os endereços de produção seguem pendentes. | [Links legais](../../frontend/src/utils/publicLegalLinks.ts) |

**Ensaio local de restauração.** Foi criada uma base SQLite nova em diretório temporário. O script de backup gerou uma cópia íntegra, restaurada em outro diretório com um upload fictício e uma chave efêmera. A verificação confirmou `PRAGMA integrity_check`, o primeiro Master, ausência de comunicados fictícios e leitura de um registro cifrado. Esse ensaio usou dados de teste. O destino ainda precisa comprovar cópia externa, agendamento, alertas e restauração com os volumes e a gestão de chaves reais.

**Dependências de produção.** A auditoria do backend apontou seis alertas, três altos e três moderados. O lockfile foi atualizado e `tar` foi fixado na versão corrigida `8.1.6`, usada durante a instalação do SQLite. A CI passou a exigir auditoria das dependências de execução do backend com falha para alertas altos ou críticos.

**Ponto de retomada.** Homologar, na origem HTTPS autorizada, a jornada do gestor e do atleta, convites e recuperação por SMTP, Pix de reserva e de mensalidade, baixa única e estorno. O workspace analisado é uma cópia sem metadados Git e sem configuração privada de produção. A publicação depende de um repositório e ambiente de destino autorizados, das credenciais privadas dos provedores e dos documentos legais aprovados. Antes de aprovar a liberação, conferir os itens abertos no [checklist de implantação](../operacao/DEPLOYMENT_CHECKLIST.md).

### Retomada em outra sessão

1. Abra **esta pasta de trabalho** na nova conta. Os arquivos já foram editados no disco. A cópia analisada veio sem `.git`, portanto as alterações ainda precisam ser incorporadas ao repositório de origem para envio e revisão.
2. A execução interrompida registrou apenas a suíte de backend. A retomada confirmou a versão completa no [relatório final da validação integrada](../../artifacts/homologacao/2026-12-10T02-42-10-442Z/summary.json). Quando os fontes mudarem, rode `npm.cmd run validate` na raiz e confira `finishedAt`, `automatedPassed: true` e `sourceUnchanged: true`.
3. As verificações direcionadas já cobriram revogação e recuperação, convite e reenvio, bloqueio e desbloqueio, conciliação e estorno com provedor simulado, métricas, comunicados e o retry do Financeiro após HTTP 500. Os testes HTTP locais do portal e o ensaio de restauração passaram. Após atualizar o lockfile, `npm audit --omit=dev` retornou zero alertas no backend. Os dois frontends também retornaram zero alertas nas auditorias de runtime.
4. Com a validação integrada concluída, preparar e homologar o destino conforme o checklist. Registrar as evidências externas separadamente e só então aprovar a publicação para clientes e cobranças reais.

### Marco de 10%

**Progresso registrado em 9 de dezembro de 2026, 23h50 BRT.** O percentual indica o ponto de parada solicitado. O critério deste marco foi concluir a validação local da versão recebida e identificar as verificações necessárias no destino.

O relatório `2026-12-10T02-36-16-060Z` tinha apenas a aprovação do backend, sem `finishedAt`. A comparação com o disco confirmou os mesmos hashes nos **431 arquivos inventariados** de código, testes, scripts, ativos e configurações selecionadas. A cópia segue sem metadados Git. A conferência por hash tem o escopo do inventário do validador. A equipe leu também os arquivos de CI e os modelos de deploy. [Relatório interrompido](../../artifacts/homologacao/2026-12-10T02-36-16-060Z/summary.json) · [Inventário](../../backend/scripts/homologacao_instance.cjs) · [Workflow](../../.github/workflows/build.yml)

`npm.cmd run validate` retornou código **0**, com **10 de 10 etapas aprovadas**, Node `v24.19.0`, `finishedAt: 2026-12-10T02:50:03.115Z`, `automatedPassed: true`, `sourceUnchanged: true` e `productionApproved: false`. Passaram os testes, tipos, builds e lint das interfaces, os testes do backend e a inspeção dos ativos públicos. O portal foi compilado com `--base=/athlete/`. As falhas iniciais de tipos e lint do painel foram superadas pela versão recebida. [Relatório e índice dos dez logs](../../artifacts/homologacao/2026-12-10T02-42-10-442Z/summary.json)

| Suíte | Arquivos | Testes aprovados |
| --- | ---: | ---: |
| Backend | 64 | 622 |
| Painel administrativo | 34 | 170 |
| Portal do atleta | 7 | 35 |
| **Total** | **105** | **827** |

As suítes incluíram revogação de sessões e recuperação de acesso, reenvio de convite, bloqueio e liberação de arenas, conciliação de Pix, baixa única, estorno simulado e recuperação do Financeiro após falha. O teste do Master no Edge conferiu cadastro e edição da arena, baixa manual, comunicados e abertura da recuperação. Foram geradas oito capturas e o relatório do navegador, com SQLite em memória, SMTP simulado e tráfego externo bloqueado. [Regressões de acesso](../../backend/tests/master_stage4.test.js) · [Convites](../../backend/tests/master_arena_invite.test.js) · [Operações financeiras](../../backend/tests/master_billing_operations.test.js) · [Relatório do navegador](../../artifacts/master-final/browser-report.json)

**Arquivos e equipe.** O líder executou a validação e atualizou `docs/planejamento/ARENIX_PRONTIDAO_PRODUCAO.md`. O validador criou `summary.json` e os dez logs no diretório da execução e regenerou os builds em `frontend/dist` e `tela cliente/dist`, além das capturas e do relatório em `artifacts/master-final/`. O analista conferiu critérios e pendências operacionais, o arquiteto verificou hashes e topologia, o QA verificou as suítes e suas evidências, e o revisor conferiu o escopo do aceite e o registro. Os fontes da aplicação ficaram intactos. `node scripts/check-doc-links.cjs` apontou dez referências a artefatos ausentes em um histórico de setembro, já identificadas antes desta edição. Os destinos locais dos links deste plano foram conferidos. [Histórico com referências ausentes](../historico/security-verification-2026-09-20.md)

| Pendência para produção | Evidência a obter no destino |
| --- | --- |
| Ambiente, DNS e TLS | Identificar repositório de origem, hospedagem, domínio HTTPS e responsável operacional. Conferir certificados, proxy, `/api/health`, `/uploads`, painel, portal, reinício, persistência e configuração da CI no repositório de origem. Incorporar as alterações e guardar os relatórios de homologação, que são ignorados pelo Git. |
| Base, credenciais e chaves | Preparar a base e o primeiro Master. Excluir da receita comercial as faturas de teste 18 a 24 da arena 1 e conciliar os dados históricos. Configurar os segredos em armazenamento privado, preservar as chaves de decifragem e confirmar a rotação da credencial anteriormente exposta do Mercado Pago se ainda for válida. |
| Mercado Pago, SMTP e Google | Confirmar a conta recebedora da arena, o token SaaS, OAuth e webhooks. Comprovar emissão, aprovação, baixa única, repetição, recuperação, expiração e estorno de Pix de reserva e mensalidade. O erro 2034 permanece sem conclusão externa registrada. Conferir a entrega e os links de convite, recuperação e aviso por SMTP. Validar Google OAuth no domínio publicado se habilitado. |
| Backup, restauração e operação | Comprovar agendamento, cópia externa e alertas. Restaurar SQLite e uploads em ambiente isolado com as chaves correspondentes, após ensaiar migrações em cópia. Conferir integridade, jobs, espaço, saúde, filas e falhas de cobrança. O ensaio registrado anteriormente usou volumes e chaves de teste. |
| Documentos legais | Aprovar e publicar os Termos de Uso e a Política de Privacidade. Configurar as duas URLs HTTPS no build e conferir os links no checkout antes de abrir o cadastro comercial. |

**Ponto de retomada.** Aguardar a decisão de continuar. Ao retomar, identificar o repositório e o destino HTTPS autorizados, confirmar o responsável e preparar a instância de homologação. Testar primeiro a jornada do Master, gestor e atleta pelo link da arena, incluindo convites, recuperação e Pix de reserva e de mensalidade. Vincular ao checklist a data, a versão, a evidência e o responsável por cada verificação do destino antes de liberar clientes ou cobranças reais. [Checklist de implantação](../operacao/DEPLOYMENT_CHECKLIST.md) · [Roteiro de homologação](../qualidade/HOMOLOGACAO.md) · [Histórico de homologação externa](HOMOLOGACAO_EXTERNA_2026-09-22.md)

### 10 de dezembro de 2026 — Auditoria do Master e backup

Com a retomada autorizada após o marco de 10%, a equipe completou a lacuna de auditoria e reforçou o comando de backup. A aba Usuários mostra o último login bem-sucedido registrado na mesma arena e exibe **Sem registro** quando falta histórico. A API mantém `lastAccess` e retorna data ISO UTC ou `null`. O cálculo usa os eventos atuais e legados de sucesso em `LogsAuditoria` e aproveita o esquema existente.

Criação, inspeção, edição, troca de plano e baixa manual pelo Master passaram a vincular a arena afetada aos eventos. O mesmo vale para emissão Pix local de teste, liquidação SaaS, aviso de vencimento e limpeza automática. A baixa e a liquidação continuam usando as transações de cobrança existentes. A auditoria global preserva o operador. A consulta e o CSV da arena omitem sua identidade e IP quando o operador é Master, e as inspeções internas ficam visíveis apenas na auditoria global. A busca da arena usa os mesmos campos exibidos.

| Frente | Arquivos |
| --- | --- |
| Auditoria e detalhe | `backend/src/controllers/saasController.js`, `backend/src/controllers/auditoriaController.js`, `backend/src/utils/auditLogger.js`, `frontend/src/screens/MasterArenaDetalhe.tsx`, `frontend/src/types/api.ts` |
| Cadastro, faturamento e cron | `backend/src/services/arenaRegistrationService.js`, `backend/src/services/saasSettlementService.js`, `backend/src/services/saasBillingService.js`, `backend/src/jobs/limpezaFantasmas.js` |
| Regressões | `backend/tests/master_arena_audit.test.js` |
| Operação e evidências | `backend/scripts/backup_db.js`, `.github/workflows/build.yml`, `docs/operacao/DEPLOYMENT_CHECKLIST.md` e este plano |

O backup abre a origem SQLite em leitura, verifica a integridade da cópia e a presença de `Arenas`, `Usuarios`, `Reservas`, `FaturasSaaS` e `LogsAuditoria` antes de publicar o arquivo. Cópias concorrentes usam nomes distintos. O checklist orienta a cópia coordenada dos uploads, o armazenamento externo e o ensaio com as chaves correspondentes. O workflow passou a prever a publicação apenas de `summary.json` como artefato, com a retenção do repositório. O YAML foi conferido localmente. A confirmação de upload precisa ocorrer no repositório de origem. [Comando de backup](../../backend/scripts/backup_db.js) · [Checklist](../operacao/DEPLOYMENT_CHECKLIST.md) · [Workflow](../../.github/workflows/build.yml) · [Ação fixada](https://github.com/actions/upload-artifact/releases/tag/v7.0.2)

| Verificação | Resultado |
| --- | --- |
| Regressões de auditoria | **4 aprovadas.** Último login, isolamento entre arenas, identificação do ator no Master, sigilo na listagem, busca e exportação da arena, registros do cron e repetição de baixa Pix simulada. |
| Regressões de cadastro e faturamento | **34 aprovadas** em `master_arena_invite`, `master_billing_operations`, `saas_critical_regression` e `saas_final_review`. |
| Frontend e sintaxe | Typecheck do painel, ESLint dos dois arquivos alterados do frontend e `node --check` nos arquivos de backend alterados passaram. |
| Backup | Origem ausente, banco inválido e esquema parcial retornaram erro sem publicar cópia. Duas cópias concorrentes da base inicializada passaram na verificação de integridade. O hash da origem permaneceu igual. |
| Ensaio em modo produção | Em loopback, com SQLite e chave efêmeros, passaram `/api/health`, login Master com cookie seguro, acesso autenticado à arena, carregamento de ativo do portal, leitura de upload público e bloqueio de arquivo fora da política. Após restaurar em outros diretórios, passaram a integridade, a decifragem do registro de teste, a inicialização e o login com leitura do upload restaurado. |
| Interface compilada do Master | Edge via proxy HTTPS local e certificado efêmero exibiu o login de um usuário autenticado e **Sem registro** para outro usuário da mesma arena. A primeira tentativa via HTTP não chegou ao detalhe. No ensaio HTTPS, foi preciso corrigir a codificação do seletor do teste para completar a verificação. |
| Dependências de execução | `npm.cmd audit --omit=dev` retornou zero alertas no backend, no painel e no portal. |

O analista e o arquiteto levantaram o contrato e as lacunas. Backend e frontend implementaram a mudança, QA acrescentou as regressões e o revisor identificou a exposição de dados do operador Master na auditoria da arena e a possibilidade de aceitar um backup de esquema parcial. As duas situações foram corrigidas e verificadas. O líder integrou as mudanças, endureceu o backup, atualizou a CI e executou os ensaios isolados. O relatório de navegador local registra Edge corretamente. O teste ainda usa esse rótulo fixo sob o Chromium da CI, por isso o workflow arquiva o resumo integrado.

**Validação integrada da rodada concluída.** `npm.cmd run validate` retornou **0**, com **10 de 10 etapas aprovadas** e **831 testes em 106 arquivos**. Foram 626 testes no backend, 170 no painel e 35 no portal. O relatório encerrou às `2026-12-10T03:12:23.799Z`, com `automatedPassed: true`, `sourceUnchanged: true` e `productionApproved: false`. Em relação ao marco anterior, o inventário registra 10 fontes ou configurações alterados, um arquivo de teste adicionado e zero removidos. A execução gerou o resumo, dez logs, os builds locais e oito capturas com relatório em `artifacts/master-auditoria/`. [Relatório definitivo](../../artifacts/homologacao/2026-12-10T03-05-13-857Z/summary.json) · [Relatório do navegador](../../artifacts/master-auditoria/browser-report.json)

A primeira execução após o marco foi interrompida para consolidar as correções da revisão. A segunda passou nas dez etapas. Uma edição na suíte de auditoria ocorreu logo depois do início e o validador marcou `sourceUnchanged: false`. A terceira execução com os arquivos fechados comprovou a estabilidade. A checagem de links da documentação manteve as dez referências históricas ausentes já registradas. [Execução interrompida](../../artifacts/homologacao/2026-12-10T02-56-49-670Z/summary.json) · [Execução com mudança durante a coleta](../../artifacts/homologacao/2026-12-10T02-58-58-874Z/summary.json)

**Progresso de acompanhamento.** A estimativa passa de 10% para **15%** pelo fechamento da auditoria, do backup local e da verificação integrada desta rodada. Os critérios de liberação continuam definidos pelo checklist e pelas evidências do destino.

**Pendências externas.** A inspeção por nomes confirmou a ausência de `.git`, `backend/.env`, `backend/data/courtmanager.sqlite` e da configuração privada de destino no processo corrente. O próximo passo operacional continua sendo incorporar a versão validada no repositório de origem e identificar o destino HTTPS e seu responsável. Na instância de homologação, conferir DNS/TLS, segredos e eventual rotação, backup externo e restauração dos volumes reais, entrega SMTP, Pix de reserva e mensalidade e publicação dos documentos legais. [Checklist](../operacao/DEPLOYMENT_CHECKLIST.md)

### 10 de dezembro de 2026 — Cadastro público e preparação do repositório

O cadastro comercial de novas arenas em produção começa fechado. Para abrir, o backend exige `ENABLE_PUBLIC_ARENA_SIGNUP=true` e os dois endereços legais HTTPS válidos. O checkout consulta `/api/auth/cadastro-comercial` a cada abertura, exibe os links do runtime e mantém o formulário fechado quando a consulta falha. O servidor também recusa o POST direto antes de gravar arena, usuário ou fatura. Master, convites, cadastro do atleta e cobranças existentes conservam os caminhos anteriores. O checkout mantém a escolha manual de um plano que ainda exista quando chega a lista atualizada. [Configuração](../../backend/src/config/publicArenaSignup.js) · [API](../../backend/src/routes/authRoutes.js) · [Cadastro](../../backend/src/controllers/authController.js) · [Checkout](../../frontend/src/screens/public/Checkout.tsx)

`npm run check:local` passou a ler o SQLite de `APP_DATA_DIR` e, em produção, aplica a validação do ambiente usada pelo servidor. O ensaio local confirmou a ausência de criação de banco quando a origem não existe, a leitura de uma base isolada por caminho customizado, o erro com proxy inválido, os fallbacks do Render e o hash da origem intacto. A CI passou a arquivar os dois relatórios JSON do validador e do navegador. O teste registra o navegador lançado, inclusive Chromium no runner Ubuntu. [Readiness](../../backend/scripts/check_local_readiness.js) · [Teste de navegador](../../backend/tests/master_final_browser.test.js) · [Workflow](../../.github/workflows/build.yml)

O analista e o arquiteto definiram a fronteira do cadastro e do deploy. Backend e frontend implementaram a proteção, QA escreveu as regressões e o revisor apontou a corrida na escolha do plano e a necessidade de alinhar as URLs da landing e do checkout no destino. Foram aprovadas 13 regressões de API, quatro de interface, e 42 testes existentes de cadastro, atomicidade e autorização. Typecheck e lint focado passaram. A validação completa foi iniciada após o fechamento dos arquivos. [Regressões da API](../../backend/tests/public_arena_signup.test.js) · [Regressões do checkout](../../frontend/tests/PublicArenaSignup.test.tsx)

O repositório foi identificado no README e confirmado por leitura remota, com `main` em `1d1a00f7bb54100aa12108878bfd78cc14aeb0eb`. A comparação foi feita em clone separado. A branch `preparacao-producao` foi publicada com 66 arquivos selecionados de código, testes, CI e documentação no commit `96465dc338d84f4519105db6cbb43de892e20556`. `main` permaneceu no commit original. A seleção excluiu bancos, `.env` privados, uploads e evidências locais. A versão está em validação no GitHub Actions e no workspace. [Branch publicada](https://github.com/Felipecoder07/Arenix/tree/preparacao-producao) · [Execução da CI](https://github.com/Felipecoder07/Arenix/actions/runs/48538558416) · [Validação local](../../artifacts/homologacao/2026-12-10T11-43-05-099Z/summary.json)

No endereço histórico do Render, a primeira checagem excedeu o limite de 12 segundos. A repetição confirmou conexão TLS válida e `/api/health` com HTTP `200`. Raiz, `/master-login` e `/athlete/` retornaram HTML com ativos do painel. A rota `/api/auth/cadastro-comercial` retornou `404`, portanto falta comprovar a versão nova e o portal publicado nesse destino. A automação do Chrome para o painel privado foi recusada pela permissão de Computer Use. Nenhum deploy ou ajuste do serviço foi executado. [Histórico do Render](../historico/RENDER_DEPLOY_ANTERIOR.md) · [Checklist do ambiente](../operacao/DEPLOYMENT_CHECKLIST.md)

**Validação da rodada.** `npm.cmd run validate` encerrou às `2026-12-10T11:50:26.039Z`, com **10 de 10 etapas**, **848 testes** em 108 arquivos, `automatedPassed: true`, `sourceUnchanged: true` e `productionApproved: false`. O backend teve 639 testes, o painel 174 e o portal 35. A comparação do commit com o workspace confirmou 434 arquivos inventariados equivalentes após normalizar finais de linha. Um SQLite local vazio ficou fora da branch. O job Ubuntu passou por instalação limpa, auditoria de dependências do backend, Chromium e validação, e publicou `arenix-validation-1` no GitHub. [Relatório local](../../artifacts/homologacao/2026-12-10T11-43-05-099Z/summary.json) · [Relatório local do navegador](../../artifacts/master-preparacao-producao/browser-report.json) · [Job de validação](https://github.com/Felipecoder07/Arenix/actions/runs/48538558416/job/149124304789)

**SonarQube.** A primeira execução remota terminou com falha no scanner, código 3. As anotações indicaram ausência de `SONAR_TOKEN`, e a configuração apontava para `avalie-papai`. A chave foi corrigida para `Felipecoder07_Arenix`, confirmada no SonarQube Cloud. A análise externa permanece nos eventos de `main` e pull request e informa explicitamente quando o token está ausente. A branch de preparação executa a validação automatizada e arquiva os relatórios. O resultado público preexistente do projeto não comprova esta versão. [Scanner da primeira execução](https://github.com/Felipecoder07/Arenix/actions/runs/48538558416/job/149126700906) · [Projeto Arenix no SonarQube](https://sonarcloud.io/project/overview?id=Felipecoder07_Arenix)

**CI da branch concluída.** O commit `d9da3549e71764661a2b3539b4ecc2317276f560` alterou `.github/workflows/build.yml`, `sonar-project.properties` e este plano. O GitHub concluiu a execução às `2026-12-10T11:56:32Z` com sucesso no job de validação e na publicação do artefato `arenix-validation-1`. O SonarQube foi pulado nessa branch conforme a condição do workflow e continua pendente para a revisão com credencial. O SHA de `main` continuou `1d1a00f7bb54100aa12108878bfd78cc14aeb0eb`. [Execução final](https://github.com/Felipecoder07/Arenix/actions/runs/48539766202) · [Artefato da CI](https://github.com/Felipecoder07/Arenix/actions/runs/48539766202/artifacts/16402088807)

**Progresso e retomada.** A estimativa passa de 15% para **20%** pelo fechamento do cadastro comercial, pela melhoria da verificação operacional e pela validação da branch no repositório de origem. Para seguir no destino, é necessário acesso ao painel de hospedagem e confirmar qual serviço e volume estão autorizados para homologação. Depois, validar domínio e certificados, primeiro Master, credenciais privadas, SMTP, Pix de reserva e mensalidade, backup externo, restauração e documentos legais aprovados. Configurar `SONAR_TOKEN` para o projeto Arenix e registrar a análise no commit submetido à revisão. [Checklist do ambiente](../operacao/DEPLOYMENT_CHECKLIST.md)

### 10 de dezembro de 2026 — Cobertura dos fluxos e central de testes

Os fluxos do Master, gestor, atleta, cadastro, Pix, segurança e operação foram cruzados com as suítes existentes. `tests/` virou o ponto de entrada, com catálogo executável, comandos por fluxo, matriz de cobertura e testes de operação. Cada aplicativo mantém os seus arquivos Vitest e dependências. O `npm run test:e2e` da raiz inclui o Master e permanece acessível pelo backend. A validação passou a usar o cadastro comum de suítes, registra os fontes da central no hash e incorpora o ensaio pós-build. [Central de testes](../../tests/README.md) · [Catálogo executável](../../tests/suites.cjs)

| Fluxo | Cobertura adicionada ou ampliada | Arquivos |
| --- | --- | --- |
| Master e cadastro | Convite falho, reenvio, invalidação do link anterior, ativação e login do responsável. Checkout fechado, cadastro com trial, cadastro sem trial com uma fatura, tentativa duplicada, acesso direto à assinatura quando a arena está suspensa. | `backend/tests/master_final_browser.test.js`, `frontend/src/screens/public/Checkout.tsx`, `backend/src/routes/authRoutes.js` |
| Painel e acesso | Conciliação Pix com retomada após erro, consulta única, divergência e atualização da lista. Dashboard e comunicados com falha parcial e retomada. Recepção suspensa sem botão de cobrança, e confirmação de mensalidade com nova vigência na interface do gestor. | `frontend/tests/MasterInvoiceReconciliation.test.tsx`, `MasterDashboard.test.tsx`, `MasterComunicacao.test.tsx`, `ArenaAccess.test.tsx`, `SubscriptionInvoices.test.tsx`, `frontend/src/App.tsx`, `frontend/src/screens/admin/AdminAssinatura.tsx` |
| Portal do atleta | Assinatura do webhook simulado, baixa e crédito único com repetição, disponibilidade, comprovante em Minhas Reservas e cancelamento com estorno e reabertura do horário. | `backend/tests/functional_e2e.test.js`, `tela cliente/src/App.tsx`, `tela cliente/src/components/PixModal.tsx` |
| Operação e deploy | Catálogo íntegro, banco ausente/inválido/parcial, proxy inválido, backups concorrentes e restauração de banco, upload, segredo e login. Verificação dos dois builds, link canônico da arena e respostas de ativos ausentes na origem Node. | `tests/catalogo.test.cjs`, `tests/operacao.test.cjs`, `tests/deploy.test.cjs`, `tests/fixtures/service.cjs`, `backend/scripts/check_local_readiness.js` |

Dois cenários de navegador falharam antes da correção. O botão **Ver Minhas Reservas** do Pix confirmado apenas fechava o modal. O checkout sem trial levava o novo gestor a um dashboard suspenso. O portal agora abre as reservas do atleta e volta aos horários para o visitante. O checkout e a validação de sessão levam administradores e gerentes à assinatura e orientam perfis sem permissão a procurar a administração. O botão de simulação da mensalidade aparece somente em modo de teste.

O analista e o arquiteto mapearam os fluxos e desenharam a organização. Os agentes de teste cobriram navegador, Master e painel. A revisão independente apontou a compatibilidade com Node 22.12 e o risco de ler um `.env` privado em testes de operação. A execução reaproveita o `sqlite3` do backend e o readiness usa `--service-env` nas instâncias de teste. O líder integrou a central, a operação, as correções de rota e os guias. [Roteiro de navegador](../qualidade/functional-e2e.md) · [Guia de homologação](../qualidade/HOMOLOGACAO.md)
