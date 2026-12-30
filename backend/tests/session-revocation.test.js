// P1 002: every guarded request checks the live account, not a login snapshot.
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

async function twoSessions(name, role) {
  const user = await app.addUser(name, role);
  const sessions = [app.browser(), app.browser()];

  for (const session of sessions) {
    assert.equal((await session.login(user.email)).status, 200);
    assert.equal((await session.get("/grades")).status, 200);
  }

  return { user, sessions };
}

const setStatus = (user, status) => admin.patch(`/users/${user.id}/status`, { status });

test("suspension ends both sessions and reactivation does not revive them", async () => {
  const { user, sessions } = await twoSessions("suspended-teacher", "teacher");

  assert.equal((await setStatus(user, "suspended")).status, 200);
  assert.equal((await sessions[0].get("/grades")).status, 401);

  assert.equal((await setStatus(user, "active")).status, 200);

  // The second session made no request while suspended, so only the session
  // version can tell that it is old.
  assert.equal((await sessions[1].get("/grades")).status, 401);
  assert.equal((await sessions[0].get("/grades")).status, 401);

  assert.equal((await app.browser().login(user.email)).status, 200);
});

test("a role change ends existing sessions", async () => {
  const { user, sessions } = await twoSessions("demoted-teacher", "teacher");

  await app.db.run("UPDATE users SET role = 'student' WHERE id = ?", [user.id]);

  for (const session of sessions) {
    assert.equal((await session.get("/users/students")).status, 401);
  }
});

test("a deleted account loses access", async () => {
  const { user, sessions } = await twoSessions("deleted-student", "student");

  await app.db.run("DELETE FROM users WHERE id = ?", [user.id]);
  assert.equal((await sessions[0].get("/grades")).status, 401);
});

test("a password change ends every session and needs a fresh sign-in", async () => {
  const { user, sessions } = await twoSessions("changed-student", "student");
  const newPassword = "Synthetic-Changed-2!";

  const change = await sessions[0].post("/auth/change-password", {
    oldPassword: PASSWORD,
    newPassword
  });
  assert.equal(change.status, 200);

  for (const session of sessions) {
    assert.equal((await session.get("/grades")).status, 401);
  }

  assert.equal((await app.browser().login(user.email, PASSWORD)).status, 401);
  assert.equal((await app.browser().login(user.email, newPassword)).status, 200);
});

test("changes to other users leave a session alone", async () => {
  const bystander = await app.signedIn("bystander", "student");
  const other = await app.addUser("other", "student");

  await setStatus(other, "suspended");
  assert.equal((await bystander.get("/grades")).status, 200);
});
