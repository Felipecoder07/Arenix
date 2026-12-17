# Cobertura atual e lacunas de teste do Arenix

Conferência da branch `simulacao-final`, base `e3f4375`, com os testes e evidências locais desta rodada. O mapa contém 64 grupos funcionais. Comparei método e caminho de cada operação do Express com o índice do mapa e encontrei 142 operações dos dois lados, sem caminhos divergentes. Também revisei as entradas do site, do portal, do painel e do Master. Cada grupo já tem evidência de pelo menos um cenário nas rodadas registradas. A unidade de aprovação é o cenário executado, com o perfil, os dados, a integração e a camada que o teste realmente usou.

[Inventário de fluxos e API](MAPA_FLUXOS.md) · [Conferência do inventário em JSON](../../artifacts/qa-cobertura-local/inventario.json) · [Matriz anterior](CENARIOS_QA_2026-12-14.md) · [Fila de correções e retestes](FILA_RETESTES.md) · [Resultados posteriores das frentes e da homologação](EXECUCAO_FRENTES_E_HOMOLOGACAO.md)

## O que já tem evidência de funcionamento

| Área | Jornadas aprovadas nas condições testadas |
| --- | --- |
| Site e entrada | Cadastro fechado recusa novos cadastros. Cadastro válido com trial ativo abre o painel. Cadastro sem trial gera uma fatura pendente. Duplicidade é recusada. Convite Master, reenvio e ativação passaram com e-mail simulado. |
| Atleta | Cadastro, login, logout, recuperação, atualização de perfil, consulta de horários e reserva pelo portal como cliente ou visitante. Duas sessões concorrentes criam uma reserva e uma cobrança. Histórico, QR vencido, reconexão e cancelamento com estorno foram verificados com provedor controlado. |
| Gestor | Agenda diária e semanal, cadastro de atleta no agendamento, bloqueio e desbloqueio, gestão de clientes e quadras, relatórios, exportação, pagamento parcial e total, recusa de valor acima do saldo e estorno manual. O cancelamento respeitou a opção de e-mail com SMTP local. |
| Assinatura | Troca de ciclo em Pix simulado, primeira fatura ao fim do trial, bloqueio por inadimplência e retorno à Agenda após baixa. A troca para plano incompatível foi bloqueada sem emitir fatura. |
| Master | Login e saída, gestão de arena e usuários, baixa manual, CSV financeiro, manutenção, comunicado direcionado e redefinição com revogação de sessão e link de uso único. |
| Operação | Inicialização, saúde, builds locais, backup concorrente, restauração em cópia, migração e rotação de credenciais, fila de conciliação e agendamento. Há evidência de recebimento SMTP local e de baixa e estorno de cartão de teste quando o ID da cobrança é conhecido. |

Os detalhes e as condições de cada aprovação estão no histórico. Uma jornada com falha em uma variante continua com seu resultado individual na fila de retestes.

## Novas variantes executadas no Edge

Foram oito variantes novas, com seis aprovadas e duas reprovadas. A primeira tentativa do filtro no relatório parou no seletor de teste e foi substituída pela reexecução aprovada.

| Caso | Resultado |
| --- | --- |
| LAC-01 · Portal com slug inexistente e com arena suspensa | Ambos aprovados. HTTP 404 e 403, respectivamente, com o aviso apropriado e sem acesso à grade pelo portal. |
| LAC-02 · Copiar link do portal pela Agenda | Aprovado. O Edge entregou à área de transferência a URL correspondente à arena do gestor. |
| LAC-03 · Aba Reservas dos Relatórios, exportação e filtro por quadra vazia | Aprovado. O CSV trouxe os dados da arena e deixou de incluir reservas após filtrar uma quadra vazia. A primeira tentativa parou no seletor do teste, que foi corrigido. |
| LAC-04 · Detalhe da arena no Master com ID inexistente e sem ID | ID inexistente aprovado e volta à lista confirmada. Sem ID reprovado. A tela ficou carregando. Reteste RT-13. |
| LAC-05 · Contato via WhatsApp no portal sem Pix | Reprovado para o texto. A mensagem usou “Arena” no lugar de “Arena A”. O link apontou para o telefone esperado, preencheu o horário e preservou o total de reservas. Reteste RT-14. |
| LAC-06 · Auditoria global do Master com filtro | Aprovado. O filtro mostrou apenas os registros da arena escolhida no resultado de inspeção, apresentou o estado vazio para uma busca inexistente e mostrou uma sessão válida da equipe. |

Passaram 38 testes de API em oito arquivos, cobrindo dados da arena, fuso, horários, paginação de relatórios, motivos e estatísticas de cancelamento, métricas e auditoria do Master. Também passaram 187 testes do painel e 37 do portal. [API](../../artifacts/qa-cobertura-local/regressao/api.json) · [Painel](../../artifacts/qa-cobertura-local/regressao/painel.json) · [Portal](../../artifacts/qa-cobertura-local/regressao/portal.json)

