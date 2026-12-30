// Login, passwords, cookies, startup checks and the audit trail.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, PASSWORD } = require("./helpers");

let app;
let admin;

before(async () => {
  app = await startApp();
  admin = await app.signedIn("admin", "admin");
});
after(() => app.stop());

const audited = (action, email) =>
  app.db.all("SELECT status FROM audit_logs WHERE action = ? AND user_email = ? ORDER BY id", [
    action,
    email
  ]);

test("login accepts the right password and returns no password data", async () => {
  const user = await app.addUser("login-ok", "student");
  const response = await app.browser().login(user.email);

  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body.user).sort(), [
    "email",
    "id",
    "name",
    "role",
    "status"
  ]);
  assert.doesNotMatch(response.text, /password|hash/i);
});

test("wrong password and unknown account get the same answer", async () => {
  const user = await app.addUser("login-wrong", "student");
  const wrong = await app.browser().login(user.email, "Wrong-Password-1!");
  const unknown = await app.browser().login("nobody@example.test");

  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
});

test("account status is only told to someone who knows the password", async () => {
  for (const status of ["pending", "suspended"]) {
    const user = await app.addUser(`login-${status}`, "teacher", status);

    assert.equal((await app.browser().login(user.email)).status, 403);
    assert.equal((await app.browser().login(user.email, "Wrong-Password-1!")).status, 401);
  }
});

test("the session cookie is httpOnly and sameSite=lax and changes at login", async () => {
  const user = await app.addUser("cookie", "student");
  const browser = app.browser();
  const first = (await browser.login(user.email)).headers.get("set-cookie");
  const second = (await browser.login(user.email)).headers.get("set-cookie");

  assert.match(first, /HttpOnly/);
  assert.match(first, /SameSite=Lax/);
  assert.notEqual(first.split(";")[0], second.split(";")[0]);
});

test("production cookies are never sent over plain HTTP", async () => {
  const { createApp } = require("../app");
  process.env.NODE_ENV = "production";
  const server = createApp().listen(0, "127.0.0.1");
  process.env.NODE_ENV = "test";
  await new Promise((resolve) => server.once("listening", resolve));

  const user = await app.addUser("secure-cookie", "student");
  const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: PASSWORD })
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  server.closeAllConnections();
  server.close();
});

test("the app refuses to start without a session secret", () => {
  const { createApp } = require("../app");
  const secret = process.env.SESSION_SECRET;
  delete process.env.SESSION_SECRET;

  try {
    assert.throws(createApp, /SESSION_SECRET is missing/);
  } finally {
    process.env.SESSION_SECRET = secret;
  }
});

test("only the frontend origin may read responses with cookies", async () => {
  const response = await fetch(`${app.url}/`, { headers: { Origin: "https://evil.example" } });

  assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:5173");
});

test("registration rejects weak passwords and stores bcrypt cost 12", async () => {
  const register = (password) =>
    app.browser().post("/auth/register", {
      name: "Synthetic Weak",
      email: "weak@example.test",
      role: "student",
      password,
      confirmPassword: password
    });

  for (const weak of [
    "Short-1!",
    "no-uppercase-1!",
    "NO-LOWERCASE-1!",
    "No-Digits-Here!",
    "NoSymbolsHere11"
  ]) {
    assert.equal((await register(weak)).status, 400, weak);
  }

  assert.equal((await register(PASSWORD)).status, 201);
  assert.equal((await register(PASSWORD)).status, 409);

  const row = await app.db.get("SELECT password_hash FROM users WHERE email = 'weak@example.test'");
  assert.match(row.password_hash, /^\$2b\$12\$/);
});

test("SQL in user input is stored as plain text", async () => {
  const student = await app.signedIn("sql", "student");
  const message = "'); DROP TABLE grades; --";

  assert.equal((await student.post("/feedback", { message })).status, 201);
  assert.equal((await app.db.get("SELECT message FROM feedback")).message, message);
  assert.equal(await app.count("grades"), 0);
});

test("logout ends the session on the server", async () => {
  const user = await app.signedIn("logout", "student");

  assert.equal((await user.post("/auth/logout")).status, 200);
  assert.equal((await user.get("/auth/me")).status, 401);
  assert.deepEqual(await audited("Logout", user.email), [{ status: "success" }]);
});

test("the audit log records security events", async () => {
  const user = await app.addUser("audited", "student");
  const browser = app.browser();

  await browser.login(user.email, "Wrong-Password-1!");
  await browser.login(user.email);
  await browser.post("/feedback", { message: "hello" });
  await browser.post("/auth/change-password", {
    oldPassword: "Wrong-Password-1!",
    newPassword: "Synthetic-Changed-2!"
  });
  await browser.post("/auth/change-password", {
    oldPassword: PASSWORD,
    newPassword: "Synthetic-Changed-2!"
  });
  await admin.patch(`/users/${user.id}/status`, { status: "suspended" });
  await browser.login(user.email, "Synthetic-Changed-2!");

  assert.deepEqual(await audited("Login", user.email), [
    { status: "failed" },
    { status: "success" },
    { status: "blocked_suspended" }
  ]);
  assert.deepEqual(await audited("Feedback submission", user.email), [{ status: "success" }]);
  assert.deepEqual(await audited("Password change", user.email), [
    { status: "failed" },
    { status: "success" }
  ]);
  assert.deepEqual(await audited("Register", "weak@example.test"), [{ status: "success" }]);

  const suspension = await app.db.get(
    "SELECT * FROM audit_logs WHERE action = 'Admin status change to suspended'"
  );
  assert.equal(suspension.user_email, admin.email);
  assert.equal(suspension.target_email, user.email);
});
