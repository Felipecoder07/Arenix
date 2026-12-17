const ready = new WeakMap();
function ensureSecuritySchema(db = require('./database')) {
  if (ready.has(db)) return ready.get(db);
  const promise = (async () => {
    for (const sql of [
      `CREATE TABLE IF NOT EXISTS SecurityMigrations (version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS AuthSessions (token_hash TEXT PRIMARY KEY, csrf_hash TEXT NOT NULL, usuario_id INTEGER NOT NULL, tenant_id INTEGER, password_hash TEXT NOT NULL, perfil TEXT NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL, revoked INTEGER DEFAULT 0)`,
      `CREATE INDEX IF NOT EXISTS auth_sessions_user ON AuthSessions(usuario_id)`,
      `CREATE TABLE IF NOT EXISTS ExternalIdentities (provider TEXT NOT NULL, subject TEXT NOT NULL, usuario_id INTEGER NOT NULL, PRIMARY KEY(provider, subject))`,
      `CREATE TABLE IF NOT EXISTS ClientMemberships (usuario_id INTEGER NOT NULL, tenant_id INTEGER NOT NULL, cliente_id INTEGER NOT NULL, verified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(usuario_id, tenant_id), UNIQUE(tenant_id, cliente_id))`,
      `CREATE TABLE IF NOT EXISTS RecoveryChallenges (token_hash TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL, purpose TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER DEFAULT 0, used INTEGER DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS ResponsaveisCadastroArena (
        arena_id INTEGER PRIMARY KEY REFERENCES Arenas(id) ON DELETE CASCADE,
        usuario_id INTEGER REFERENCES Usuarios(id) ON DELETE SET NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ArenaOwnershipTransfers (
        id TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES Arenas(id),
        titular_id INTEGER NOT NULL REFERENCES Usuarios(id), destinatario_id INTEGER NOT NULL REFERENCES Usuarios(id),
        expires INTEGER NOT NULL, estado TEXT NOT NULL CHECK(estado IN ('pendente','aceita','recusada','cancelada'))
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS pending_ownership_transfer ON ArenaOwnershipTransfers(tenant_id) WHERE estado='pendente'`,
      `CREATE TABLE IF NOT EXISTS ConvitesAtivacao (
        arena_id INTEGER NOT NULL REFERENCES Arenas(id) ON DELETE CASCADE,
        usuario_id INTEGER NOT NULL REFERENCES Usuarios(id) ON DELETE CASCADE,
        tentativa_id TEXT,
        ultimo_envio_em INTEGER,
        resultado_envio TEXT CHECK (resultado_envio IN ('enviando','aceito','falhou','incerto')),
        PRIMARY KEY (arena_id, usuario_id)
      )`,
      `CREATE TABLE IF NOT EXISTS ComunicadoTentativas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        comunicado_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        em INTEGER NOT NULL,
        estado TEXT NOT NULL CHECK (estado IN ('enviando','enviado','falhou','incerto')),
        FOREIGN KEY (comunicado_id, email) REFERENCES ComunicadoEntregas(comunicado_id, email) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS comunicado_tentativas_destinatario ON ComunicadoTentativas(comunicado_id, email, id)`,
      `CREATE TABLE IF NOT EXISTS BookingContacts (grupo_id TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL, nome TEXT NOT NULL, telefone TEXT, email TEXT, cpf TEXT)`,
      `CREATE TABLE IF NOT EXISTS BookingConfirmationEmails (
        tenant_id INTEGER NOT NULL REFERENCES Arenas(id) ON DELETE CASCADE,
        grupo_id TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'pendente'
          CHECK (estado IN ('pendente','enviando','enviado','falhou','incerto','ignorado')),
        atualizado_em INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, grupo_id)
      )`,
      `CREATE INDEX IF NOT EXISTS booking_confirmation_email_state ON BookingConfirmationEmails(estado, atualizado_em)`,
      `CREATE TABLE IF NOT EXISTS ManualPaymentReceiptEmails (
        pagamento_id INTEGER PRIMARY KEY REFERENCES Pagamentos(id) ON DELETE CASCADE,
        tenant_id INTEGER NOT NULL REFERENCES Arenas(id) ON DELETE CASCADE,
        saldo_centavos INTEGER NOT NULL CHECK (saldo_centavos >= 0),
        estado TEXT NOT NULL DEFAULT 'pendente'
          CHECK (estado IN ('pendente','enviando','enviado','falhou','incerto','ignorado')),
        atualizado_em INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS manual_payment_receipt_email_state ON ManualPaymentReceiptEmails(estado, atualizado_em)`,
      `CREATE TABLE IF NOT EXISTS ArenaActivity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id INTEGER NOT NULL,
        reserva_id INTEGER NOT NULL REFERENCES Reservas(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('booking', 'payment')),
        source_key TEXT NOT NULL,
        amount_cents INTEGER,
        method TEXT,
        UNIQUE (tenant_id, kind, source_key)
      )`,
      `CREATE INDEX IF NOT EXISTS arena_activity_tenant_cursor ON ArenaActivity (tenant_id, id)`,
      `CREATE TABLE IF NOT EXISTS ArenaClosures (
        tenant_id INTEGER PRIMARY KEY REFERENCES Arenas(id), usuario_id INTEGER NOT NULL REFERENCES Usuarios(id),
        corte TEXT NOT NULL, solicitado_em TEXT NOT NULL, finalizado_em TEXT, revisao TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ArenaClosureReservations (
        tenant_id INTEGER NOT NULL REFERENCES ArenaClosures(tenant_id), reserva_id INTEGER NOT NULL REFERENCES Reservas(id),
        PRIMARY KEY (tenant_id, reserva_id)
      )`,
      `CREATE TABLE IF NOT EXISTS ArenaClosureNotices (
        tenant_id INTEGER NOT NULL REFERENCES ArenaClosures(tenant_id), grupo TEXT NOT NULL,
        reserva_id INTEGER NOT NULL REFERENCES Reservas(id), estado TEXT NOT NULL DEFAULT 'pendente',
        PRIMARY KEY (tenant_id, grupo)
      )`,
      `CREATE TABLE IF NOT EXISTS BookingCancellations (reserva_id INTEGER PRIMARY KEY, reason TEXT NOT NULL, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS GuestAccess (token_hash TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL, grupo_id TEXT NOT NULL, expires INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS PaymentIntents (id TEXT PRIMARY KEY, tenant_id INTEGER NOT NULL, reserva_id INTEGER NOT NULL, scope TEXT NOT NULL, method TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents > 0), state TEXT NOT NULL DEFAULT 'creating', gateway_ref TEXT, response_json TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS one_open_intent ON PaymentIntents(tenant_id, scope, method) WHERE state IN ('creating','pending','unknown')`,
      `CREATE INDEX IF NOT EXISTS payment_intents_reconciliation ON PaymentIntents(state, updated)`,
      `CREATE TABLE IF NOT EXISTS GatewayCredits (gateway_ref TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS PaymentAllocations (gateway_ref TEXT NOT NULL, reserva_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, PRIMARY KEY(gateway_ref,reserva_id))`,
      `CREATE TABLE IF NOT EXISTS RefundIntents (id TEXT PRIMARY KEY, gateway_ref TEXT NOT NULL, amount_cents INTEGER NOT NULL, state TEXT NOT NULL, response_json TEXT, created INTEGER NOT NULL)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS one_pending_refund ON RefundIntents(gateway_ref) WHERE state IN ('pending','unknown')`,
      `CREATE INDEX IF NOT EXISTS refund_intents_reconciliation ON RefundIntents(state, created)`,
      `CREATE TABLE IF NOT EXISTS SecurityOutbox (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, sent INTEGER DEFAULT 0, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS MfaEnrollment(usuario_id INTEGER PRIMARY KEY,secret TEXT NOT NULL,expires INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS MfaRecovery(usuario_id INTEGER NOT NULL,code_hash TEXT NOT NULL,used INTEGER DEFAULT 0,PRIMARY KEY(usuario_id,code_hash))`,
      `CREATE TABLE IF NOT EXISTS SessionMfa(token_hash TEXT PRIMARY KEY,verified_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS SaasPaymentAttempts(invoice_id INTEGER PRIMARY KEY,id TEXT NOT NULL,amount_cents INTEGER NOT NULL,created INTEGER NOT NULL)`,
      `INSERT OR IGNORE INTO SecurityMigrations(version) VALUES (1)`
    ]) await db.runAsync(sql);

    await db.transaction(() => require('./migrations/pixDiagnostics').migratePixDiagnostics(db));
    await db.transaction(async () => {
      const fields = await db.allAsync('PRAGMA table_info(PaymentIntents)');
      if (!fields.some(field => field.name === 'card_live_mode')) {
        await db.runAsync('ALTER TABLE PaymentIntents ADD COLUMN card_live_mode INTEGER');
      }
      if (!fields.some(field => field.name === 'card_public_checkout')) {
        await db.runAsync('ALTER TABLE PaymentIntents ADD COLUMN card_public_checkout INTEGER NOT NULL DEFAULT 0');
      }
      await db.runAsync(`CREATE TABLE IF NOT EXISTS CardPaymentNotifications (
        intent_id TEXT NOT NULL, payment_id TEXT NOT NULL, received INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL,
        PRIMARY KEY (intent_id, payment_id), FOREIGN KEY (intent_id) REFERENCES PaymentIntents(id) ON DELETE CASCADE
      )`);
      await db.runAsync('CREATE INDEX IF NOT EXISTS card_payment_notifications_due ON CardPaymentNotifications(next_attempt)');
    });
    const columns = await db.allAsync('PRAGMA table_info(ClientMemberships)');
    if (!columns.some(column => column.name === 'verified')) {
      await db.runAsync('ALTER TABLE ClientMemberships ADD COLUMN verified INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.some(column => column.name === 'created_at')) {
      await db.runAsync('ALTER TABLE ClientMemberships ADD COLUMN created_at TEXT');
      await db.runAsync('UPDATE ClientMemberships SET created_at = CURRENT_TIMESTAMP WHERE created_at IS NULL');
    }
    const userColumns = await db.allAsync('PRAGMA table_info(Usuarios)');
    if (!userColumns.some(column => column.name === 'activation_pending')) {
      await db.runAsync('ALTER TABLE Usuarios ADD COLUMN activation_pending INTEGER NOT NULL DEFAULT 0');
    }
    if (!userColumns.some(column => column.name === 'account_deleted_at')) {
      await db.runAsync('ALTER TABLE Usuarios ADD COLUMN account_deleted_at TEXT');
    }
    const sessionColumns = await db.allAsync('PRAGMA table_info(AuthSessions)');
    if (!sessionColumns.some(column => column.name === 'account_only')) {
      await db.runAsync('ALTER TABLE AuthSessions ADD COLUMN account_only INTEGER NOT NULL DEFAULT 0');
    }
    const arenaColumns = await db.allAsync('PRAGMA table_info(Arenas)');
    if (arenaColumns.length && !arenaColumns.some(column => column.name === 'gateway_user_id')) {
      await db.runAsync('ALTER TABLE Arenas ADD COLUMN gateway_user_id TEXT');
    }
    await require('./migrations/identityCutover').identityCutover(db);
    await db.transaction(() => require('./migrations/privacyRestore').migratePrivacyRestore(db));
    await db.transaction(async () => {
      const paymentColumns = await db.allAsync('PRAGMA table_info(Pagamentos)');
      if (!paymentColumns.some(column => column.name === 'desconto_centavos')) {
        await db.runAsync('ALTER TABLE Pagamentos ADD COLUMN desconto_centavos INTEGER NOT NULL DEFAULT 0');
      }
      if (!paymentColumns.some(column => column.name === 'chave_operacao')) {
        await db.runAsync('ALTER TABLE Pagamentos ADD COLUMN chave_operacao TEXT');
      }
      await db.runAsync(`CREATE UNIQUE INDEX IF NOT EXISTS pagamento_chave_operacao
        ON Pagamentos(reserva_id, chave_operacao) WHERE chave_operacao IS NOT NULL`);
    });
    // Preserve unproven legacy links for reconciliation, never infer ownership from email.
    await db.runAsync('INSERT OR IGNORE INTO SecurityMigrations(version) VALUES (3)');
  })();
  ready.set(db, promise);
  promise.catch(() => ready.delete(db));
  return promise;
}
module.exports = { ensureSecuritySchema };
