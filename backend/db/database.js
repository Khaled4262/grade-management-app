const sqlite3 = require("sqlite3").verbose();
const path = require("path");

if (process.env.NODE_ENV === "test" && !process.env.DB_PATH) {
  throw new Error("Tests must set DB_PATH so they never open the real database.");
}

const dbPath = process.env.DB_PATH || path.join(__dirname, "secureapp.db");

// Small promise wrapper around one sqlite3 connection.
function connect() {
  const raw = new sqlite3.Database(dbPath);
  raw.configure("busyTimeout", 5000);

  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      raw[method](...args, (err, result) => (err ? reject(err) : resolve(result)));
    });

  return {
    get: (sql, params = []) => call("get", sql, params),
    all: (sql, params = []) => call("all", sql, params),
    exec: (sql) => call("exec", sql),
    close: () => call("close"),
    run: (sql, params = []) =>
      new Promise((resolve, reject) => {
        raw.run(sql, params, function (err) {
          if (err) {
            reject(err);
          } else {
            resolve({ lastID: this.lastID, changes: this.changes });
          }
        });
      })
  };
}

const db = connect();

// Runs work(tx) on its own connection, so statements from other requests can
// never end up inside this transaction. Use only `tx` for writes inside work.
async function transaction(work) {
  const tx = connect();

  try {
    await tx.exec("PRAGMA foreign_keys = ON");
    await tx.exec("BEGIN IMMEDIATE");

    try {
      const result = await work(tx);
      await tx.exec("COMMIT");
      return result;
    } catch (err) {
      await tx.exec("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    await tx.close();
  }
}

async function addColumn(table, column, definition) {
  const columns = await db.all(`PRAGMA table_info(${table})`);

  if (!columns.some((existing) => existing.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Older databases only have a course name on each grade. This turns those names
// into classes and enrols the graded students. Teachers are not assigned, because
// old teacher accounts were never approved. An admin has to assign them.
async function addClassesToGrades() {
  await transaction(async (tx) => {
    const columns = await tx.all("PRAGMA table_info(grades)");

    if (columns.some((column) => column.name === "class_id")) {
      return;
    }

    await tx.exec(`
      ALTER TABLE grades ADD COLUMN class_id INTEGER REFERENCES classes(id);

      INSERT OR IGNORE INTO classes (name)
      SELECT TRIM(course) FROM grades WHERE TRIM(course) != '' ORDER BY id;

      UPDATE grades SET class_id = (SELECT id FROM classes WHERE name = TRIM(grades.course));

      INSERT OR IGNORE INTO class_students (class_id, student_id)
      SELECT g.class_id, g.student_id
      FROM grades g
      JOIN users u ON u.id = g.student_id AND u.role = 'student'
      WHERE g.class_id IS NOT NULL;
    `);
  });
}

async function initialize() {
  await db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('student', 'teacher', 'admin')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'active', 'suspended')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS grades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      course TEXT NOT NULL,
      assignment TEXT NOT NULL,
      grade INTEGER NOT NULL CHECK(grade >= 0 AND grade <= 100),
      uploaded_by INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(uploaded_by) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_email TEXT,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      message TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS grade_uploads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uploaded_by INTEGER NOT NULL,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(uploaded_by) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_teachers (
      class_id INTEGER NOT NULL,
      teacher_id INTEGER NOT NULL,
      PRIMARY KEY(class_id, teacher_id),
      FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY(teacher_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS class_students (
      class_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      PRIMARY KEY(class_id, student_id),
      FOREIGN KEY(class_id) REFERENCES classes(id) ON DELETE CASCADE,
      FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activation_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      revoked_at INTEGER,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Upgrades databases created before these columns existed.
  await addColumn("users", "session_version", "INTEGER NOT NULL DEFAULT 0");
  await addColumn("audit_logs", "target_user_id", "INTEGER");
  await addColumn("audit_logs", "target_email", "TEXT");
  await addColumn("audit_logs", "details", "TEXT");
  await addClassesToGrades();

  // Any change to role, status or password ends that user's sessions, whichever
  // code path (or manual SQL) made the change.
  await db.exec(`
    CREATE TRIGGER IF NOT EXISTS users_revoke_sessions
    AFTER UPDATE OF role, status, password_hash ON users
    WHEN OLD.role IS NOT NEW.role
      OR OLD.status IS NOT NEW.status
      OR OLD.password_hash IS NOT NEW.password_hash
    BEGIN
      UPDATE users SET session_version = OLD.session_version + 1 WHERE id = NEW.id;
    END;
  `);
}

module.exports = { ...db, transaction, ready: initialize() };
