// P2 011: excess work is refused before any password hashing.
const { test, before, beforeEach, after, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { startApp, PASSWORD } = require("./helpers");

const passwords = require("../utils/passwords");
const MINUTE = 60 * 1000;
let app;
let verify;
let hash;

before(async () => {
  app = await startApp();
});
after(() => app.stop());

// The password service is a stub: only PASSWORD is right, and hashing is free.
beforeEach(() => {
  // Each test starts an hour later, so earlier tests' limits have expired.
  mock.timers.enable({ apis: ["Date"], now: clock });
  clock += 60 * MINUTE;
  verify = mock.method(passwords, "verify", async (password) => password === PASSWORD);
  hash = mock.method(passwords, "hash", async () => "stub-hash");
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});
let clock = Date.now();

const wrong = (email) => app.browser().login(email, "Wrong-Password-1!");

test("five wrong passwords block that account until the cooldown ends", async () => {
  const target = await app.addUser("target", "student");
  const unrelated = await app.addUser("unrelated", "student");

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await wrong(target.email)).status, 401);
  }

  const blocked = await app.browser().login(target.email);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.retryAfterSeconds, 30);
  assert.equal(blocked.headers.get("retry-after"), "30");
  assert.equal(verify.mock.callCount(), 5);

  assert.equal((await app.browser().login(unrelated.email)).status, 200);

  mock.timers.tick(30 * 1000);
  assert.equal((await app.browser().login(target.email)).status, 200);
});

test("the wait doubles when the guessing continues", async () => {
  const user = await app.addUser("repeat", "student");

  for (const seconds of [30, 60, 120]) {
    for (let i = 0; i < 5; i += 1) {
      assert.equal((await wrong(user.email)).status, 401);
    }

    assert.equal((await wrong(user.email)).body.retryAfterSeconds, seconds);
    mock.timers.tick(seconds * 1000);
  }
});

test("parallel guesses cannot pass the limit", async () => {
  const user = await app.addUser("parallel", "student");
  const results = await Promise.all(Array.from({ length: 20 }, () => wrong(user.email)));

  assert.equal(results.filter((r) => r.status === 401).length, 5);
  assert.equal(results.filter((r) => r.status === 429).length, 15);
  assert.equal(verify.mock.callCount(), 5);
});

test("one address cannot try unlimited accounts", async () => {
  const results = [];

  for (let i = 0; i < 51; i += 1) {
    results.push((await wrong(`unknown-${i}@example.test`)).status);
  }

  assert.equal(results.filter((status) => status === 401).length, 50);
  assert.equal(results.at(-1), 429);

  mock.timers.tick(MINUTE);
  assert.equal((await wrong("unknown-51@example.test")).status, 401);
});

test("registration is refused before hashing and recovers", async () => {
  const register = (i) =>
    app.browser().post("/auth/register", {
      name: "Synthetic",
      email: `bulk-${i}@example.test`,
      role: "student",
      password: PASSWORD,
      confirmPassword: PASSWORD
    });

  for (let i = 0; i < 20; i += 1) {
    assert.equal((await register(i)).status, 201);
  }

  assert.equal((await register(20)).status, 429);
  assert.equal(hash.mock.callCount(), 20);

  mock.timers.tick(15 * MINUTE);
  assert.equal((await register(20)).status, 201);
});

test("password changes are limited per account", async () => {
  const user = await app.signedIn("changer", "student");
  const other = await app.signedIn("other-changer", "student");
  const change = (person, oldPassword) =>
    person.post("/auth/change-password", { oldPassword, newPassword: "Synthetic-Changed-2!" });
  verify.mock.resetCalls();

  for (let i = 0; i < 5; i += 1) {
    assert.equal((await change(user, "Wrong-Password-1!")).status, 401);
  }

  assert.equal((await change(user, PASSWORD)).status, 429);
  assert.equal(verify.mock.callCount(), 5);
  assert.equal((await change(other, PASSWORD)).status, 200);

  mock.timers.tick(30 * 1000);
  assert.equal((await change(user, PASSWORD)).status, 200);
});

test("activation attempts are limited and never hash for a bad link", async () => {
  const attempt = () =>
    app.browser().post("/auth/activate", {
      token: "guess",
      password: PASSWORD,
      confirmPassword: PASSWORD
    });

  for (let i = 0; i < 20; i += 1) {
    assert.equal((await attempt()).status, 400);
  }

  assert.equal((await attempt()).status, 429);
  assert.equal(hash.mock.callCount(), 0);
});

test("guessing spread over many addresses still hits the account limit", () => {
  const { AttemptLimiter } = require("../utils/throttle");
  const limiter = new AttemptLimiter({ limit: 50 });
  const waits = Array.from({ length: 51 }, () => limiter.take("account"));

  assert.ok(waits.slice(0, 50).every((wait) => wait === 0));
  assert.equal(waits[50], 30);
  assert.equal(limiter.take("someone-else"), 0);

  // The wait keeps doubling but never passes 15 minutes.
  let longest = 0;
  for (let i = 0; i < 1000; i += 1) {
    const wait = limiter.take("account");
    longest = Math.max(longest, wait);
    mock.timers.tick(wait * 1000);
  }
  assert.equal(longest, 15 * 60);
});