[Edge](../../artifacts/qa-cobertura-local/edge/resultados.json) · [Reexecução do relatório](../../artifacts/qa-cobertura-local/edge-relatorio/resultados.json) · [Auditoria e contato](../../artifacts/qa-cobertura-local/edge-contato-auditoria/resultados.json) · [Verificação do texto do WhatsApp](../../artifacts/qa-cobertura-local/edge-whatsapp/resultados.json)

## Variantes locais sem confirmação registrada

A coluna de evidência indica o que já tem teste e ajuda a escolher a camada do próximo ensaio. Cada linha descreve um objetivo executável que pode incluir mais de um caso. Itens da fila de correção têm o seu reteste próprio.

| ID | Fluxos | Caso a executar e critério de aprovação | Evidência já localizada |
| --- | --- | --- | --- |
| LOC-01 | CAD-01, CAD-02 | Clicar em contato Empresa e nos termos e política com URLs locais de teste. Simular duplo envio no formulário comercial e conferir que há apenas um usuário, uma arena e, quando aplicável, uma fatura. | Cadastro fechado, duplicidade posterior e links no checkout. [Edge do Master](../../backend/tests/master_final_browser.test.js) |
| LOC-02 | CAD-04, ASS-01 | Aceitar convite perto da expiração e depois da expiração. Comparar início do acesso e prazo da arena com o cadastro direto. Alternar trial com convite pendente. | Ativação, reenvio, link antigo recusado e configuração de trial. [Convites](../../backend/tests/master_arena_invite.test.js) |
| LOC-03 | ATL-01, ATL-12 | Repetir a mesma jornada pelos aliases `/v/:slug`, `/arena/:slug`, `/athlete/arena/:slug` e pelas duas telas legadas. Confirmar identificação da arena, sessão e volta à interface principal. | Jornada no link oficial e entrada no portal legado. [Edge funcional](../../backend/tests/functional_e2e.test.js) |
| LOC-04 | ATL-02, ARE-04, ARE-05 | Alternar quadra e modalidade com preços e horários diferentes, incluindo dia sem vagas e virada no fuso da arena. Comparar grade pública diária com painel semanal. | Horários e fuso na API, grade semanal no Edge. [Horários](../../backend/tests/court_hours.test.js) · [Fuso](../../backend/tests/arena_timezone.test.js) |
| LOC-05 | ATL-04, ATL-05 | Interromper ou recusar a autenticação Google em simulação e voltar ao portal. No fluxo de recuperação, pedir novo código, usar o anterior, esperar expiração e confirmar uma única troca com o código válido. | Vinculação simulada e jornada de recuperação bem-sucedida no Edge. [Identidade](../../backend/tests/athlete_auth.test.js) · [Edge](../../backend/tests/functional_e2e.test.js) |
| LOC-06 | ATL-07, ATL-08, ATL-10 | Reservar dois horários no portal, tentar concorrer apenas por um deles e confirmar atomicidade do grupo. Repetir com visitante e Pix manual. | Checkouts de atleta e visitante, concorrência de um horário, recuperação e regras de grupo na API. Configuração sem cobrança online verificada em LAC-05. [Checkout de visitante](../../backend/tests/guest_checkout.test.js) |
| LOC-07 | ATL-09, ATL-10, ATL-13 | Conferir filtros do histórico, status e acesso ao comprovante com reserva pendente e cancelada. Cancelar como visitante enquanto a confirmação chega e conferir reserva, saldo e liberação do horário. | Histórico legado e cancelamento pelo atleta testados. [Ciclo de pagamento](../../backend/tests/payment_lifecycle.test.js) |
| LOC-08 | ARE-01, ARE-17, MAS-01, MAS-06 | Repetir login depois de expiração ou troca de papel com as telas já abertas. Conferir redirecionamento e atualização do acesso dos três perfis do painel e do Master. Exercitar o limite de equipe pelo formulário. | Não autorização e revogação já têm automação. [Sessões Master](../../backend/tests/master_sessions.test.js) · [Guarda de sessão](../../frontend/tests/SessionGuard.test.tsx) |
| LOC-09 | ARE-02, MAS-02 | Abrir dashboards em base vazia e simular falha de uma consulta. Conferir informação exibida, indicadores restantes e atualização após a recuperação. | Totais do painel, métricas do Master e atividade. [Painel](../../frontend/tests/AdminDashboard.test.tsx) · [Master](../../frontend/tests/MasterDashboard.test.tsx) |
| LOC-10 | ARE-03, OPE-02 | Enviar capa válida no painel e abrir o portal para conferir a imagem e sua persistência. Repetir com tipo ou limite inválido e confirmar que a capa anterior permanece. | Componente de upload e preservação de dados na API. [Capa e dados](../../frontend/tests/AdminArenaConfiguracoes.test.tsx) |
| LOC-11 | ARE-06, ARE-07 | Disputar o mesmo horário entre uma reserva manual do gestor e o portal. Tentar cadastrar o atleta durante falha temporária e repetir sem duplicidade. | Concorrência entre dois atletas e cadastro rápido com sucesso no Edge. [Agenda](../../backend/tests/functional_e2e.test.js) |
| LOC-12 | ARE-08, ARE-09, ARE-10 | Alterar prazo de alerta e confirmar efeito na Agenda e no Caixa. Recuperar após perda de conexão e conferir que um evento gera um aviso e que QR pendente ainda não gera confirmação. | Cancelamento por e-mail, aviso em tempo real e limite de contexto nos componentes. [Avisos](../../frontend/tests/ArenaActivityNotifications.test.tsx) |
| LOC-13 | ARE-11, ARE-16, ARE-18, ARE-20 | Usar intervalos inválidos, filtros e paginação com volume suficiente. Comparar totais, ordem e CSV completo no navegador, inclusive período vazio e caracteres especiais. | CSV do Caixa e relatórios no Edge, limites e paginação dos relatórios na API. [Limites](../../backend/tests/report_limits.test.js) |
| LOC-14 | ASS-02, ASS-04, ASS-06 | Interromper a tela de pagamento da mensalidade, reabrir a mesma tentativa, deixar vencer e repetir. Conferir fatura, única baixa, competência e virada de mês sem cobrança sobreposta. | Pagamento inicial no Edge e regras de calendário, adiantamento e tentativas na API. [Calendário](../../backend/tests/saas_calendar.test.js) · [Adiantamento](../../backend/tests/tenant_assinatura_adiantamento.test.js) |
| LOC-15 | MAS-03, MAS-04, MAS-05, MAS-09 | Aplicar filtros e paginação com várias arenas, conferir a mesma fatura no detalhe e no financeiro e reconciliar uma divergência controlada. Verificar o evento resultante na tela de auditoria global. | Baixa, exportação, alteração de arena e filtro da auditoria global no Edge. Conciliação e autoria de eventos em API e componente. [Financeiro](../../backend/tests/master_billing_operations.test.js) · [Auditoria](../../backend/tests/master_arena_audit.test.js) |
| LOC-16 | MAS-07, MAS-08 | Agendar um comunicado e provocar entrega parcial. Reenviar apenas os destinatários com falha pela tela do Master. Testar configuração inválida e impedir gravação parcial. | Agendamento e reenvio na API, entrega SMTP local e comunicado ativo no Edge. [Comunicados](../../backend/tests/master_stage4.test.js) · [Operação](../../tests/operacao.test.cjs) |
| LOC-17 | ATL-13, ASS-04, OPE-09 | Depois dos retestes dos PDFs e do Escape, verificar impressora física e navegador móvel real, leitor de tela, foco, formulários e navegação nas rotas centrais. | Saída PDF analisada, viewport móvel no Edge e teste da navegação entre abas por teclado. [Matriz anterior](CENARIOS_QA_2026-12-14.md) |

