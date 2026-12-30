// P2 009: submitted secrets never come back in responses or reach the logs.
const { test, before, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const { startApp } = require("./helpers");

const SECRET = "zq-synthetic-secret-zq";
let app;
let admin;

before(async () => {
  app = await startApp();
  admin = await app.signedIn("admin", "admin");
});
after(() => app.stop());

test("validation errors and logs leave out submitted values", async () => {
  const output = ["log", "info", "warn", "error"].map((method) =>
    mock.method(console, method, () => {})
  );
  const anonymous = app.browser();
  const responses = {
    register: await anonymous.post("/auth/register", {
      name: "X",
      email: `${SECRET}@`,
      role: SECRET,
      password: SECRET,
      confirmPassword: ""
    }),
    login: await anonymous.post("/auth/login", { email: SECRET, password: [SECRET] }),
    activate: await anonymous.post("/auth/activate", { token: [SECRET], password: SECRET }),
    changePassword: await admin.post("/auth/change-password", {
      oldPassword: "",
      newPassword: SECRET
    }),
    createUser: await admin.post("/users", { name: "X", email: SECRET, role: SECRET }),
    setStatus: await admin.patch(`/users/${SECRET}/status`, { status: SECRET }),
    createGrade: await admin.post("/grades/create", {
      student_id: SECRET,
      course: "",
      assignment: "",
      grade: SECRET
    }),
    feedback: await admin.post("/feedback", { message: [SECRET] }),
    malformedJson: await anonymous.post("/auth/login", `{"password": ${SECRET}}`)
  };
  const logged = JSON.stringify(
    output.flatMap((method) => method.mock.calls.map((call) => call.arguments))
  );
  output.forEach((method) => method.mock.restore());

  for (const [name, response] of Object.entries(responses)) {
    assert.equal(response.status, 400, name);
    assert.ok(!response.text.includes(SECRET), name);
  }

  assert.ok(!logged.includes(SECRET));
  assert.ok(!JSON.stringify(await app.db.all("SELECT * FROM audit_logs")).includes(SECRET));

  const fields = responses.register.body.errors.map((error) => error.field);
  assert.ok(fields.includes("password") && fields.includes("email") && fields.includes("role"));
  assert.ok(responses.register.body.errors.every((error) => error.message));
});

test("unexpected errors are logged without their message", async () => {
  const errors = mock.method(console, "error", () => {});
  await app.db.run(`
    CREATE TRIGGER fail_feedback BEFORE INSERT ON feedback
    BEGIN SELECT RAISE(ABORT, '${SECRET}'); END`);

  const response = await admin.post("/feedback", { message: SECRET });
  await app.db.run("DROP TRIGGER fail_feedback");
  const calls = errors.mock.calls.map((call) => call.arguments);
  errors.mock.restore();

  assert.equal(response.status, 500);
  assert.deepEqual(response.body, { message: "Internal server error" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].code, "SQLITE_CONSTRAINT");
  assert.ok(!JSON.stringify(calls).includes(SECRET));
});
