// P2 004: admin-created accounts start with a single-use, expiring link.
const { test, before, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, PASSWORD } = require("./helpers");

let app;
let admin;

before(async () => {
  app = await startApp();
  admin = await app.signedIn("admin", "admin");
});
after(() => app.stop());

async function invite(name, role = "student") {
  const response = await admin.post("/users", {
    name: `Synthetic ${name}`,
    email: `${name}@example.test`,
    role
  });
  assert.equal(response.status, 201);

  return {
    id: response.body.user.id,
    email: `${name}@example.test`,
    token: response.body.activation.token,
    response
  };
}

const activate = (token, password = PASSWORD) =>
  app.browser().post("/auth/activate", { token, password, confirmPassword: password });

test("a valid link sets the password once", async () => {
  const user = await invite("invited");

  assert.equal(user.response.body.temporaryPassword, undefined);
  assert.equal((await app.browser().login(user.email)).status, 401);

  assert.equal((await activate(user.token)).status, 200);
  assert.equal((await app.browser().login(user.email)).status, 200);

  assert.equal((await activate(user.token, "Synthetic-Reused-2!")).status, 400);
  assert.equal((await app.browser().login(user.email)).status, 200);
});

test("two simultaneous uses of one link activate only once", async () => {
  const user = await invite("raced");
  const results = await Promise.all([
    activate(user.token, "Synthetic-First-1!"),
    activate(user.token, "Synthetic-Second-2!")
  ]);

  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
});

test("an expired link fails", async () => {
  const user = await invite("expired");

  mock.timers.enable({ apis: ["Date"], now: Date.now() + 24 * 60 * 60 * 1000 });
  try {
    assert.equal((await activate(user.token)).status, 400);
  } finally {
    mock.timers.reset();
  }
});

test("a new link replaces the earlier one", async () => {
  const user = await invite("reissued");
  const reissue = await admin.post(`/users/${user.id}/activation`);

  assert.equal(reissue.status, 201);
  assert.equal((await activate(user.token)).status, 400);
  assert.equal((await activate(reissue.body.activation.token)).status, 200);
  assert.equal((await admin.post(`/users/${user.id}/activation`)).status, 409);
});

test("an admin cannot activate an account that has no password", async () => {
  const user = await invite("no-password", "teacher");
  const response = await admin.patch(`/users/${user.id}/status`, { status: "active" });

  assert.equal(response.status, 409);
  assert.equal((await app.browser().login(user.email, "!")).status, 401);
});

test("suspension cancels an unused link for good", async () => {
  const user = await invite("suspended-invite");

  await admin.patch(`/users/${user.id}/status`, { status: "suspended" });
  assert.equal((await activate(user.token)).status, 400);
  await admin.patch(`/users/${user.id}/status`, { status: "pending" });
  assert.equal((await activate(user.token)).status, 400);
});

test("weak passwords do not use up the link", async () => {
  const user = await invite("weak-activation");

  assert.equal((await activate(user.token, "weak")).status, 400);
  assert.equal((await activate(user.token)).status, 200);
});

test("the token is stored only as a digest and never shown again", async () => {
  const output = mock.method(console, "error", () => {});
  const user = await invite("private-token");
  await activate("not-a-real-token");

  const rows = await app.db.all("SELECT * FROM activation_tokens");
  const audit = await app.db.all("SELECT * FROM audit_logs");
  const later = [(await admin.get("/users")).text, (await admin.get("/logs")).text];
  await activate(user.token);
  output.mock.restore();

  for (const text of [
    JSON.stringify(rows),
    JSON.stringify(audit),
    ...later,
    JSON.stringify(output.mock.calls.map((call) => call.arguments))
  ]) {
    assert.ok(!text.includes(user.token));
  }

  const listed = (await admin.get("/users")).body.users.find((u) => u.id === user.id);
  assert.equal(listed.awaitingActivation, false);
  assert.equal(listed.password_hash, undefined);
});
