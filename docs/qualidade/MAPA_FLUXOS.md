# Mapa de fluxos do Arenix

Inventário atualizado em 14/12/2026 a partir de `e3f4375`, na branch `simulacao-final`. Foram conferidos os pontos de entrada do site, do portal do atleta, do painel da arena e do Admin Master, além das rotinas do servidor. O [índice da API](#índice-das-rotas-da-api) reúne 142 operações declaradas, contando a rota de saúde e as rotas de compatibilidade. Cada linha abaixo representa um fluxo com variantes que podem ser executadas e registradas pelo mesmo identificador.

O [diagnóstico de cobertura](COBERTURA_ATUAL_E_LACUNAS.md) registra o inventário e a rodada anterior. A [execução das frentes e da homologação](EXECUCAO_FRENTES_E_HOMOLOGACAO.md) atualiza os resultados e as pendências por cenário. A [fila de retestes](FILA_RETESTES.md) reúne as falhas observadas e os critérios para verificar cada correção.

## Cadastro comercial e entrada na arena

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| CAD-01 | Site público, planos mensais e anuais, contato comercial e links legais | Valores e recursos coincidem com o catálogo vigente. A escolha de plano chega ao checkout certo. O CTA Enterprise e os links legais são conferidos com a configuração de cada ambiente. |
| CAD-02 | Cadastro público aberto, fechado, formulário incompleto, e-mail repetido e duplo envio | O checkout explica a disponibilidade e os termos antes de concluir. Um envio válido cria um responsável e uma arena. Repetições e falhas deixam o cadastro consistente. |
| CAD-03 | Cadastro com trial ativo, desligado, prazo zero e prazo diferente de 14 dias | Site, checkout, primeira tela e fatura refletem a mesma configuração. A oferta fixa de 14 dias identificada na análise do trial entra como regressão. |
| CAD-04 | Convite Master, falha de envio, reenvio, ativação e link expirado ou usado | O responsável correto consegue ativar e entrar. Reenvio invalida o link anterior. Comparar acesso e prazo com o cadastro direto, incluindo demora para aceitar e trial desligado. |
| CAD-05 | Acesso inicial do gestor, primeiro pagamento e arena suspensa | O destino após login corresponde ao estado da arena e à permissão do perfil. Verificar pagamento, retorno ao painel e comportamento do portal público. |
| CAD-06 | Cadastro genérico de cliente pela API e acesso à conta | Conferir criação como Cliente, e-mail repetido, rejeição de perfis fora do cadastro público e login com a conta criada. Testar também o cadastro vinculado a uma arena em ATL-03. |

## Portal do atleta

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| ATL-01 | Link compartilhado, acesso direto, endereços alternativos e slug inválido | Abre a arena correta com capa, contatos e horários. Conferir recarga, link antigo, arena suspensa e retorno quando o endereço é inválido. |
| ATL-02 | Filtros de modalidade, quadra, data e horário | Grade pública respeita fuso, horários de abertura, configurações da quadra, reservas e bloqueios. Conferir mudança de dia e ausência de horários. |
| ATL-03 | Cadastro, login por senha, saída e sessão entre arenas | A conta funciona nas arenas disponíveis, mantendo reservas e dados com o titular. Conferir e-mail repetido, senha inválida, sessão expirada e navegação entre arenas. |
| ATL-04 | Entrar com Google, criar ou vincular identidade, consentimento recusado | O usuário retorna à arena de origem com a conta correta. Conferir fluxo de identidade simulada e, quando habilitado, callback e login real no destino. |
| ATL-05 | Recuperação de senha com código, expiração, reenvio, nova senha | O código válido funciona uma vez e o login aceita a nova senha. Verificar geração e entrega do e-mail. |
| ATL-06 | Perfil, atualização de dados, troca de senha e exclusão da conta | Os dados persistem ao recarregar. A exclusão revoga o acesso e preserva os registros aplicáveis. |
| ATL-07 | Reserva autenticada ou de visitante, um ou vários horários e concorrência | Preço e disponibilidade são recalculados no servidor. Só uma tentativa ocupa o mesmo horário. Grupos, sessão do visitante e retorno pelo navegador permanecem consistentes. |
| ATL-08 | Pix dinâmico, Pix por chave com confirmação manual e arena sem pagamento online | O portal apresenta a opção configurada. Conferir QR, copia e cola, recarga, retomada, expiração, pagamento pendente, confirmação no caixa e alternativa de WhatsApp quando exibida. |
| ATL-09 | Minhas Reservas, detalhe, status e comprovante | Exibe a reserva, o saldo e o comprovante corretos. Conferir filtros e histórico, titularidade e telas legadas `/portal` e `/portal/novo-agendamento`. |
| ATL-10 | Cancelamento pelo atleta ou visitante, antes e depois do pagamento | A reserva, o horário e o financeiro mudam juntos. Conferir cancelamento pendente, estorno, repetição e confirmação que chega durante o cancelamento. |
| ATL-11 | Cartão online no portal, quando habilitado | Verificar formulário e retorno de aprovado, recusado e pendente, recuperação da reserva e ausência de baixa duplicada. Usar provedor de teste. |
| ATL-12 | Portal de compatibilidade e retomada de uma reserva existente | Abrir `/v/:slug`, `/portal` e `/portal/novo-agendamento`. Conferir a grade alternativa, redirecionamento por perfil, histórico, início de pagamento e retorno ao portal principal. Comparar com acesso direto a `/arena/:slug` e `/athlete/arena/:slug`. |
| ATL-13 | Comprovante da reserva e impressão ou PDF | Com pagamento aprovado, abrir o comprovante em Minhas Reservas e conferir dados de quadra, horários e valor e a saída de impressão. Testar acesso a reservas pendentes ou canceladas. |

## Painel da arena

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| ARE-01 | Login, logout, recuperação e troca de senha da equipe | Administrador, gerente e recepcionista têm o acesso correto. Conferir sessão vencida, senha alterada, usuário inativo e arena suspensa. |
| ARE-02 | Dashboard e atividade recente da equipe | Indicadores batem com a Agenda e o Caixa. Conferir períodos, estado vazio, falha parcial e recuperação. |
| ARE-03 | Configurações da arena, capa e compartilhamento | Alterações de nome, contato, fuso, endereço, horários e intervalo persistem e chegam ao portal. Conferir upload inválido, copiar link e destino do WhatsApp. |
| ARE-04 | Cadastro, edição, ativação, desativação e exclusão de quadra | Grade e portal refletem status, modalidades, preços e horários. Conferir limites do plano e quadras com reservas existentes. |
| ARE-05 | Agenda diária e semanal, filtros, detalhes e próxima reserva | A grade corresponde às reservas e aos saldos. Conferir navegação entre datas, quadras indisponíveis e atualização sem perder o contexto. |
| ARE-06 | Reserva manual, cliente novo ou existente, horários e conflitos | A reserva aparece nas telas vinculadas com cliente, grupo e valor corretos. Conferir conflito simultâneo com o portal e falha durante o cadastro. |
| ARE-07 | Bloqueios e desbloqueios completos ou por horário | A indisponibilidade aparece no painel e no portal. Conferir sobreposição com reservas, divisão de intervalos e rota de compatibilidade em uso. |
| ARE-08 | Cancelamento pela equipe, motivos e estatísticas | Confirma motivo, trata o saldo e reflete o estado na Agenda, no Caixa e nos relatórios. Conferir edição, remoção e uso anterior de motivos locais e globais. |
| ARE-09 | Avisos de reserva e pagamento nas telas do painel | Conferir um aviso por grupo, nenhum aviso financeiro para QR pendente, último pagamento em destaque, retomada após perda de conexão e clique para abrir a Agenda. A mensalidade fica no fluxo de assinatura. |
| ARE-10 | Preferências de e-mail da arena e alerta de pagamento | Conferir persistência após recarga e efeito real dos controles de reserva, cancelamento, pagamento e prazo. Avaliar separadamente o que é gravado e o que produz envio ou alerta. |
| ARE-11 | Clientes, filtros, detalhes, edição, arquivamento e reativação | Histórico, status, saldo e valores continuam corretos. Conferir ação de exclusão disponível, dependências e recuperação de um cliente arquivado. |
| ARE-12 | Caixa, consulta de reservas, pagamentos manuais e descontos | Pagamentos totais e parciais, descontos e arredondamento em reais batem com a Agenda e os relatórios. Conferir valor inválido, acima do saldo e cliques concorrentes. |
| ARE-13 | Gateway, credenciais e OAuth do Mercado Pago | Conectar, conferir a conta recebedora, testar recusa e falha de configuração, desconectar com reautenticação e confirmar o efeito no checkout. |
| ARE-14 | Cobrança de reserva pelo gestor, recuperação, diagnóstico e estorno | Conferir emissão por modo configurado, consulta, QR vencido, aprovação, divergência, estorno manual ou online e reflexo no saldo. |
| ARE-15 | Cartão e maquininha no painel, quando habilitados | Conferir dispositivo, cobrança, erro do provedor, estado pendente e atualização do Caixa. Separar lançamento manual de venda processada pelo gateway. |
| ARE-16 | Relatórios e CSV | Executar faturamento, ocupação, reservas, inadimplência, cancelamentos, formas de pagamento, horários de pico e clientes. Conferir período, paginação, ausência de dados, totais e CSV onde oferecido. |
| ARE-17 | Equipe, papéis, limites, edição, desativação e transferência | Conferir lista e atividade, permissões antes e depois da mudança, reautenticação e revogação de sessões. |
| ARE-18 | Auditoria da arena | Ações relevantes aparecem com autor, data e arena correta. Conferir filtros disponíveis, acesso por perfil e falha de consulta. |
| ARE-19 | Comunicados recebidos no painel | O destinatário vê o comunicado em vigor. Conferir público-alvo, expiração e navegação no sino ou aviso. |
| ARE-20 | Exportação CSV do Caixa | Conferir linhas, colunas e valores com filtros de período e status, arquivos vazios e leitura por planilha. A exportação dos relatórios segue ARE-16. |

## Trial, assinatura e faturamento SaaS

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| ASS-01 | Trial ativo, prazo curto ou longo, convite e alteração global | Data, dias restantes, barra de progresso e acesso respeitam o prazo efetivo da arena. Conferir a virada no fuso de cobrança e o impacto da mudança global sobre cadastros existentes. |
| ASS-02 | Fim do trial, primeira fatura, lembretes, tolerância e bloqueio | Verificar quando o usuário é avisado, quando aparece a primeira cobrança e quando cada acesso muda. Conferir conta sem pagamento, ciclo completo, portal e reservas já confirmadas. |
| ASS-03 | Plano atual, limites, cobertura, próximas datas e histórico de faturas | Valores, datas, status e limites correspondem ao plano e à situação no servidor, inclusive na ausência de faturas. |
| ASS-04 | Pix de mensalidade, restauração da tentativa, liquidação e recibo | O QR corresponde à fatura e ao recebedor corretos. Conferir expiração, confirmação, visualização e impressão do recibo, além de reativação quando a causa do bloqueio foi resolvida. |
| ASS-05 | Mudança de plano ou ciclo mensal/anual | Conferir preço confirmado, limites, retenção do plano enquanto falta pagamento, aplicação única após confirmação e efeito sobre o trial e o vencimento. |
| ASS-06 | Adiantamento, renovação, vencimento em fim de mês e estorno | Conferir competência, cobertura e vencimentos sem sobreposição, ciclo perdido e retorno após falha. Repetir pagamento e estorno com a mesma referência. |

## Admin Master

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| MAS-01 | Login Master, senha, recuperação, sessões e acesso por perfil | Só o SuperAdmin entra no Master. Conferir sessão, troca de senha, recuperação e separação do acesso ao painel de arena. |
| MAS-02 | Dashboard e métricas de arenas, trial e financeiro | Totais e períodos correspondem aos registros. Conferir arena excluída, filtragem por condição e painel com consulta parcial indisponível. |
| MAS-03 | Lista, filtros, detalhe, edição e mudança de plano da arena | Arena, responsável, trial, faturas e histórico exibidos correspondem ao registro. Conferir filtros, paginação, falha de gravação e criação por CAD-04. |
| MAS-04 | Bloqueio, reativação, remoção e inspeção da arena | Conferir reautenticação, impacto no painel e portal, motivo registrado e diferença entre liberar acesso e liquidar dívida. |
| MAS-05 | Financeiro, filtros, CSV, baixa manual e conciliação | Fatura por arena e listagem geral batem. Conferir fatura pendente, paga, atrasada, divergente, tentativa reanalisada e bloqueio por inadimplência disparado pelo Master. |
| MAS-06 | Usuários, acessos, alteração de status e redefinição de senha | Conferir permissão, registro de acesso, envio e uso único do link de redefinição, revogação das sessões e auditoria. |
| MAS-07 | Comunicados imediatos, agendados, públicos e destinatários específicos | Conferir painel, e-mail, entrega, reenvio de falhas e remoção. O reenvio preserva entregas já concluídas. |
| MAS-08 | Configurações de trial, abandono, planos, motivos e manutenção | As mudanças são refletidas no local certo. Conferir entrada inválida, gravação parcial, manutenção e mensagem ao usuário. |
| MAS-09 | Credenciais do gateway e auditoria global | Conferir configuração e remoção de credenciais autorizadas, mascaramento de valores e rastreabilidade de alterações e ações do Master. |

## Operação, integrações e comportamento transversal

| ID | Fluxo e variantes | Resultado a conferir |
| --- | --- | --- |
| OPE-01 | Inicialização, provisionamento, migrações e saúde | Instância nova e banco existente iniciam corretamente. A saúde reflete indisponibilidade e recuperação. Conferir configurações de ambiente inválidas. |
| OPE-02 | Build do painel e portal, endereços diretos, proxy, TLS e uploads | Rotas, recarga, arquivos e domínios funcionam na topologia de destino. Conferir tipos de arquivo e links legais com os builds publicados. |
| OPE-03 | Backup, restauração, volumes e chaves | Em ambiente isolado, recuperar banco, uploads, sessões ou novo login e acesso a dados protegidos com a chave correspondente. Conferir agenda, retenção e monitoramento no destino. |
| OPE-04 | Rotinas de faturamento, vencimentos, inadimplência e cadastros abandonados | Conferir recuperação de ciclos, execução repetida, proteções dos cadastros com atividade e efeito do fuso. |
| OPE-05 | Fila de conciliação e comunicados agendados | Conferir execução depois de falha transitória, repetição de tentativas, recuperação de estado e ausência de baixa ou entrega duplicada. |
| OPE-06 | Webhooks, Pix e estornos de reserva e mensalidade | Validar cada recebedor, referências distintas, valor, estados pendente/aprovado/estornado e reentrega. Conferir a integração local, o sandbox Orders e o destino autorizado conforme a configuração. Verificar que as simulações de reserva e mensalidade ficam indisponíveis em produção. |
| OPE-07 | Entrega de e-mail, Google e Mercado Pago no endereço de destino | Testar apenas os recursos habilitados, com links e callbacks corretos e contas de teste. Registrar separadamente o resultado local e o do provedor. |
| OPE-08 | Isolamento e permissões | Com duas arenas e todos os perfis, conferir acessos próprios e bloqueio de ações fora da própria arena ou papel. Incluir sessões revogadas, reautenticação e validação de origem nas operações aplicáveis. |
| OPE-09 | Navegação, acessibilidade e recuperação de falhas | Conferir desktop e celular, teclado, foco em formulários e diálogos, recarga, conexão interrompida, ausência de resultados e retomada sem perder dados ou repetir ações. |
| OPE-10 | Operação manual de segredos, migração de dados e manutenção de arquivos | Em cópia isolada, conferir rotação de chaves, leitura de credenciais já gravadas, consistência das migrações e quarentena de uploads. Checar relatórios e simulações antes de qualquer aplicação de correção. |

## Telas, abas e fluxos sem uma rota própria

Os caminhos abaixo cruzam as [rotas React](../../frontend/src/App.tsx), o [aplicativo do atleta](../../tela%20cliente/src/App.tsx) e o [roteamento dos builds no servidor](../../backend/src/middlewares/spaFallback.js). Cada linha deve ser aberta pela navegação normal e também por endereço direto quando aplicável.

| Caminho | Entradas e ações a conferir | Fluxos |
| --- | --- | --- |
| `/` | Navegação por seções, alternância mensal/anual, botões de plano, entrada, Enterprise e rodapé legal. | CAD-01, CAD-03 |
| `/login` | Credenciais, recuperação, entrar como gestor ou cliente e destino por perfil e estado da arena. | CAD-05, ARE-01, ATL-12 |
| `/cadastro` | Plano da URL, dados da arena e responsável, aceite legal, validação e retorno pós-cadastro. | CAD-01 a CAD-03, CAD-05 |
| `/master-login` | Entrada própria do Master, sessão já aberta e recusa de perfis de arena. | MAS-01 |
| `/esqueci-senha` | Envio e resposta da solicitação de recuperação do painel. | ARE-01, MAS-01 |
| `/redefinir-senha` | Recuperação por link, convite e redefinição iniciada pelo Master. | CAD-04, ARE-01, MAS-01, MAS-06 |
| `/arena/:slug` | Link público na origem servida pelo Express e rota equivalente no painel em desenvolvimento. Comparar a interface resolvida e o comportamento de reserva em cada entrada. | ATL-01, ATL-02, ATL-07 a ATL-10, OPE-02 |
| `/v/:slug` | Grade pública alternativa, seleção, formulário de agendamento e Pix. | ATL-12 |
| `/athlete` | Abertura do build do atleta sem slug explícito e comportamento com arena ausente. | ATL-01, OPE-02 |
| `/athlete/arena/:slug` | Tela oficial do atleta, login, perfil, seleção, checkout, modais de pagamento, histórico, comprovante e cancelamento. | ATL-01 a ATL-11, ATL-13 |
| `/portal` | Histórico autenticado de compatibilidade, pagamentos pendentes, saída e novo agendamento. | ATL-09, ATL-12 |
| `/portal/novo-agendamento` | Encaminhamento para o portal da arena e comportamento quando falta slug. | ATL-12 |
| `/admin` | Redirecionamento inicial, bloqueio, manutenção, regularização e saída. No layout, conferir menu móvel, Portal do Cliente, comunicados e avisos operacionais. | CAD-05, ARE-01, ARE-03, ARE-09, ARE-19, MAS-08, OPE-09 |
| `/admin/dashboard` | Indicadores, período, atalhos e atividades recentes. | ARE-02 |
| `/admin/reservas` | Dia e semana, filtros de quadra, detalhe, reserva manual, bloqueio, cancelamento e acesso pelo aviso. | ARE-05 a ARE-09 |
| `/admin/clientes` | Busca, filtros, formulário, detalhe, histórico, edição e arquivamento. | ARE-11 |
| `/admin/pagamentos` | Caixa, filtros, exportação, baixa manual, pagamentos parciais, desconto, Pix, cartão, maquininha e estorno. | ARE-12, ARE-14, ARE-15, ARE-20 |
| `/admin/relatorios` | Oito relatórios, período, filtros, conteúdo e exportações de cada um. | ARE-16 |
| `/admin/assinatura` | Visão do plano, trial, limites, troca de plano e ciclo, Pix, histórico completo e recibo. | ASS-01 a ASS-06 |
| `/admin/plano` | Redirecionamento de compatibilidade para Assinatura. | ASS-03 |
| `/admin/configuracoes` | Seis abas com valores, validações, mudança de aba e recarga. | ARE-03, ARE-04, ARE-08, ARE-10, ARE-13, ARE-15, ARE-17 |
| `/admin/auditoria` | Acesso de administrador, histórico e filtros disponíveis. | ARE-18 |
| `/admin/*` | Rota interna desconhecida, retorno ao Dashboard com a proteção do painel. | ARE-01, OPE-09 |
| `/master` | Redirecionamento ao Dashboard, barreira por perfil, navegação e saída. | MAS-01 |
| `/master/dashboard` | Métricas, períodos, estados vazios e falhas parciais. | MAS-02 |
| `/master/arenas` | Busca, filtros, criação, abrir portal, detalhe, bloqueio e remoção. | CAD-04, MAS-03, MAS-04 |
| `/master/arena-detalhe?id=…` | Abas Dados cadastrais, Financeiro, Usuários da arena e Logs de auditoria. Conferir ausência de ID, ID inexistente, convite, edição e status. | CAD-04, MAS-03 a MAS-06, MAS-09 |
| `/master/financeiro` | Consulta e CSV de faturas, baixa, conciliação e edição dos planos e preços. | MAS-05, MAS-08 |
| `/master/usuarios` | Busca, filtros, últimos acessos, envio de link e alteração de status. | MAS-06 |
| `/master/comunicacao` | Mensagem direta, publicação imediata ou agendada, banners, histórico, entregas e reenvio. | MAS-07 |
| `/master/auditoria` | Logs, sessões ativas e troca da senha do Master. | MAS-01, MAS-09 |
| `/master/configuracoes` | Abas Geral, Gateway de Pagamento, Motivos de Cancelamento e Manutenção. | MAS-08, MAS-09 |
| `*` | Redirecionamento geral do painel para a home. Conferir 404 para ativos e caminhos desconhecidos do atleta no servidor. | OPE-02, OPE-09 |

| Aba de configuração da arena | Ações a executar | Fluxos |
| --- | --- | --- |
| Quadras | Criar, editar, configurar horários e valores por modalidade, ativar, desativar e excluir. | ARE-04 |
| Usuários | Criar, editar, acessar limites, ativar, desativar e transferir administração. | ARE-17 |
| Pagamentos | Habilitar modos de Pix, configurar conta e dispositivo, conectar e desconectar Mercado Pago. | ARE-13, ARE-15 |
| Notificações | Carregar e salvar opções de e-mail para reserva, cancelamento e pagamento e prazo de alerta. Provocar cada evento e observar o efeito. | ARE-10 |
| Cancelamentos | Conferir estatísticas, motivos globais e criação, edição e remoção de motivos locais. | ARE-08 |
| Arena | Editar apresentação, endereço e contato, capa, horários, fuso, intervalos e link público. | ARE-03 |

## Rotinas fora da navegação

| Entrada ou gatilho | O que executar e observar | Fluxos |
| --- | --- | --- |
| Inicialização do servidor e provisionamento do Master | Instância nova, configuração inválida, base existente, migrações repetidas e indisponibilidade. | OPE-01 |
| Cron de comunicados a cada minuto | Publicação na hora marcada, público correto, falha de envio e reenvio registrado. | MAS-07, OPE-05 |
| Cron financeiro à meia-noite | Executar individualmente geração de faturas, aviso de vencimento, bloqueio, limpeza de cadastros abandonados e conciliação. Conferir relógio, recuperação e efeitos por arena. | ASS-02, ASS-06, OPE-04, OPE-05 |
| Conciliação periódica a cada cinco minutos | Conferir tentativas pendentes, recuperação, reentrega e efeitos financeiros uma única vez. | OPE-05, OPE-06 |
| Consultas periódicas do painel e do atleta | Atualização da Agenda, dos avisos, do sino, do estado da reserva e dos pagamentos após recarga ou retorno à aba. | ATL-02, ATL-08, ARE-05, ARE-09, ARE-19, ASS-04 |
| E-mails transacionais | Convite, ativação, recuperação, redefinição pelo Master, preferências da arena, lembretes de fatura e comunicados. Conferir aceitação para envio, entrega e destino de links. | CAD-04, ATL-05, ARE-01, ARE-10, ASS-02, MAS-06, MAS-07, OPE-07 |
| Builds estáticos, imagens e proxy | Compilar painel e atleta, abrir rotas diretas, testar imagens válidas e inválidas e conferir a origem publicada. | ARE-03, OPE-02 |
| Backup, restauração, diagnóstico local e monitoramento | Ensaio de backup e recuperação, verificação de saúde e da configuração efetiva, acompanhamento de filas e de disco. | OPE-01, OPE-03, OPE-04, OPE-05 |
| Rotação, migração, auditoria de dados e quarentena | Conferir scripts operacionais em cópia, registros afetados e recuperação quando a execução falhar. | OPE-10 |

O repositório também contém código sem entrada ativa de produto. Foram identificados componentes administrativos fora da árvore de rotas e o middleware de cadastro de segundo fator sem montagem nas rotas atuais. Esses itens ficam registrados como código presente cuja disponibilidade não foi demonstrada. Cartão, maquininha, Google, Orders em sandbox e simulações têm caminhos montados e entram nos cenários condicionados à configuração.

## Preparação da rodada de testes

Usar uma instância isolada com duas arenas, um Master, administrador, gerente, recepcionista, dois atletas e um visitante. Preparar reservas simples e em grupo, bloqueios de horário, pagamentos em estados diferentes e arenas em trial, sem trial e suspensas. Nas regras de data, controlar o relógio ou usar as fixtures das suítes. Priorizar cadastro, trial, agenda, Pix e isolamento antes das demais funções por abrangerem acesso, disponibilidade e dinheiro.

Registrar por ID o cenário, perfil, condição inicial, ambiente, resultado esperado, resultado observado e evidência. Usar os estados **Pendente**, **Passou**, **Falhou** ou **Depende de integração**. Os fluxos deste roteiro começam como pendentes na rodada atual. A cobertura anterior ajuda a escolher o comando e a identificar lacunas. [Suítes e comandos](../../tests/README.md) · [Checklist de destino](../operacao/DEPLOYMENT_CHECKLIST.md)

## Rodada acompanhada no Edge

Execução sequencial no navegador visível em 14/12/2026, com painel e portal locais, base SQLite em memória e respostas de Pix e e-mail simuladas. Os 11 testes automatizados das duas suítes funcionais passaram. A aprovação vale para o comportamento descrito na linha. As demais variantes dos 64 fluxos continuam pendentes até terem evidência própria.

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor com senha incorreta e depois válida, consulta de clientes e saída com sessão revogada. | ARE-01, ARE-11 | Testado e aprovado |
| Ticket, saldo e histórico em reais de uma reserva de três horas na ficha do cliente. | ARE-11 | Testado e aprovado |
| Exportação CSV de reservas do período pelo relatório do gestor. | ARE-16 | Testado e aprovado |
| Pix por chave de R$ 300 aparece pendente na Agenda e é lançado uma vez em centavos após conferência. | ATL-08, ARE-05, ARE-12, ARE-14 | Testado e aprovado |
| Pedido de recuperação do atleta, uso do código simulado, alteração de senha e novo login. | ATL-05 | Testado e aprovado com e-mail simulado |
| Atleta autenticado reserva, gera Pix dinâmico e pede cancelamento enquanto a cobrança aguarda confirmação. | ATL-03, ATL-07, ATL-08, ATL-10 | Testado e aprovado com provedor simulado |
| Visitante reserva sem conta e só consegue consultar o grupo da própria compra. | ATL-07, OPE-08 | Testado e aprovado |
| Gestor copia o link, atleta reserva e paga, e o painel recebe os avisos e confirma o saldo na Agenda sem recarregar. Conferidas baixa única e ausência dos eventos na outra arena. | ARE-03, ATL-01, ATL-02, ATL-07 a ATL-09, ARE-05, ARE-09, OPE-06, OPE-08 | Testado e aprovado com provedor simulado |
| Atleta cancela uma reserva paga, recebe o estorno simulado e o horário volta a ficar disponível. | ATL-10, ARE-14, OPE-06 | Testado e aprovado com provedor simulado |
| Master cria e edita arena, registra baixa manual, consulta o acesso de um usuário, trata falha no reenvio do convite e confirma ativação e login pelo link novo. O link anterior é recusado. A tela de comunicação valida data passada e aceita agendamento futuro. | CAD-04, MAS-03, MAS-05 a MAS-07 | Testado e aprovado com e-mail simulado |
| Checkout fechado recusa cadastro. Com trial ativo, o usuário segue ao Dashboard e a arena inicia sem fatura. Com trial desligado, vai à tela de Assinatura com uma única fatura pendente. Cadastro duplicado é recusado. | CAD-02, CAD-03, CAD-05 | Testado e aprovado para criação, fatura e redirecionamento |
| Oferta do checkout com trial desligado. A execução clicou em **Criar conta e começar grátis**, e a arena criada foi enviada à Assinatura com mensalidade pendente. | CAD-03 | Testado e reprovado para a comunicação da oferta |

A suíte de checkout passa porque valida criação, fatura e redirecionamento e ainda usa o botão com o texto atual para enviar o formulário. O resultado reprovado nessa última linha é da conferência da oferta exibida ao cliente.

**Correção pendente · CAD-03** — Fazer a oferta da página pública e do checkout seguir o trial configurado no Master. Com o trial desligado, informar a exigência de pagamento antes do cadastro. Com o trial ligado, exibir o prazo real. Retestar com trial desligado, duração zero e duração diferente de 14 dias.

O Vite registrou erros de busca durante algumas transições. As asserções dos 11 testes passaram, e a causa desses registros ficou sem confirmação nesta rodada.

Evidência executável em [functional_e2e.test.js](../../backend/tests/functional_e2e.test.js) e [master_final_browser.test.js](../../backend/tests/master_final_browser.test.js).

Para repetir com a janela visível, use PowerShell na raiz do projeto.

```powershell
$env:ARENIX_E2E_VISIBLE = '1'
$env:MASTER_BROWSER_ARTIFACTS_DIR = Join-Path $env:TEMP ('arenix-master-visible-' + [guid]::NewGuid())
npm.cmd run test --prefix backend -- tests/functional_e2e.test.js tests/master_final_browser.test.js --reporter=verbose
Remove-Item Env:ARENIX_E2E_VISIBLE, Env:MASTER_BROWSER_ARTIFACTS_DIR
```

## Continuação no Edge

Foram aprovados 12 cenários adicionais no Edge visível. A rodada repetiu apenas os cenários novos e usou o mesmo banco isolado da primeira execução.

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Abrir e baixar um CSV para cada aba de Faturamento, Ocupação, Inadimplência, Cancelamentos, Formas de Pagamento, Horários de Pico e Top Clientes. | ARE-16 | Testado e aprovado em sete testes. Filtros, totais e paginação têm verificações próprias. |
| Exportar o Caixa, abrir o arquivo e conferir cabeçalho de valores, cliente e quadra da arena, com exclusão do cliente da outra arena. | ARE-20, OPE-08 | Testado e aprovado |
| Alterar a confirmação de reserva por e-mail e conferir a preferência após recarregar a tela. | ARE-10 | Testado e aprovado para persistência. O envio continua pendente no navegador. |
| Editar o nome no perfil do cliente e conferir o valor após recarregar o portal. | ATL-06 | Testado e aprovado para edição de nome. |
| Abrir o Dashboard do Master e conferir na API e na tela o número de arenas da base de teste. | MAS-02 | Testado e aprovado para o total de arenas. |
| Alterar a duração do trial no Master para 21 dias e conferir o valor armazenado e a interface após recarregar. | MAS-08 | Testado e aprovado para persistência. A oferta pública permanece na correção CAD-03. |

As verificações complementares de API e serviços passaram em 66 testes. Elas cobrem calendário SaaS, fila de conciliação, rotinas críticas de cobrança, bootstrap, caminhos de execução, rotação de segredos, limites dos relatórios, autenticação do atleta e métricas do Master. Os cenários de interface acima foram executados separadamente.

## Gestão de arenas, quadras e clientes no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor cadastra quadra com modalidade e preço de R$ 150,00. A quadra aparece no painel e no portal, e o preço fica gravado em centavos. | ARE-04, ATL-02 | Testado e aprovado para cadastro e publicação. |
| Gestor arquiva o cliente, encontra o cadastro na aba Arquivados e reativa com as duas reservas preservadas. | ARE-11 | Testado e aprovado |
| Master bloqueia e reativa uma arena de teste com confirmação por senha e registro de auditoria das duas ações. | MAS-04, MAS-09 | Testado e aprovado para bloqueio e reativação. |
| Master exporta o Financeiro e confere a fatura pendente da arena de teste no CSV, com suas colunas e valor. | MAS-05 | Testado e aprovado após preparar a fatura de teste com um plano válido. |
| Cliente confirma a exclusão no portal. A API exige senha, enquanto a confirmação da tela só envia e-mail e telefone. A operação retorna 403 e a exclusão não ocorre. | ATL-06 | Testado e reprovado para exclusão de conta pelo portal. |

**Correção pendente · ATL-06** — Pedir a senha no diálogo de exclusão e enviá-la no campo esperado pela API. Retestar senha incorreta, confirmação com senha correta, encerramento de sessões e preservação do histórico com o perfil anonimizado.

Passaram também 153 testes de API e serviços em 17 suítes, incluindo quadras, horários, clientes arquivados, atividade de equipe, configurações SaaS, faturamento e auditoria Master, mudança e adiantamento de plano, pagamentos, estornos, preço e checkout de visitante. A suíte de operação passou em quatro testes, incluindo backup, restauração e configuração do serviço. Essas verificações dão evidência para a camada de serviço. A aprovação visual continua limitada aos cenários registrados nas tabelas.

Passaram 23 testes de componentes do painel para transferência de administração, configuração do gateway, formulário de bloqueio, planos e faturas, comunicados, conciliação de mensalidades, avisos operacionais e cancelamento de reservas. Esses testes usam um DOM simulado. A validação no Edge de cada jornada pendente continua registrada à parte.

## Reserva manual e bloqueio na Agenda no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor seleciona um cliente cadastrado, cria a reserva manual na Agenda e confere que o mesmo horário aparece ocupado na disponibilidade do portal. | ARE-05, ARE-06, ATL-02 | Testado e aprovado |
| Gestor bloqueia um horário com motivo na Agenda, recebe a confirmação e confere que a disponibilidade do portal reflete o bloqueio. | ARE-07, ATL-02 | Testado e aprovado para criação e publicação do bloqueio. |

## Desbloqueio, acesso e assinatura no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor libera a primeira hora de um bloqueio de duas horas e confere que a segunda segue ocupada no portal. Depois libera o restante do período. | ARE-07, ATL-02 | Testado e aprovado |
| Recepcionista abre a Agenda, é redirecionado ao tentar entrar em Assinatura e recebe recusa ao consultar o plano. | ARE-01, ASS-03, OPE-08 | Testado e aprovado |
| Gerente entra em Relatórios e é redirecionado ao tentar entrar em Auditoria. | ARE-01, ARE-16, ARE-18, OPE-08 | Testado e aprovado |
| Cliente cria uma conta pelo portal, entra com o novo cadastro e encerra a sessão pelo perfil. | ATL-03 | Testado e aprovado |
| Gestor seleciona Pro anual, confere o valor integral, gera Pix e mantém o Basic enquanto aguarda. Após aprovação simulada, o Pro anual entra em vigor e o recibo abre na tela. | ASS-03, ASS-04, ASS-05 | Testado e aprovado com Pix simulado. Foi conferida a presença do botão de impressão. |
| Master entra pela página dedicada, abre o Dashboard e encerra a sessão. A API recusa a consulta após a saída. | MAS-01 | Testado e aprovado |
| Master ativa a manutenção, o painel da arena mostra a tela de indisponibilidade e o acesso retorna ao Dashboard depois da desativação. | MAS-08, ARE-01 | Testado e aprovado para ativação e retorno do painel. |
| Master publica um alerta para a Arena A. O gestor destinatário vê a mensagem nas notificações, a Arena B não recebe o alerta e a mensagem deixa de aparecer na consulta após a remoção. | MAS-07, ARE-19, OPE-08 | Testado e aprovado para comunicado interno imediato. |
| Gestor altera o nome e o endereço da arena. Os dados persistem ao recarregar e aparecem no portal do atleta. | ARE-03, ATL-01 | Testado e aprovado para edição e publicação de nome e endereço. |
| Gestor lança R$ 40,00 e depois R$ 60,00 em dinheiro pelo Caixa. A reserva de R$ 100,00 fica quitada e aparece na aba Pagos. | ARE-12 | Testado e aprovado para baixa parcial e quitação manual. |

Os dez cenários desta rodada passaram no Edge visível, com base isolada e Pix simulado. Os testes de manutenção, comunicado e Caixa foram repetidos depois de ajustar os seletores e a navegação da automação.

## Perfil, comprovante, motivos e exclusão no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Cliente informa a senha atual, grava uma nova no perfil, sai e entra com a nova senha. | ATL-06 | Testado e aprovado para troca de senha. |
| Cliente autenticado abre a entrada de novo agendamento do portal de compatibilidade, confere o link da arena e retorna ao histórico. | ATL-12 | Testado e aprovado para a navegação autenticada. |
| Cliente abre o comprovante de uma reserva paga e o botão de PDF aciona o comando de impressão. | ATL-13 | Testado e aprovado com cobrança simulada. Foi verificado o acionamento do navegador. |
| Gestor cadastra, edita e remove um motivo local de cancelamento. | ARE-08 | Testado e aprovado para manutenção da lista de motivos. |
| Master exclui uma arena da base isolada, que sai da listagem e do portal público. A reserva histórica é preservada. | MAS-04 | Testado e aprovado para exclusão lógica. |
| Uma arena recém-criada com trial de 14 dias mostra 14 dias restantes, mas a barra indica 53% consumidos. | ASS-01 | Testado e reprovado para o progresso do trial. |

**Correção pendente · ASS-01** — Calcular o progresso a partir do início e da duração efetiva do trial da arena. Retestar o primeiro dia, o último dia e durações diferentes de 14 dias.

## Builds locais e regressão do sistema

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor edita uma quadra, desativa, reativa e pede exclusão. A quadra sai da lista e as duas reservas são mantidas pelo arquivamento. | ARE-04 | Testado e aprovado no Edge com o build do painel. |
| Gestor muda para Pro mensal, confirma o Pix simulado, consulta o recibo e aciona a impressão. | ASS-04, ASS-05 | Testado e aprovado no Edge para mudança mensal e acionamento do navegador. |
| Gestor compartilha o link canônico, atleta reserva e confirma o Pix simulado, e a Agenda do gestor recebe os avisos e a confirmação. Painel, portal e ativos compilados são servidos na mesma origem. | ATL-01, ATL-07 a ATL-09, ARE-03, ARE-05, ARE-09, OPE-02, OPE-06 | Testado e aprovado no Edge e no ensaio HTTP pós-build. |

A regressão de componentes passou em 187 testes do painel e 37 do portal. A execução final do backend sem navegador passou em 647 testes de 65 arquivos. A primeira execução encontrou um teste de reserva com data fixa que passou a cair no passado. Após ajustar as datas da suíte ao calendário de São Paulo, os 10 testes de reservas passaram. Uma repetição intermediária teve encerramentos inesperados de processos do Vitest. A execução final com um processo por vez terminou sem falhas. As regras de reserva da aplicação seguiram as mesmas.

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Alterar o preço do Pro na base isolada, abrir a página pública e seguir o botão do Pro. A API retornou R$ 123,45, a página exibiu R$ 79,99 e o checkout abriu sem identificar o plano escolhido. | CAD-01 | Testado e reprovado para preço sincronizado e seleção do plano. |
| Enviar o cadastro genérico de cliente pela API da aplicação a partir do navegador, repetir o e-mail e fazer login. | CAD-06 | Testado e aprovado para criação, duplicidade e login pela API. |
| Administrador abre o detalhe de um registro de auditoria e baixa os logs. O CSV inclui o registro da arena e exclui o da outra. | ARE-18, OPE-08 | Testado e aprovado |
| Gestor pede o adiantamento da mensalidade e reabre a cobrança. O sistema reaproveita a fatura pendente. | ASS-06 | Testado e aprovado com Pix simulado para reuso da primeira fatura. |

**Correção pendente · CAD-01** — Carregar preços públicos do catálogo e levar o identificador do plano escolhido ao checkout. Retestar a alternância mensal/anual e alterações feitas pelo Master.

## Equipe, Dashboard e acessibilidade no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Dashboard conta uma reserva do dia da arena atual e exclui a reserva da outra arena na mesma data. | ARE-02, OPE-08 | Testado e aprovado para o indicador de reservas do dia. |
| Administrador transfere a gestão para o gerente com confirmação de senha. O gerente assume o papel e a sessão anterior perde acesso. | ARE-17, OPE-08 | Testado e aprovado para transferência. |
| Tecla de seta troca a aba de Faturamento para Ocupação e mantém o foco na aba selecionada. | ARE-16, OPE-09 | Testado e aprovado para a navegação por teclado entre abas de relatórios. |
| Arena sem fatura durante o trial recebe a primeira mensalidade na expiração. Depois da tolerância e do bloqueio, o gestor vai para Assinatura e a rota pública informa que os agendamentos estão suspensos. | ASS-02, CAD-05, OPE-04 | Testado e aprovado. A rotina foi disparada em base controlada. |
| Gestor desconecta uma conta fictícia do Mercado Pago com confirmação de senha. A interface muda para desconectada e as credenciais da arena de teste são limpas. | ARE-13 | Testado e aprovado para a ação local. A autorização no provedor exige ensaio próprio. |

## Operação local e pendências de integração

| Fluxos | Evidência atual | Validação restante |
| --- | --- | --- |
| OPE-01, OPE-03 | Quatro testes de operação aprovados nesta rodada, incluindo inicialização, configuração de proxy, erros de backup e restauração do banco, dos uploads e do login em cópia isolada. | Aferir monitoramento, agenda de backups e restauração nos volumes do destino. |
| OPE-05 | A regressão local cobre execução e repetição de tarefas de conciliação, agendamento e reenvio com dados isolados. | Conferir latência e recuperação da fila em um serviço publicado com provedor configurado. |
| OPE-10 | Ensaio de quarentena em diretório temporário preservou o PNG válido e moveu o JPG corrompido e o arquivo de extensão indevida. Rotação e migração de segredos têm testes locais. | Executar sobre cópia representativa do ambiente de destino antes de qualquer aplicação operacional. |
| ATL-04, OPE-07 | Identidade Google e entrega de e-mail têm casos automatizados com respostas controladas. | Google com consentimento e URL de retorno reais, e entrega SMTP em caixa de teste autorizada. |
| ATL-11, ARE-15 | A regressão de gateway inclui respostas simuladas de cartão e terminal. | Jornada de cartão no portal e de maquininha no Caixa, com conta e terminal de teste habilitados. |
| ARE-13, OPE-06, OPE-07 | Pix local, liquidação, estorno e desconexão têm evidência com respostas simuladas. | Autorização OAuth, recebedores e webhooks no ambiente de integração. A rodada atual não enviou cobrança nem mensagem externa. |

## Cancelamento e desconto na Agenda no Edge

| Cenário executado | Fluxos | Resultado |
| --- | --- | --- |
| Gestor cancela uma reserva com motivo e observação. O registro é cancelado e o horário retorna à disponibilidade pública. | ARE-08, ATL-02 | Testado e aprovado |
| Gestor registra R$ 90,00 e informa desconto de R$ 10,00 na Agenda para uma reserva de R$ 100,00. A API recebe ambos, mas o total continua R$ 100,00 e a reserva fica como Parcial. | ARE-12 | Testado e reprovado para o desconto aplicado pelo formulário. |

**Correção pendente · ARE-12** — Integrar o desconto do formulário da Agenda à regra de desconto do backend e conferir saldo, status, auditoria e valores nos relatórios. Retestar pagamento de R$ 90,00 com desconto de R$ 10,00 em uma reserva de R$ 100,00.

Os resultados são por cenário. A matriz ampliada posterior cobre a geração de PDFs e o Escape no checkout. Impressão física, outras verificações de acessibilidade e falhas dependentes de provedores seguem como variantes próprias. [Matriz ampliada](CENARIOS_QA_2026-12-14.md)

## Rodada dos oito grupos restantes

| Fluxo | Execução | Resultado |
| --- | --- | --- |
| ATL-04 | Edge com SDK e validação de identidade simulados. A vinculação de conta existente sem senha foi recusada. Após informar a senha, o portal abriu e o vínculo foi gravado para o atleta correto. | Testado e aprovado para vinculação local. Há [evidência anterior de consentimento Google real](../planejamento/HOMOLOGACAO_EXTERNA_2026-09-22.md#início-da-homologação--22092026). Falta repetir na origem publicada. |
| ATL-11 | Checkout do atleta no Edge com respostas controladas de cartão aprovado, recusado e pendente. Ensaios separados com o componente React, os campos oficiais e credencial TEST do Mercado Pago tokenizaram os dois cartões sintéticos. | Testado e aprovado para os três estados do portal com simulação. O sandbox real confirmou aprovação e recusa. A recuperação do aprovado após perda de resposta ficou reprovada em OPE-05. |
| ARE-15 | Caixa no Edge apontou a cobrança para o dispositivo fictício e manteve a reserva pendente, sem lançar pagamento. A credencial TEST recebeu HTTP 403 na listagem Point, tanto na rota atual quanto na legada. | Testado e aprovado com Point simulado. Ensaio com terminal do provedor pendente por falta de acesso ao dispositivo de teste. [Integração Point e migração de rotas](https://www.mercadopago.com.br/developers/pt/docs/mp-point/resources/migrate-payment-intent-to-orders) |
| OPE-01 | Duas inicializações do serviço isolado em modo de produção preservaram o cadastro Master e responderam HTTP 200 em saúde. As verificações também cobriram configuração inválida e disponibilidade dos builds locais. | Testado e aprovado na instância isolada. Monitoramento do serviço publicado depende do destino. |
| OPE-03 | Dois backups concorrentes, leitura e integridade das cópias, restauração em outro diretório e conferência de upload, segredo e login Master. | Testado e aprovado na instância isolada. Agendamento e retenção no destino dependem dos volumes publicados. |
| OPE-05 | Cron do serviço entregou uma única vez o comunicado vencido ao SMTP local. A suíte também cobriu nova tentativa e deduplicação. No sandbox real de cartão, a perda simulada da resposta deixou a intenção em `unknown`. A busca por referência retornou HTTP 200 com zero resultados, mesmo com a cobrança aprovada consultável pelo ID. | Testado e aprovado para o agendamento e a fila local simulada. Testado e reprovado para recuperação do cartão aprovado pela busca real em sandbox. |
| OPE-07 | A recuperação de senha foi entregue pelo transporte SMTP a uma caixa local de teste, com link no endereço configurado. A conexão TLS e a autenticação do SMTP configurado passaram sem envio externo. Com o ID do cartão sintético conhecido, dois webhooks assinados localmente e verificados no provedor geraram um crédito. O estorno sintético foi confirmado no sandbox e o saldo voltou a zero. | Testado e aprovado para SMTP local, autenticação SMTP e baixa e estorno com ID conhecido em sandbox. Entrega a partir do domínio publicado, Google real nesse domínio e webhook entregue pelo provedor para **cartão** seguem pendentes. |
| OPE-10 | CLI de rotação executada em cópia isolada, incluindo simulação sem alteração, aplicação e reaplicação idempotente, com a origem intacta. A quarentena em pasta temporária moveu o arquivo corrompido e a extensão inválida e preservou a imagem válida. | Testado e aprovado com dados sintéticos. Os diretórios de operação foram preservados. |

**Correção pendente · OPE-05 / ATL-11** — Tratar o cartão que o sandbox aprovou mas que a pesquisa por referência externa não encontrou após a perda da resposta. Preservar a tentativa em conciliação e impedir nova cobrança até a decisão. Retestar uma recuperação automática pelo identificador verificado e a idempotência no caixa. A reexecução com ID já conhecido aprovou baixa e estorno, mas não resolve por si só a recuperação sem referência.

Nesta rodada passaram os cinco testes dos provedores simulados no Edge, os sete testes de operação e 93 testes direcionados de API e serviços. Todos os 64 grupos agora têm pelo menos uma execução adequada à camada do fluxo. A aprovação é por cenário. O mapa ainda contém defeitos e verificações que precisam do ambiente publicado ou de uma integração habilitada.

## Matriz ampliada de 14/12/2026

Foram 23 casos novos com 15 aprovados e oito reprovados. O Edge confirmou a reserva concorrente, a Agenda semanal, a retomada e a expiração do Pix, o estorno manual, a reativação após a primeira mensalidade e as operações de equipe do painel e do Master. No SMTP local, o cancelamento respeitou a preferência. Confirmação de reserva e comprovante de pagamento falharam quando ligados. O relatório registra também os defeitos de impressão, Escape, mensagem no downgrade e oferta do trial. A rodada reexecutou cinco reproduções de defeitos anteriores, 42 testes de API e sete testes de operação. [Matriz, evidências e reprodução](CENARIOS_QA_2026-12-14.md)

## Histórico de cobertura até 11/12/2026

As tabelas abaixo guardam a cobertura registrada para a versão `6471324`. Elas servem como referência para localizar testes existentes e evidências de homologação.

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
| Agenda, bloqueios e cancelamentos | Consulta diária e semanal, reserva manual, bloqueio e desbloqueio, cancelamento, motivos e reserva seguinte. | [Agenda](../../backend/tests/reservas.test.js) · [Bloqueios](../../backend/tests/block_routes_security.test.js) · [Cancelamento](../../frontend/tests/ReservationCancellation.test.tsx) · [Atualização da Agenda e avisos](../produto/avisos-agenda.md). |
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

| Prefixo | Operações | Declarações | Fluxos relacionados |
| --- | ---: | --- | --- |
| `/api/auth` | 11 | [Acesso, cadastro comercial e avisos](../../backend/src/routes/authRoutes.js) | CAD-01 a CAD-05, ATL-03, ARE-01, ARE-19, MAS-01, MAS-08 |
| `/api/public` | 19 | [Arena e portal do atleta](../../backend/src/routes/publicRoutes.js) | ATL-01 a ATL-11 |
| `/api/arenas` | 3 | [Dados da arena e capa](../../backend/src/routes/arenasRoutes.js) | ARE-03, ARE-10 |
| `/api/quadras` | 6 | [Quadras e bloqueios](../../backend/src/routes/quadrasRoutes.js) | ARE-04, ARE-07 |
| `/api/reservas` | 9 | [Agenda, reservas, atividade e cancelamentos](../../backend/src/routes/reservasRoutes.js) | ATL-09, ARE-05 a ARE-09 |
| `/api/motivos` | 5 | [Motivos de cancelamento](../../backend/src/routes/motivosRoutes.js) | ARE-08, MAS-08 |
| `/api/clientes` | 8 | [Clientes e arquivamento](../../backend/src/routes/clientesRoutes.js) | ARE-06, ARE-11 |
| `/api/pagamentos` | 7 | [Caixa, descontos e estornos](../../backend/src/routes/pagamentosRoutes.js) | ARE-12, ARE-14, ARE-15 |
| `/api/pagamentos/gateway` | 13 | [Pix, webhook, OAuth e maquininha](../../backend/src/routes/gatewayRoutes.js) | ATL-08, ATL-11, ARE-13 a ARE-15, OPE-06 |
| `/api/dashboard` | 1 | [Resumo do painel](../../backend/src/routes/dashboardRoutes.js) | ARE-02 |
| `/api/relatorios` | 8 | [Indicadores e dados para exportação](../../backend/src/routes/relatoriosRoutes.js) | ARE-16 |
| `/api/usuarios` | 6 | [Equipe, atividades e transferência](../../backend/src/routes/usuariosRoutes.js) | ARE-02, ARE-17 |
| `/api/auditoria` | 1 | [Auditoria da arena](../../backend/src/routes/auditoriaRoutes.js) | ARE-18 |
| `/api/tenant/assinatura` | 10 | [Plano, faturas e comprovantes](../../backend/src/routes/tenantAssinaturaRoutes.js) | CAD-05, ASS-01 a ASS-06, OPE-06 |
| `/api/saas` | 34 | [Master e webhooks das mensalidades](../../backend/src/routes/saasRoutes.js) | CAD-04, MAS-01 a MAS-09, OPE-06 |
| `/api/health` | 1 | [Saúde do serviço](../../backend/src/app.js) | OPE-01 |

## Operações da API por cenário

Cada linha tem um cenário próprio, mesmo quando várias operações fazem parte da mesma jornada. Rotas alternativas e operações acionadas apenas por provedores ou por ambiente de teste também entram na conferência.

### /api/auth

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `POST /api/auth/login` | Entrar e receber sessão e perfil. | ARE-01, MAS-01, ATL-12 |
| `POST /api/auth/register` | Cadastrar arena ou conta genérica de cliente. | CAD-02, CAD-03, CAD-06 |
| `POST /api/auth/alterar-senha` | Trocar a própria senha. | ARE-01 |
| `POST /api/auth/logout` | Encerrar sessão. | ARE-01, MAS-01, ATL-03 |
| `POST /api/auth/forgot-password` | Solicitar link de recuperação. | ARE-01, MAS-01 |
| `POST /api/auth/reset-password` | Ativar responsável ou redefinir senha pelo link. | CAD-04, ARE-01, MAS-01, MAS-06 |
| `GET /api/auth/cadastro-comercial` | Consultar disponibilidade do cadastro comercial. | CAD-02 |
| `GET /api/auth/planos` | Consultar catálogo e preços públicos. | CAD-01 |
| `GET /api/auth/manutencao` | Consultar manutenção e mensagem. | MAS-08 |
| `GET /api/auth/me` | Revalidar sessão, perfil e estado da arena. | CAD-05, ARE-01, MAS-01, ATL-12 |
| `GET /api/auth/comunicados/ativos` | Listar comunicados visíveis ao usuário. | ARE-19, MAS-07 |

### /api/public

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/public/tenant/:slug` | Consultar dados públicos da arena. | ATL-01 |
| `GET /api/public/tenant/:slug/quadras` | Listar quadras públicas. | ATL-01, ATL-02 |
| `GET /api/public/tenant/:slug/disponibilidade` | Consultar grade e horários disponíveis. | ATL-02 |
| `GET /api/public/tenant/:slug/minhas-reservas` | Listar reservas do atleta no portal. | ATL-09 |
| `GET /api/public/tenant/:slug/status-reserva/:reserva_id` | Consultar status da reserva pelo endereço da arena. | ATL-08, ATL-11 |
| `GET /api/public/status-reserva/:reserva_id` | Consultar status pela rota de compatibilidade. | ATL-08, ATL-11, ATL-12 |
| `GET /api/public/tenant/:slug/reserva-pix/:reserva_id` | Recuperar tentativa Pix da reserva. | ATL-08 |
| `POST /api/public/tenant/:slug/login` | Entrar com conta de atleta. | ATL-03 |
| `POST /api/public/tenant/:slug/cadastro` | Cadastrar atleta na arena. | ATL-03 |
| `POST /api/public/tenant/:slug/google` | Autenticar com Google. | ATL-04 |
| `POST /api/public/tenant/:slug/esqueci-senha` | Solicitar código de recuperação. | ATL-05 |
| `POST /api/public/tenant/:slug/redefinir-senha` | Redefinir senha com código. | ATL-05 |
| `POST /api/public/tenant/:slug/cancelar-reserva/:id` | Cancelar reserva pelo portal. | ATL-10 |
| `POST /api/public/tenant/:slug/excluir-conta` | Excluir conta do atleta. | ATL-06 |
| `POST /api/public/tenant/:slug/agendar` | Agendar horários no portal. | ATL-07, ATL-08, ATL-12 |
| `POST /api/public/tenant/:slug/reserva-cartao` | Iniciar pagamento por cartão de uma reserva. | ATL-11 |
| `POST /api/public/tenant/:slug/cancelar-pendente` | Cancelar tentativa de reserva pendente pelo checkout. | ATL-10 |
| `GET /api/public/tenant/:slug/meu-perfil` | Consultar o próprio perfil. | ATL-06 |
| `PUT /api/public/tenant/:slug/meu-perfil` | Atualizar perfil ou senha. | ATL-06 |

### /api/reservas

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/reservas/grade` | Consultar a grade da equipe. | ARE-05 |
| `GET /api/reservas/atividade` | Consultar novos eventos com cursor. | ARE-09 |
| `POST /api/reservas` | Criar reserva manual. | ARE-06 |
| `POST /api/reservas/bloqueios` | Criar bloqueio de horários. | ARE-07 |
| `DELETE /api/reservas/bloqueios/:id` | Remover bloqueio completo. | ARE-07 |
| `DELETE /api/reservas/bloqueios/:id/horario` | Desbloquear um horário por DELETE. | ARE-07 |
| `PATCH /api/reservas/bloqueios/:id/desbloquear-hora` | Desbloquear parcialmente por PATCH. | ARE-07 |
| `GET /api/reservas/minhas` | Consultar reservas na tela de compatibilidade. | ATL-12 |
| `PATCH /api/reservas/:id/cancelar` | Cancelar reserva no painel. | ARE-08 |

### /api/quadras

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/quadras` | Listar quadras da arena. | ARE-04, ARE-05 |
| `POST /api/quadras` | Criar quadra e aplicar limites. | ARE-04 |
| `PUT /api/quadras/:id` | Editar horários, modalidades e preços. | ARE-04 |
| `PATCH /api/quadras/:id/status` | Ativar ou desativar quadra. | ARE-04 |
| `DELETE /api/quadras/:id` | Excluir quadra e tratar dependências. | ARE-04 |
| `POST /api/quadras/bloqueios` | Criar bloqueio pela rota de quadras. | ARE-07 |

### /api/pagamentos

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/pagamentos/resumo` | Consultar resumo do Caixa. | ARE-12, ARE-20 |
| `GET /api/pagamentos/reservas` | Listar reservas com dados de pagamento. | ARE-12, ARE-20 |
| `GET /api/pagamentos/reserva/:reserva_id/estorno` | Consultar condições e valor de estorno. | ARE-14 |
| `GET /api/pagamentos/reserva/:reserva_id` | Consultar pagamentos da reserva. | ARE-12 |
| `POST /api/pagamentos` | Registrar pagamento manual. | ARE-12 |
| `POST /api/pagamentos/desconto` | Aplicar desconto. | ARE-12 |
| `POST /api/pagamentos/estorno` | Efetivar estorno. | ARE-14 |

### /api/pagamentos/gateway

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `POST /api/pagamentos/gateway/cobranca` | Gerar cobrança de reserva com o método escolhido. | ARE-14, ARE-15, ATL-12 |
| `GET /api/pagamentos/gateway/status/:reserva_id` | Consultar estado do pagamento. | ARE-14, ARE-15, ATL-12 |
| `GET /api/pagamentos/gateway/pix/:reserva_id` | Recuperar QR Pix da reserva. | ARE-14 |
| `GET /api/pagamentos/gateway/diagnostico/:reserva_id` | Consultar diagnóstico da tentativa. | ARE-14 |
| `POST /api/pagamentos/gateway/simular-pagamento` | Simular liquidação em ambiente habilitado. | OPE-06 |
| `GET /api/pagamentos/gateway/maquineta` | Consultar estado das credenciais e dispositivo. | ARE-13, ARE-15 |
| `POST /api/pagamentos/gateway/maquineta` | Gravar credenciais e dispositivo. | ARE-13, ARE-15 |
| `POST /api/pagamentos/gateway/webhook/orders` | Receber webhook de Orders de reserva no sandbox. | OPE-06 |
| `POST /api/pagamentos/gateway/webhook` | Receber webhook de pagamento de reserva. | OPE-06 |
| `GET /api/pagamentos/gateway/oauth/url` | Preparar redirecionamento para autorização OAuth. | ARE-13 |
| `GET /api/pagamentos/gateway/oauth/callback` | Receber retorno OAuth do provedor. | ARE-13 |
| `POST /api/pagamentos/gateway/oauth/exchange` | Trocar código OAuth pela rota autenticada. | ARE-13 |
| `POST /api/pagamentos/gateway/oauth/desconectar` | Desconectar conta do Mercado Pago. | ARE-13 |

### /api/dashboard

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/dashboard/resumo` | Consultar resumo e indicadores. | ARE-02 |

### /api/clientes

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/clientes/estatisticas` | Consultar estatísticas de clientes. | ARE-11 |
| `GET /api/clientes` | Listar e filtrar clientes. | ARE-11 |
| `POST /api/clientes` | Cadastrar cliente da arena. | ARE-06, ARE-11 |
| `GET /api/clientes/:id` | Consultar detalhes, saldo e histórico. | ARE-11 |
| `PUT /api/clientes/:id` | Editar cadastro. | ARE-11 |
| `DELETE /api/clientes/:id` | Testar a operação DELETE e seu efeito sobre histórico e status. | ARE-11 |
| `PATCH /api/clientes/:id/arquivar` | Arquivar cadastro. | ARE-11 |
| `PATCH /api/clientes/:id/desarquivar` | Reativar cadastro. | ARE-11 |

### /api/saas

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `POST /api/saas/webhook-pagamento` | Receber webhook de mensalidade. | OPE-06, ASS-04, ASS-06 |
| `POST /api/saas/webhook-pagamento/orders` | Receber webhook de Orders de mensalidade no sandbox. | OPE-06, ASS-04 |
| `GET /api/saas/arenas` | Listar e filtrar arenas. | MAS-03 |
| `POST /api/saas/arenas` | Criar arena e convite. | CAD-04, MAS-03 |
| `GET /api/saas/arenas/:id` | Inspecionar os dados de uma arena. | MAS-03, MAS-04 |
| `POST /api/saas/arenas/:id/convite/reenvio` | Reenviar convite ao responsável. | CAD-04 |
| `PUT /api/saas/arenas/:id` | Editar dados da arena. | MAS-03 |
| `DELETE /api/saas/arenas/:id` | Remover arena. | MAS-04 |
| `PATCH /api/saas/arenas/:id/status` | Bloquear ou liberar acesso à arena. | MAS-04 |
| `GET /api/saas/planos` | Listar planos do Master. | MAS-08 |
| `PUT /api/saas/planos/:id` | Atualizar plano no catálogo. | MAS-08 |
| `PATCH /api/saas/arenas/:id/plano` | Alterar plano de uma arena pelo Master. | MAS-03 |
| `GET /api/saas/arenas/:id/faturas` | Listar faturas de uma arena. | MAS-03, MAS-05 |
| `POST /api/saas/faturas/:id/pagar` | Registrar baixa manual de fatura. | MAS-05 |
| `GET /api/saas/faturas/:id/conciliacao` | Consultar dados da conciliação. | MAS-05 |
| `POST /api/saas/faturas/:id/conciliacao` | Solicitar nova consulta na conciliação. | MAS-05 |
| `GET /api/saas/metrics` | Consultar métricas do Master. | MAS-02 |
| `GET /api/saas/faturas` | Listar faturas de todas as arenas. | MAS-05 |
| `GET /api/saas/auditoria` | Consultar auditoria global. | MAS-09 |
| `GET /api/saas/sessoes` | Consultar sessões ativas. | MAS-01, MAS-06 |
| `POST /api/saas/alterar-senha` | Alterar senha do Master pela rota dedicada. | MAS-01 |
| `GET /api/saas/usuarios` | Listar usuários. | MAS-06 |
| `PATCH /api/saas/usuarios/:id/status` | Ativar ou desativar usuário. | MAS-06 |
| `POST /api/saas/usuarios/:id/reset-senha` | Enviar link de redefinição ou ativação. | MAS-06 |
| `GET /api/saas/usuarios/:id/acessos` | Consultar histórico de acessos. | MAS-06 |
| `GET /api/saas/comunicados` | Listar comunicados no Master. | MAS-07 |
| `POST /api/saas/comunicados` | Criar, publicar ou agendar comunicado. | MAS-07 |
| `GET /api/saas/comunicados/:id/entregas` | Consultar entregas do comunicado. | MAS-07 |
| `POST /api/saas/comunicados/:id/reenvio` | Reenviar entregas elegíveis. | MAS-07 |
| `DELETE /api/saas/comunicados/:id` | Remover comunicado. | MAS-07 |
| `GET /api/saas/configuracoes` | Consultar configurações globais. | MAS-08, MAS-09 |
| `PUT /api/saas/configuracoes` | Gravar configurações globais. | MAS-08, MAS-09 |
| `DELETE /api/saas/credenciais/:key` | Remover credencial autorizada. | MAS-09 |
| `POST /api/saas/executar-bloqueio-inadimplencia` | Executar bloqueio por inadimplência pelo Master. | MAS-05, OPE-04 |

### /api/tenant/assinatura

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/tenant/assinatura/plano` | Consultar plano, trial, limites e cobertura. | ASS-01, ASS-02, ASS-03 |
| `GET /api/tenant/assinatura/faturas` | Listar faturas e histórico. | ASS-03 |
| `GET /api/tenant/assinatura/faturas/:id/pix` | Recuperar Pix emitido para a fatura. | ASS-04 |
| `POST /api/tenant/assinatura/faturas/:id/gerar-pix` | Gerar Pix de fatura existente. | CAD-05, ASS-04 |
| `POST /api/tenant/assinatura/faturas/:id/simular-pagamento` | Simular pagamento de mensalidade em ambiente habilitado. | OPE-06 |
| `GET /api/tenant/assinatura/status-pagamento/:gateway_ref` | Consultar confirmação e efeitos do pagamento. | CAD-05, ASS-04, ASS-05 |
| `GET /api/tenant/assinatura/planos-disponiveis` | Listar planos e ciclos disponíveis. | ASS-05 |
| `POST /api/tenant/assinatura/solicitar-upgrade` | Solicitar mudança de plano ou ciclo. | ASS-05 |
| `POST /api/tenant/assinatura/adiantar-fatura` | Gerar adiantamento do próximo ciclo. | ASS-06 |
| `GET /api/tenant/assinatura/faturas/:id/recibo` | Consultar recibo da fatura paga. | ASS-04 |

### /api/usuarios

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/usuarios/atividades` | Consultar atividade recente da equipe. | ARE-02, ARE-17 |
| `POST /api/usuarios/transferir-administracao` | Transferir administração com reautenticação. | ARE-17 |
| `GET /api/usuarios` | Listar integrantes. | ARE-17 |
| `POST /api/usuarios` | Cadastrar integrante e aplicar limite do plano. | ARE-17 |
| `PUT /api/usuarios/:id` | Editar integrante, perfil ou estado. | ARE-17 |
| `DELETE /api/usuarios/:id` | Executar remoção de integrante e conferir revogação de sessões. | ARE-17 |

### /api/arenas

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/arenas/minha` | Consultar perfil e configurações da arena. | ARE-03, ARE-10 |
| `PUT /api/arenas/minha` | Gravar dados, preferências e horários da arena. | ARE-03, ARE-10 |
| `POST /api/arenas/upload-capa` | Enviar imagem de capa. | ARE-03, OPE-02 |

### /api/auditoria

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/auditoria` | Consultar auditoria da arena. | ARE-18 |

### /api/relatorios

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/relatorios/faturamento` | Consultar faturamento. | ARE-16 |
| `GET /api/relatorios/ocupacao` | Consultar ocupação. | ARE-16 |
| `GET /api/relatorios/reservas` | Consultar relatório de reservas. | ARE-16 |
| `GET /api/relatorios/inadimplencia` | Consultar inadimplência de reservas. | ARE-16 |
| `GET /api/relatorios/cancelamentos` | Consultar cancelamentos. | ARE-16 |
| `GET /api/relatorios/formas-pagamento` | Consultar formas de pagamento. | ARE-16 |
| `GET /api/relatorios/horarios-pico` | Consultar horários de pico. | ARE-16 |
| `GET /api/relatorios/top-clientes` | Consultar maiores clientes. | ARE-16 |

### /api/motivos

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/motivos` | Listar motivos de cancelamento disponíveis. | ARE-08 |
| `GET /api/motivos/estatisticas` | Consultar uso dos motivos. | ARE-08 |
| `POST /api/motivos` | Cadastrar motivo local. | ARE-08 |
| `PUT /api/motivos/:id` | Editar motivo local. | ARE-08 |
| `DELETE /api/motivos/:id` | Excluir motivo local. | ARE-08 |

### Saúde do serviço

| Operação | Ação a verificar | Fluxos |
| --- | --- | --- |
| `GET /api/health` | Consultar disponibilidade da instância e do banco. | OPE-01 |
