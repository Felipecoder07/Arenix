# Retomada da restauração de backups após exclusão de conta

## Prompt para continuar

> Continue no workspace `C:\Users\Mateus\Downloads\Volei System`, branch `simulacao-final`. Use o Astra e comunique o progresso em português. Leia primeiro `docs/qualidade/RETOMADA_RESTAURACAO_PRIVACIDADE.md`, depois o plano `docs/qualidade/PLANO_RESTAURACAO_POS_EXCLUSAO.md` e o procedimento `docs/operacao/RESTAURACAO_PRIVACIDADE.md`. A implementação local já existe no working tree. Preserve as mudanças anteriores e as evidências. Conclua somente a correção e a validação da restauração pós-exclusão, conforme o plano. Use apenas bancos e backups de teste isolados. Não vincule o registro à base habitual do usuário, não acesse o Render antigo, não publique, não implante e não altere configurações privadas. Quando usar o navegador, execute no Edge visível e maximizado para o painel do gestor. Use tamanho de celular somente para Tela Cliente e não grave vídeo. Não crie telas se forem desnecessárias. Feche os testes da versão final, diagnostique qualquer falha restante antes de aprovar, vincule as evidências ao plano e informe o que passou e o que ficou pendente. Atualize a fila somente depois da aprovação do usuário. Pare após esta etapa.

## Objetivo e diagnóstico original

A restauração de uma cópia anterior à exclusão reativava a conta e aceitava a senha e o cookie antigos (`200`). A origem após a exclusão e a cópia posterior recusavam ambos (`401`). Os controles provaram que reserva, pagamento, fatura, autoria e auditoria permaneciam íntegros. A causa era a exclusão e a revogação existirem somente no SQLite operacional restaurado. [Diagnóstico original](../../artifacts/qa-retestes/restauracao-privacidade-20261215/diagnostico.json)

## Implementação já feita

- `backend/src/services/privacyJournal.js` mantém um SQLite independente em `PRIVACY_JOURNAL_DIR`, chave de integridade, sequência autenticada e `witness.json` como marcador durável de progresso. Mantém uma trava SQLite em arquivo separado para impedir duas instâncias concorrentes no mesmo registro. Rejeita origem errada, registro ausente, truncado, adulterado ou atrás do marcador.
- `backend/src/config/migrations/privacyRestore.js` cria identidade opaca estável para contas e arenas, checkpoint operacional, fila de exclusão, auditoria da restauração e controle de arquivos pessoais. `backend/scripts/enroll_privacy.cjs` exige a indicação explícita da base vigente verificada. A localização do registro deve ficar separada do banco, backups, uploads e arquivos públicos. O alvo real ainda não foi vinculado.
- `backend/src/services/privacyDeletion.js` é usado para excluir contas do gestor e do atleta. Bloqueia a conta e revoga sessões enquanto a exclusão está pendente, confirma depois de gravar o evento independente e limpar a base, e retoma falhas sem repetir a operação. Na restauração, reaplica exclusões por identidade estável, invalida sessões, convites e desafios copiados e preserva histórico. Bloqueia a instância quando a titularidade ou o encerramento da cópia diverge do estado comprovado. O código protege arquivos com vínculo de propriedade registrado. Arquivos legados sem vínculo comprovado precisam de revisão operacional.
- `backend/scripts/backup_db.js` marca a cópia oficial para exigir reaplicação. `backend/src/server.js` só abre a porta e inicia o cron depois da verificação. `backend/src/jobs/cronSaaS.js` retoma exclusões pendentes. Nenhuma tela foi criada.
- `tests/privacy_restore.test.cjs` cobre falhas do registro, indisponibilidade seguida de retentativa, concorrência de instâncias, identidade diferente com o mesmo ID numérico, exclusão de atleta, uploads registrados, restauração repetida, transferência de titularidade e encerramento. A suíte está em `test:operacao`. `tests/fixtures/service.cjs` configura registro isolado e vincula somente as bases novas das fixtures.

## Evidências e último estado

Use `artifacts/qa-retestes/restauracao-privacidade-implementacao-20261215/` para os resultados finais. Preserve o diretório anterior `artifacts/qa-retestes/restauracao-privacidade-20261215/`, que contém a reprodução da falha.

