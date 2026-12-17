async function migratePrivacyRestore(db) {
  const columns = await db.allAsync('PRAGMA table_info(Usuarios)');
  if (!columns.some(column => column.name === 'privacy_subject')) {
    await db.runAsync('ALTER TABLE Usuarios ADD COLUMN privacy_subject TEXT');
  }
  const arenaColumns = await db.allAsync('PRAGMA table_info(Arenas)');
  if (arenaColumns.length && !arenaColumns.some(column => column.name === 'privacy_key')) {
    await db.runAsync('ALTER TABLE Arenas ADD COLUMN privacy_key TEXT');
  }
  for (const sql of [
    'UPDATE Usuarios SET privacy_subject=lower(hex(randomblob(24))) WHERE privacy_subject IS NULL',
    'CREATE UNIQUE INDEX IF NOT EXISTS privacy_subject_unique ON Usuarios(privacy_subject)',
    `CREATE TRIGGER IF NOT EXISTS privacy_new_subject AFTER INSERT ON Usuarios WHEN NEW.privacy_subject IS NULL
      BEGIN UPDATE Usuarios SET privacy_subject=lower(hex(randomblob(24))) WHERE id=NEW.id; END`,
    `CREATE TABLE IF NOT EXISTS PrivacyRestoreState (id INTEGER PRIMARY KEY CHECK(id=1), lineage TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0, signature TEXT NOT NULL DEFAULT '', restore_required INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS PrivacyPending (subject TEXT PRIMARY KEY, payload TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS PrivacyDeniedGoogleIdentities (digest TEXT PRIMARY KEY)`,
    `CREATE TABLE IF NOT EXISTS PrivacyDeniedUploads (digest TEXT PRIMARY KEY)`,
    `CREATE TABLE IF NOT EXISTS PrivacyPersonalUploads (digest TEXT PRIMARY KEY, subject TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS PrivacyRestoreAudit (id INTEGER PRIMARY KEY, from_position INTEGER NOT NULL,
      to_position INTEGER NOT NULL, absent_accounts INTEGER NOT NULL, verified_at TEXT NOT NULL)`,
  ]) await db.runAsync(sql);
  if (arenaColumns.length) {
    await db.runAsync('UPDATE Arenas SET privacy_key=lower(hex(randomblob(24))) WHERE privacy_key IS NULL');
    await db.runAsync('CREATE UNIQUE INDEX IF NOT EXISTS privacy_arena_key_unique ON Arenas(privacy_key)');
    await db.runAsync(`CREATE TRIGGER IF NOT EXISTS privacy_new_arena AFTER INSERT ON Arenas WHEN NEW.privacy_key IS NULL
      BEGIN UPDATE Arenas SET privacy_key=lower(hex(randomblob(24))) WHERE id=NEW.id; END`);
  }
}

module.exports = { migratePrivacyRestore };
