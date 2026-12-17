# Operação da restauração com proteção de exclusões

## Preparação da base vigente

Configure `PRIVACY_JOURNAL_DIR` com um caminho absoluto privado, independente dos backups, do SQLite operacional e dos uploads. Garanta persistência e acesso exclusivo do serviço. A unidade que será restaurada ou substituída não deve conter o registro de privacidade. Preserve `privacy.sqlite`, `integrity.key` e `witness.json` como conjunto no procedimento de desastre do destino. O marcador detecta a volta isolada do registro SQLite para uma posição anterior já confirmada. A aplicação suporta uma instância por registro, como no modelo operacional atual do Arenix.

Pare a instância, verifique qual é a base vigente e preserve uma cópia de segurança pré-migração. Com as variáveis do serviço carregadas, faça o vínculo uma única vez, passando o caminho conferido da base vigente. Exemplo em PowerShell, no diretório do projeto:

```powershell
node backend/scripts/enroll_privacy.cjs --current-database (Join-Path $env:APP_DATA_DIR 'courtmanager.sqlite')
```

Inicie a aplicação normalmente e valide o serviço. Gere então o primeiro backup compatível com `node backend/scripts/backup_db.js`. O vínculo não deve ser executado em um backup antigo ou em uma instância em restauração. O cadastro de base vigente não substitui o registro perdido, e uma cópia produzida antes do vínculo exige avaliação e migração controladas. Nenhuma exclusão anterior à instalação é inferida por e-mail ou por ID numérico.

## Restauração

1. Pare a instância que usa aquele registro. Preserve o banco vigente, os backups originais e o valor de `PRIVACY_JOURNAL_DIR`.
2. Copie um backup oficial para `courtmanager.sqlite` num diretório novo e privado. Aponte `APP_DATA_DIR` para a cópia e `UPLOADS_DIR` para os uploads de recuperação. Reutilize o registro independente vigente e o chaveiro de criptografia do ambiente. O backup já contém a marca de que precisa de reaplicação.
3. Inicie em ambiente isolado. O Arenix verifica o vínculo, a sequência e a integridade do registro antes de abrir a porta. Reaplica exclusões, invalida sessões e desafios copiados e protege URLs de arquivos pessoais com vínculo registrado em `PrivacyPersonalUploads`. Registros sem titularidade de arquivo comprovada exigem revisão operacional. A associação de avatar do perfil é removida durante a exclusão.
4. Se a abertura for recusada, mantenha a cópia isolada e preserve a mensagem do serviço. Corrija o motivo no procedimento autorizado. Registro perdido ou divergente, estado antigo de titularidade ou encerramento e exclusão pendente sem confirmação independente exigem conferência. Criar um registro vazio para prosseguir apagaria a evidência necessária à recuperação.
5. Verifique acesso antigo recusado, novo login de conta legítima, histórico financeiro e operacional, ausência de reaparecimento de dados pessoais e integridade da cópia. Libere o tráfego só depois da conferência. Revise retenção e descarte dos artefatos antigos segundo a política aprovada.

As verificações detectam alterações de sequência e de integridade, origem incompatível e registros anteriores ao ponto conhecido pela cópia. Se tanto a base quanto o registro independente voltarem simultaneamente a estados antigos e coerentes entre si, a aplicação não tem como provar a perda do histórico posterior. O procedimento de desastre deve manter uma posição confiável do registro fora da recuperação da base e conferir essa posição antes da liberação.