- `diagnostico.tap`, `diagnostico.json` e `edge-backupAnterior.png` / `edge-backupPosterior.png`: a reprodução que antes falhava passou. A restauração antiga reaplicou a exclusão, login e sessão retornaram `401`, inclusive no Edge, e o histórico e os arquivos originais continuaram íntegros. Esta rodada é anterior ao refinamento final do marcador independente `witness.json`.
- `api-conclusao.json` e `api-conclusao.log`: 145 testes passaram, incluindo exclusão, encerramento, autenticação, cobrança SaaS, pagamentos, equipe e arquivos públicos. A suíte anterior que contava auditoria absoluta falhou porque a fixture conserva logs de testes anteriores. Ajustei para comparar o incremento e a suíte passou.
- `operacao.tap`: 13 testes operacionais passaram em uma versão anterior. `restauracao-final.tap`: os 6 testes específicos passaram antes do ajuste final no marcador. `operacao-conclusao.tap`: rodada intermediária iniciada enquanto o código do marcador estava sendo alterado. Ela apontou falha em “serviço reinicia sobre a mesma base e mantém o provisionamento e a saúde”. Não está confirmado se foi a mistura de versões ou uma falha real no reinício. Reexecute com o código estável para distinguir. Se o teste ainda falhar, veja o final completo desse relatório, capture o stderr do subprocesso da fixture de forma sanitizada e confirme o ciclo da trava e o arquivo `witness.json`. Não marque a funcionalidade como concluída enquanto isso estiver pendente.

## Comandos para concluir

Rodar a suíte operacional sem execução paralela com Vitest ou Edge. Houve uma saída nativa do Node no Windows durante suítes concorrentes. Use PowerShell e preserve os relatórios existentes escolhendo nomes novos.

```powershell
$out = (Resolve-Path 'artifacts/qa-retestes/restauracao-privacidade-implementacao-20261215').Path
node --test --test-concurrency=1 tests/catalogo.test.cjs tests/operacao.test.cjs tests/privacy_restore.test.cjs tests/deploy.test.cjs 2>&1 | Out-File "$out/operacao-final-estavel.tap" -Encoding utf8
$LASTEXITCODE
```

Depois, repetir o diagnóstico com o backend real e o Edge visível. A permissão de GUI pode exigir escalonamento. `ARENIX_BACKUP_REPORT_DIR` impede sobrescrever a evidência original.

```powershell
$env:ARENIX_BACKUP_EDGE = '1'
$env:ARENIX_BACKUP_REPORT_DIR = (Resolve-Path 'artifacts/qa-retestes/restauracao-privacidade-implementacao-20261215').Path
node --test artifacts/qa-retestes/restauracao-privacidade-20261215/diagnostico.cjs 2>&1 | Out-File "$env:ARENIX_BACKUP_REPORT_DIR/diagnostico-final.tap" -Encoding utf8
$LASTEXITCODE
```

Se houver alteração de código, repetir também a suíte API do backend com `--pool threads --maxWorkers 1`: `staff_account`, `arena_closure`, `security_block1`, `security_block2`, `saas_calendar`, `payment_lifecycle`, `public_files` e `universal_account_multiarena`. Conferir `git diff --check`, registrar os resultados no plano e comunicar limitações reais. A validação no ambiente publicado, a política de retenção e o desastre do próprio registro independente permanecem operacionais e fora da autorização local. Mesmo com a proteção, voltar simultaneamente a base, o registro e o marcador para estados antigos coerentes exige uma posição confiável preservada fora dessa recuperação.

## Método de continuidade

Continue no mesmo modelo de trabalho colaborativo e incremental:

1. Antes de qualquer alteração, confira branch, `git status` e os arquivos de retomada, plano e procedimento. Preserve o estado existente e não restaure arquivos em massa nem descarte alterações ou evidências.
2. Trate os relatórios e artefatos existentes como histórico. Confirme cada conclusão no código e, quando necessário, reproduza o comportamento em ambiente isolado antes de mudar a implementação.
3. Siga o plano de aceite por etapas. Faça uma alteração pequena por vez, explique em português o que está verificando e por quê, e só então rode a validação correspondente. Não misture versões concorrentes do código durante os testes.
4. Diferencie falha do teste de falha do sistema com diagnóstico reproduzível. Se um teste falhar, investigue causa e impacto antes de alterar expectativa ou lógica. Não declare aprovação com resultado pendente.
5. Rode testes de processo sequencialmente neste Windows. Nos fluxos de interface, use Edge visível e maximizado para telas do gestor; use viewport de celular somente em Tela Cliente. Não grave vídeo.
6. Use somente banco, registro independente, uploads e backups temporários de teste. Não vincule a base habitual, não exponha segredos, não use o Render antigo e não publique nem implante.
7. Ao concluir cada etapa, mantenha evidências em um diretório novo ou claramente nomeado, atualize o plano com resultados e limitações, confira o diff e informe o que passou e o que falta. Não atualize a fila de retestes até aprovação do usuário e pare ao terminar esta correção.

Esse método mantém o trabalho auditável e evita confundir uma evidência antiga com uma validação da versão final. Não significa recomeçar: a implementação e os artefatos já existentes são a base da retomada.
