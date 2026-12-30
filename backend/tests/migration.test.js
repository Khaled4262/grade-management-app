// An existing database keeps its data and gains the new columns.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, openDatabase, passwordHash } = require("./helpers");

test("a database from before the security changes is upgraded in place", async () => {
  const old = openDatabase(process.env.DB_PATH);
  await old.run(`CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('student', 'teacher', 'admin')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'active', 'suspended')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await old.run(`CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_email TEXT,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    ip_address TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  await old.run(
    "INSERT INTO users (full_name, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?)",
    ["Synthetic Old", "old@example.test", passwordHash, "admin", "active"]
  );
  await old.run("INSERT INTO audit_logs (user_email, action, status) VALUES (?, 'Login', 'success')", [
    "old@example.test"
  ]);
  await old.run(`CREATE TABLE grades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    course TEXT NOT NULL,
    assignment TEXT NOT NULL,
    grade INTEGER NOT NULL CHECK(grade >= 0 AND grade <= 100),
    uploaded_by INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY(uploaded_by) REFERENCES users(id) ON DELETE CASCADE
  )`);
  for (const [name, role] of [["teacher", "teacher"], ["student", "student"]]) {
    await old.run(
      "INSERT INTO users (full_name, email, password_hash, role, status) VALUES (?, ?, ?, ?, 'active')",
      [name, `${name}@example.test`, passwordHash, role]
    );
  }
  for (const [studentId, course, grade] of [
    [3, "CS4417", 90],
    [3, " cs4417 ", 80],
    [3, "  ", 70],
    [2, "CS2043", 60]
  ]) {
    await old.run(
      "INSERT INTO grades (student_id, course, assignment, grade, uploaded_by) VALUES (?, ?, 'Old', ?, 2)",
      [studentId, course, grade]
    );
  }
  await old.close();

  const app = await startApp();
  const admin = app.browser();

  assert.equal((await admin.login("old@example.test")).status, 200);
  assert.equal((await admin.get("/users")).body.users.length, 3);
  assert.equal((await admin.get("/logs")).body.logs.length, 2);

  // Course names became classes, differing only in case or spaces counts as one.
  const { classes } = (await admin.get("/classes")).body;
  assert.deepEqual(
    classes.map((c) => [c.name, c.teachers.length, c.students.map((u) => u.email)]),
    [
      ["CS2043", 0, []],
      ["CS4417", 0, ["student@example.test"]]
    ]
  );

  // No grade is lost, and old teachers see nothing until an admin assigns them.
  const grades = async (email) => {
    const browser = app.browser();
    await browser.login(email);
    return (await browser.get("/grades")).body.grades.map((g) => g.grade).sort();
  };
  assert.deepEqual(await grades("old@example.test"), [60, 70, 80, 90]);
  assert.deepEqual(await grades("student@example.test"), [70, 80, 90]);
  assert.deepEqual(await grades("teacher@example.test"), []);

  await app.stop();
});
