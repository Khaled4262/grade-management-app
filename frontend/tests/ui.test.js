// Renders the real components on the server side, so no browser is needed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let ui;
let api;

before(async () => {
  vite = await createServer({
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  ui = await vite.ssrLoadModule("/src/components.jsx");
  api = await vite.ssrLoadModule("/src/api.js");
});
after(() => vite.close());

const render = (component, props) => renderToStaticMarkup(createElement(component, props));

test("grade text from users is escaped, not run as HTML", () => {
  const attack = "<img src=x onerror=alert(1)>";
  const html = render(ui.GradesTable, {
    showStudent: true,
    grades: [{ id: 1, student_id: 2, student: attack, course: attack, assignment: attack, grade: 90 }],
  });

  assert.ok(!html.includes("<img"));
  assert.equal(html.split("&lt;img").length - 1, 3);
});

test("a partial upload shows the server's counts and rows", () => {
  const html = render(ui.UploadResult, {
    result: {
      message: "2 of 4 grade(s) imported.",
      outcome: "partial",
      submitted: 4,
      inserted: 2,
      skipped: 1,
      failed: 1,
      rejectedRows: [{ row: 3, reasons: ["Course is required"] }],
    },
  });

  assert.match(html, /Submitted 4 · Imported 2 · Skipped 1 · Failed 1/);
  assert.match(html, /Row 3: Course is required/);
  assert.match(html, /and 1 more/);
  assert.doesNotMatch(html, /review/i);
});

test("class members already added are not offered again", async () => {
  const { MemberList } = await vite.ssrLoadModule("/src/ClassesPanel.jsx");
  const user = (id, name) => ({ id, name, email: `${name}@example.test`, status: "active" });
  const html = render(MemberList, {
    title: "Teachers",
    members: [user(1, "added")],
    candidates: [user(1, "added"), user(2, "available")],
  });

  assert.match(html, /aria-label="Remove added"/);
  assert.match(html, /<option value="2">/);
  assert.doesNotMatch(html, /<option value="1">/);
});

test("an unconfirmed sign-out shows a warning", () => {
  const html = render(ui.SignOutWarning, { onRetry: () => {} });

  assert.match(html, /role="alert"/);
  assert.match(html, /not confirmed/);
});

async function callWith(response) {
  const realFetch = globalThis.fetch;
  const changes = [];
  const stop = api.onSessionChange((change) => changes.push(change));
  globalThis.fetch = async () => {
    if (response instanceof Error) throw response;
    return response;
  };

  try {
    return { changes, data: await api.apiFetch("/auth/logout", { method: "POST" }) };
  } catch (error) {
    return { changes, error };
  } finally {
    stop();
    globalThis.fetch = realFetch;
  }
}

test("only the server's word counts as a finished sign-out", async () => {
  const ended = await callWith(Response.json({ code: "SESSION_ENDED", message: "Idle" }, { status: 401 }));
  const broken = await callWith(Response.json({ message: "Internal server error" }, { status: 500 }));
  const offline = await callWith(new TypeError("Failed to fetch"));

  assert.equal(api.isSessionOver(ended.error), true);
  assert.equal(ended.changes[0].type, "ended");
  assert.equal(api.isSessionOver(broken.error), false);
  assert.equal(api.isSessionOver(offline.error), false);
  assert.match(offline.error.message, /reach the server/);
});

test("the session deadline comes from the server", async () => {
  const { changes } = await callWith(
    Response.json({}, { headers: { "X-Session-Expires-In": "600" } })
  );

  assert.equal(changes[0].type, "active");
  assert.ok(Math.abs(changes[0].expiresAt - Date.now() - 600000) < 1000);
});
