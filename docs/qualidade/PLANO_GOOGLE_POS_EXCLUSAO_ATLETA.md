# Login Google após exclusão da conta do atleta

## Comportamento a corrigir

Após a exclusão, o navegador recebeu HTTP `200` ao usar novamente a identidade Google simulada. A conta original permaneceu inativa e a API criou outro usuário e emitiu uma sessão. A exclusão remove o vínculo de `ExternalIdentities` e anonimiza o e-mail. A rota Google interpreta a ausência desses dados como primeiro acesso. [Evidência no Edge](../../artifacts/qa-retestes/confirmacao-quatro-fluxos-20261215-154011/google-pela-tela/google-apos-exclusao.json) · [Rota Google](../../backend/src/controllers/athleteAuthController.js) · [Serviço de exclusão](../../backend/src/services/privacyDeletion.js)

O botão **Continuar com Google** deve recusar com HTTP `403` uma identidade cuja exclusão esteja pendente ou cujo bloqueio pós-exclusão esteja ativo. A regra vale em qualquer arena e também para uma credencial nova emitida para a mesma identidade. A recusa deve aparecer em um alerta acessível com a mensagem “Não foi possível entrar com esta conta Google.” e preservar o estado de visitante. O e-mail pode ser alterado ou reutilizado. Uma identidade Google distinta e verificada passa pelas regras normais de cadastro e vinculação e inicia sem acesso ao histórico da conta excluída. O fluxo de retorno deliberado da mesma identidade fica para uma decisão de produto sobre como iniciar uma nova relação com a plataforma. [Verificação da identidade pelo Google](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)

## Ordem de implementação

1. **Identificar o vínculo comprovado.** Reusar `verifyIdToken` e a configuração do cliente Google para validar a credencial antes da busca. Identificar a conta externa pelo provedor e pelo `sub` verificado. Tratar as formas aceitas do emissor como o mesmo emissor. O e-mail continua na etapa normal de cadastro e vinculação, onde um usuário vigente exige a sua prova de titularidade.
2. **Preservar o bloqueio mínimo.** Dentro da transação que torna a conta inativa, obter as identidades Google já vinculadas e gravar um identificador derivado por HMAC com chave dedicada e versão. Manter a chave de derivação separada da chave de integridade do registro para conseguir preparar a exclusão durante uma indisponibilidade do registro. Persistir o derivado no estado pendente e no evento independente usado na restauração. A verificação Google consulta o estado pendente e o índice local reconstruído pelo registro, com unicidade por provedor, versão e derivado. Persistir o mínimo necessário para o bloqueio, sem guardar o `sub` em claro, ID token, senha ou e-mail no marcador ou nos logs. A chave precisa sobreviver ao reinício e à recuperação. Se houver rotação, preservar a verificação das versões ainda válidas durante seus prazos de retenção.
3. **Coordenar exclusão e login concorrentes.** Fazer a verificação do provedor antes da transação local. Na transação, revalidar o bloqueio e o estado da conta imediatamente antes de criar usuário, vínculo, associação ou sessão. A exclusão deve revogar sessões emitidas antes da sua confirmação. Emitir cookies somente após a confirmação da transação. Identidade comprovadamente bloqueada recebe `403`. Quando a proteção não puder ser verificada, responder `503` sem criar acesso. Preservar a retentativa idempotente e confirmar a exclusão somente depois da gravação independente e da limpeza operacional.
4. **Restaurar o bloqueio com os backups.** Reaplicar os derivados antes de liberar a instância e sem depender da presença do usuário na cópia. Interpretar eventos anteriores sem derivados conforme sua versão. Medir a lacuna das exclusões históricas cujo vínculo externo já foi eliminado. Um vínculo remanescente só pode ser reconciliado mediante identidade da conta e evento verificáveis. Adivinhar a associação por e-mail ou ID numérico pode bloquear outra pessoa.
5. **Exibir a recusa e proteger as evidências.** Usar a área de erro do diálogo Google com `role="alert"`, manter o formulário aberto para o visitante e preservar os demais métodos de entrada. Registrar apenas o resultado técnico e a operação. Usar dados fictícios nas evidências e inspecionar que respostas, logs e artefatos não expõem credenciais.