## Homologação dependente do ambiente de destino

| ID | Fluxos | Caso a verificar |
| --- | --- | --- |
| EXT-01 | ATL-04, OPE-07 | Consentir e recusar Google no domínio oficial, criar ou vincular conta de teste e voltar à arena correta. Existe aprovação anterior em ambiente isolado. |
| EXT-02 | CAD-04, ATL-05, ARE-10, MAS-06, MAS-07, OPE-07 | Receber e abrir links de convite e recuperação e conferir remetente, URL e entrega de e-mails transacionais em caixa autorizada no domínio oficial. |
| EXT-03 | ATL-08, ARE-13, ARE-14, ASS-04, OPE-06 | No sandbox autorizado, repetir autorização OAuth e Pix de reserva e mensalidade com recebedores definidos. Confirmar entrega do webhook pelo provedor, baixa única e estorno onde aplicável. |
| EXT-04 | ATL-11, OPE-05, OPE-06 | Validar cartão no checkout de destino com webhook entregue pelo provedor e estados aprovado, recusado e pendente. A recuperação após resposta perdida é RT-06. |
| EXT-05 | ARE-15 | Completar ensaio da maquininha Point somente quando habilitada, com terminal de teste e escopo autorizado. A credencial anterior recebeu HTTP 403. |
| EXT-06 | OPE-01, OPE-02, OPE-04, OPE-05 | Conferir saúde, proxy, TLS, rotas recarregadas, uploads, rotinas agendadas, alertas e reinício com fila em instância publicada. |
| EXT-07 | OPE-03, OPE-10 | Restaurar uma cópia representativa dos volumes em destino isolado, conferir arquivos, chaves, retenção, alertas e tempo de recuperação. |

[Histórico de homologação externa](../planejamento/HOMOLOGACAO_EXTERNA_2026-09-22.md) · [Checklist de implantação](../operacao/DEPLOYMENT_CHECKLIST.md)
