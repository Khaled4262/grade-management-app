// P2 005: the server enforces the idle and total session limits.
const { test, before, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const { startApp } = require("./helpers");

const MINUTE = 60 * 1000;
let app;

before(async () => {
  app = await startApp();
});
after(() => app.stop());

async function withClock(run) {
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    await run((minutes) => mock.timers.tick(minutes * MINUTE));
  } finally {
    mock.timers.reset();
  }
}

test("activity moves the idle deadline and a stale session is refused", () =>
  withClock(async (wait) => {
    const user = await app.signedIn("idle", "student");

    wait(14);
    const active = await user.get("/auth/me");
    assert.equal(active.status, 200);
    assert.equal(active.headers.get("x-session-expires-in"), "900");

    wait(14);
    assert.equal((await user.get("/auth/me")).status, 200);

    // A page reload calls /auth/me with the same cookie.
    wait(15);
    const stale = await user.get("/auth/me");
    assert.equal(stale.status, 401);
    assert.equal(stale.body.code, "SESSION_ENDED");
    assert.match(stale.body.message, /15 minutes/);

    assert.equal((await user.get("/auth/me")).status, 401);
  }));

test("constant activity cannot extend a session past one hour", () =>
  withClock(async (wait) => {
    const user = await app.signedIn("busy", "student");

    for (let i = 0; i < 5; i += 1) {
      wait(10);
      assert.equal((await user.get("/auth/me")).status, 200);
    }

    // Ten minutes are left in total, less than the idle limit.
    assert.equal((await user.get("/auth/me")).headers.get("x-session-expires-in"), "600");

    wait(10);
    assert.equal((await user.get("/auth/me")).status, 401);
  }));
