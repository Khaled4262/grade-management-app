// P1 001: a self-registered teacher has no teacher access before approval.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, PASSWORD } = require("./helpers");

let app;
let admin;
let student;
let cs4417;

before(async () => {
  app = await startApp();
  admin = await app.signedIn("admin", "admin");
  student = await app.addUser("student", "student");
  cs4417 = await app.addClass("CS4417", { students: [student] });
  await app.addGrade(student, cs4417, 80, admin);
});
after(() => app.stop());

const register = (name, role) =>
  app.browser().post("/auth/register", {
    name: `Synthetic ${name}`,
    email: `${name}@example.test`,
    role,
    password: PASSWORD,
    confirmPassword: PASSWORD
  });

const findUser = (email) => app.db.get("SELECT id, role, status FROM users WHERE email = ?", [email]);

test("a teacher registration stays pending and reaches no teacher data", async () => {
  const response = await register("new-teacher", "teacher");
  const user = await findUser("new-teacher@example.test");

  assert.equal(response.status, 201);
  assert.equal(user.status, "pending");
  assert.match(response.body.message, /administrator approves/);

  const teacher = app.browser();
  assert.equal((await teacher.login("new-teacher@example.test")).status, 403);
  assert.equal((await teacher.get("/grades")).status, 401);
  assert.equal((await teacher.get("/users/students")).status, 401);

  const write = await teacher.post("/grades/create", {
    student_id: student.id,
    course: "CS4417",
    assignment: "Lab 2",
    grade: 100
  });
  assert.equal(write.status, 401);
  assert.equal(await app.count("grades"), 1);
});

test("approval gives teacher access and records the administrator and target", async () => {
  await register("approved-teacher", "teacher");
  const user = await findUser("approved-teacher@example.test");

  const approval = await admin.patch(`/users/${user.id}/status`, { status: "active" });
  assert.equal(approval.status, 200);

  const teacher = app.browser();
  assert.equal((await teacher.login("approved-teacher@example.test")).status, 200);

  // Approval alone opens no class. The admin assigns those separately.
  assert.equal((await teacher.get("/grades")).body.grades.length, 0);
  assert.equal((await admin.put(`/classes/${cs4417.id}/members/${user.id}`)).status, 200);
  assert.equal((await teacher.get("/grades")).body.grades.length, 1);

  const entry = await app.db.get("SELECT * FROM audit_logs WHERE action = 'Account approval'");
  assert.equal(entry.user_email, admin.email);
  assert.equal(entry.target_user_id, user.id);
  assert.equal(entry.target_email, "approved-teacher@example.test");
  assert.equal(entry.details, "role=teacher from=pending to=active");

  const { logs } = (await admin.get("/logs")).body;
  const shown = logs.find((log) => log.action === "Account approval");
  assert.equal(shown.user, admin.email);
  assert.equal(shown.target, "approved-teacher@example.test");
});

test("an approval that cannot be audited does not happen", async () => {
  await register("unaudited-teacher", "teacher");
  const user = await findUser("unaudited-teacher@example.test");

  await app.db.run(`
    CREATE TRIGGER block_audit BEFORE INSERT ON audit_logs
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  const approval = await admin.patch(`/users/${user.id}/status`, { status: "active" });
  await app.db.run("DROP TRIGGER block_audit");

  assert.equal(approval.status, 500);
  assert.equal((await findUser("unaudited-teacher@example.test")).status, "pending");
});

test("student registration is active at once and cannot ask for admin", async () => {
  assert.equal((await register("new-student", "student")).status, 201);
  assert.equal((await app.browser().login("new-student@example.test")).status, 200);

  assert.equal((await register("new-admin", "admin")).status, 400);
  assert.equal(await findUser("new-admin@example.test"), undefined);
});