Antes de homologar, aprovar o prazo de retenção dos derivados, a guarda das chaves, o descarte e o tratamento de exclusões históricas. O prazo precisa considerar a janela de recuperação de backups. A exclusão de uma conta não altera a política de acesso de outras identidades.

A versão `v1` deriva a chave do Google com um contexto HMAC próprio a partir da chave de integridade do registro. O backend conserva a chave derivada em memória durante a execução. Uma indisponibilidade do arquivo do registro após a inicialização permite bloquear a identidade enquanto a exclusão aguarda confirmação durável. A recuperação precisa conservar o `integrity.key` original. Os marcadores atuais ficam ativos enquanto a política de descarte estiver pendente. Exclusões anteriores sem um derivado ou vínculo externo comprovado continuam sendo uma lacuna histórica.

## Fluxos e critérios de aceite

| ID | Exercício | Critério de aceite | Automação |
| --- | --- | --- | --- |
| GGL-01 | Vincular Google, confirmar a exclusão com senha e reapresentar a mesma credencial válida. | HTTP `403`, mensagem genérica e nenhum novo cookie de sessão ou CSRF. Contagens de usuários, clientes, vínculos, associações e sessões ficam estáveis. A sessão antiga recebe `401`. Conta original inativa, vínculo removido e reserva e pagamento históricos preservados. | [API](../../backend/tests/athlete_google_deletion.test.js) |
| GGL-02 | Usar um novo token válido para o mesmo `sub` em outra arena. Repetir com e-mail alterado e a outra grafia aceita do emissor. | Mesmo bloqueio e ausência de efeitos do GGL-01, independentemente do e-mail, da arena e da apresentação do emissor. | [API](../../backend/tests/athlete_google_deletion.test.js) |
| GGL-03 | Usar outro `sub` com o e-mail reutilizado. Tentar uma exclusão com senha incorreta. Enviar credenciais inválidas e expiradas. | O primeiro caso cria um usuário distinto com associação própria na arena escolhida. Após a senha incorreta, a exclusão recebe `403` e o Google continua entrando na conta ativa original. Credenciais inválidas ou expiradas recebem `401` sem gravar dados. | [API](../../backend/tests/athlete_google_deletion.test.js) |
| GGL-04 | Iniciar autenticação Google, suspender a verificação do provedor, concluir a exclusão e liberar a verificação. | Login recebe `403` sem nova sessão, usuário, vínculo ou associação. O teste controla a ordem por uma promessa, independentemente do tempo de execução. | [API](../../backend/tests/athlete_google_deletion.test.js) |
| GGL-05 | Fazer backup com conta e vínculo ativos. Indisponibilizar a chave do registro durante a exclusão, tentar Google, recuperar o registro e reiniciar. Testar a origem e restaurar cópias anterior e posterior. | Exclusão pendente recebe `503`, a sessão antiga recebe `401` e o retorno pelo Google é recusado sem efeitos. Após reinício e em ambas as cópias, Google recebe `403` sem novos registros nem cookies. O evento independente não contém o `sub`, e-mail ou tokens em claro. | [Processo real isolado](../../tests/privacy_restore.test.cjs) |
| GGL-06 | No Edge, entrar por Google, criar senha via recuperação, excluir e clicar em **Continuar com Google** novamente. | HTTP `403`, alerta visível, perfil fechado, sem `cm_session`, sem `athlete_profile` e sem novo usuário para o e-mail da fixture. | [Navegador](../../backend/tests/functional_e2e.test.js) |

### Controles adicionais para a implementação

