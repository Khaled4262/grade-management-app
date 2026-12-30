// Every test file runs in its own process with its own temporary database.
// These variables must be set before the app is loaded.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gradevault-test-"));

process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tempDir, "test.db");
process.env.SESSION_SECRET = crypto.randomBytes(32).toString("hex");

const bcrypt = require("bcrypt");
const sqlite3 = require("sqlite3");

// Synthetic password for synthetic accounts. It exists only in temporary databases.
const PASSWORD = "Synthetic-Pass-1!";
const passwordHash = bcrypt.hashSync(PASSWORD, 4);

// The tests' own connection, so results are checked without the app's helpers.
function openDatabase(file) {
  const raw = new sqlite3.Database(file);
  raw.configure("busyTimeout", 5000);

  const call = (method, sql, params) =>
    new Promise((resolve, reject) => {
      raw[method](sql, params, function (err, rows) {
        if (err) {
          reject(err);
        } else {
          resolve(method === "run" ? this.lastID : rows);
        }
      });
    });

  return {
    get: (sql, params = []) => call("get", sql, params),
    all: (sql, params = []) => call("all", sql, params),
    run: (sql, params = []) => call("run", sql, params),
    close: () => new Promise((resolve) => raw.close(resolve))
  };
}

async function startApp() {
  const { createApp } = require("../app");
  const appDb = require("../db/database");
  await appDb.ready;

  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  const url = `http://127.0.0.1:${server.address().port}`;
  const db = openDatabase(process.env.DB_PATH);

  // One browser: remembers its cookie between requests.
  function browser() {
    let cookie = "";

    async function request(method, route, body, headers = {}) {
      const isForm = body instanceof FormData;
      const isRaw = typeof body === "string";
      const response = await fetch(url + route, {
        method,
        headers: {
          ...(body === undefined || isForm ? {} : { "Content-Type": "application/json" }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers
        },
        body: isForm || isRaw ? body : body === undefined ? undefined : JSON.stringify(body)
      });
      const setCookie = response.headers.get("set-cookie");

      if (setCookie) {
        cookie = setCookie.split(";")[0];
      }

      const text = await response.text();
      let json = {};

      try {
        json = JSON.parse(text);
      } catch {
        // Not every response is JSON.
      }

      return { status: response.status, body: json, text, headers: response.headers };
    }

    return {
      get: (route) => request("GET", route),
      post: (route, body, headers) => request("POST", route, body, headers),
      put: (route) => request("PUT", route),
      remove: (route) => request("DELETE", route),
      patch: (route, body) => request("PATCH", route, body),
      login: (email, password = PASSWORD) =>
        request("POST", "/auth/login", { email, password }),
      upload: (content, { name = "grades.csv", type = "text/csv" } = {}) => {
        const form = new FormData();
        form.append("file", new Blob([content], { type }), name);
        return request("POST", "/grades/upload", form);
      }
    };
  }

  async function addUser(name, role, status = "active") {
    const email = `${name}@example.test`;
    const id = await db.run(
      `INSERT INTO users (full_name, email, password_hash, role, status)
       VALUES (?, ?, ?, ?, ?)`,
      [`Synthetic ${name}`, email, passwordHash, role, status]
    );

    return { id, email };
  }

  // Adds an active user and returns a browser signed in as them.
  async function signedIn(name, role) {
    const user = await addUser(name, role);
    const session = browser();
    const { status } = await session.login(user.email);

    if (status !== 200) {
      throw new Error(`Could not sign in as ${name}: ${status}`);
    }

    return { ...user, ...session };
  }

  async function addClass(name, { teachers = [], students = [] } = {}) {
    const id = await db.run("INSERT INTO classes (name) VALUES (?)", [name]);

    for (const { id: teacherId } of teachers) {
      await db.run("INSERT INTO class_teachers VALUES (?, ?)", [id, teacherId]);
    }

    for (const { id: studentId } of students) {
      await db.run("INSERT INTO class_students VALUES (?, ?)", [id, studentId]);
    }

    return { id, name };
  }

  const addGrade = (student, inClass, grade, uploadedBy) =>
    db.run(
      `INSERT INTO grades (student_id, class_id, course, assignment, grade, uploaded_by)
       VALUES (?, ?, ?, 'Lab 1', ?, ?)`,
      [student.id, inClass.id, inClass.name, grade, uploadedBy.id]
    );

  const count = async (table) => (await db.get(`SELECT COUNT(*) AS n FROM ${table}`)).n;

  async function stop() {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    await appDb.close();
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
  }

  return { url, db, browser, addUser, addClass, addGrade, signedIn, count, stop };
}

module.exports = { startApp, openDatabase, tempDir, PASSWORD, passwordHash };