- Cobrir o interleaving inverso em que o login confirma primeiro e a exclusão revoga a sessão recém-criada. Cobrir também repetição da mesma exclusão, falha depois de gravar o registro e retomada sem duplicar marcadores. Usar controle explícito de ordem, sem pausas arbitrárias.
- Exercitar a rotação e a indisponibilidade das chaves da proteção Google quando o mecanismo for implementado. Verificar bloqueio de autenticação quando a consulta falhar, preservação dos derivados vigentes e restauração de uma cópia em que o usuário já esteja ausente.
- Reexecutar `athlete_auth`, `universal_account_multiarena`, `staff_account` e a suíte operacional. Conferir vínculo de conta ativa com prova de senha, autenticação entre arenas e preservação de contas de equipe.

### Execução local

Usar a raiz do projeto, executar uma suíte de cada vez e guardar evidências em uma pasta nova. Os testes de API usam SQLite em memória. O teste operacional sobe o backend em processo separado com banco, registro, backups e verificador Google fictícios. No Edge, usar a Tela Cliente com dados sintéticos e guardar relatórios e capturas, sem gravação de vídeo.

```powershell
npm.cmd run test --prefix backend -- tests/athlete_google_deletion.test.js
node --test --test-concurrency=1 --test-name-pattern='GGL-05' tests/privacy_restore.test.cjs
$env:ARENIX_E2E_VISIBLE = '1'
npm.cmd run test --prefix backend -- tests/functional_e2e.test.js -t 'GGL-06'
```

Os testes de regressão exigem o comportamento correto desde agora. A implementação só pode ser considerada pronta quando os casos negativos passarem com `403`, os controles legítimos passarem e a restauração conservar o bloqueio. A homologação do Google real requer ambiente autorizado e fica após o aceite local.

## Execução antes da correção

- **API.** Os quatro casos negativos falharam com HTTP `200` e novos registros. Passaram os nove controles, incluindo as três proteções do GGL-03 e os seis testes da conta universal entre arenas. [Relatório da API](../../artifacts/qa-retestes/plano-google-pos-exclusao-20261215-155516/api-final.log)
- **Processo isolado.** A identidade continuou bloqueada enquanto a exclusão estava pendente. Depois de concluí-la, o Google recebeu `200` na origem reiniciada e nas duas cópias restauradas. As seis regressões de restauração já existentes e o catálogo passaram. [Relatório operacional](../../artifacts/qa-retestes/plano-google-pos-exclusao-20261215-155516/operacao-final.tap)
- **Edge.** A vinculação legítima com senha passou. Depois de confirmar a exclusão, o botão Google voltou a receber `200`, contrariando o aceite de `403`. [Relatório do Edge](../../artifacts/qa-retestes/plano-google-pos-exclusao-20261215-155516/edge.log)

## Execução após a correção

- **API.** Passaram os 136 testes da rodada ampliada. No reteste focado, passaram os oito casos Google, incluindo `403` para reentrada, ausência de novas associações ou sessões, e `503` quando a verificação do bloqueio está indisponível. [Suíte de API](../../artifacts/qa-retestes/correcao-google-pos-exclusao-20261215-160309/api.log) · [Reteste focado](../../artifacts/qa-retestes/correcao-google-pos-exclusao-20261215-160309/api-controles.log)
- **Reinício e restauração.** Passaram os 18 testes da rodada operacional. O controle final aprovou seis testes e subtestes, incluindo um backup anterior à existência do atleta e uma cópia com o índice de bloqueios removido. Na segunda, a instância recompôs o índice a partir dos eventos autenticados antes de aceitar tráfego. [Suíte operacional](../../artifacts/qa-retestes/correcao-google-pos-exclusao-20261215-160309/operacao.tap) · [Controle de restauração](../../artifacts/qa-retestes/correcao-google-pos-exclusao-20261215-160309/restauracao-controles.tap)
- **Edge visível.** Passaram os quatro fluxos selecionados. Depois da exclusão, o botão Google recebeu `403`, exibiu o alerta e manteve o visitante sem sessão. Também passaram a vinculação legítima com senha, a exclusão autenticada e o tratamento de sessão expirada. O Google foi simulado na fixture. [Relatório do Edge](../../artifacts/qa-retestes/correcao-google-pos-exclusao-20261215-160309/edge.log)
