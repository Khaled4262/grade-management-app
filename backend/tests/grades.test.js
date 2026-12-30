// P2 006, 007 and 008: grade validation, import results and upload storage.
const { test, before, beforeEach, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { startApp, tempDir } = require("./helpers");

let app;
let teacher;
let student;
let invited;
let suspended;

before(async () => {
  app = await startApp();
  teacher = await app.signedIn("teacher", "teacher");
  student = await app.addUser("student", "student");
  invited = await app.addUser("invited", "student", "pending");
  suspended = await app.addUser("suspended", "student", "suspended");
  const members = { teachers: [teacher], students: [student, invited, suspended] };
  await app.addClass("CS4417", members);
  await app.addClass("FAIL", members);
});
beforeEach(async () => {
  await app.db.run("DELETE FROM grades");
  await app.db.run("DELETE FROM audit_logs");
});
after(() => app.stop());

const csv = (...rows) => ["student_id,course,assignment,grade", ...rows].join("\n");
const lastUploadAudit = () =>
  app.db.get(
    "SELECT status, details FROM audit_logs WHERE action = 'CSV grade upload' ORDER BY id DESC"
  );

test("single and CSV writes reject the same bad values", async () => {
  const cases = [
    ["staff id", [teacher.id, "CS4417", "Lab 1", 80]],
    ["unknown student", [99999, "CS4417", "Lab 1", 80]],
    ["suspended student", [suspended.id, "CS4417", "Lab 1", 80]],
    ["blank mark", [student.id, "CS4417", "Lab 1", ""]],
    ["whitespace mark", [student.id, "CS4417", "Lab 1", "  "]],
    ["whitespace course", [student.id, "   ", "Lab 1", 80]],
    ["whitespace assignment", [student.id, "CS4417", "  ", 80]],
    ["mark above 100", [student.id, "CS4417", "Lab 1", 101]],
    ["negative mark", [student.id, "CS4417", "Lab 1", -1]],
    ["decimal mark", [student.id, "CS4417", "Lab 1", 80.5]],
    ["hex mark", [student.id, "CS4417", "Lab 1", "0x10"]],
    ["blank student id", ["", "CS4417", "Lab 1", 80]]
  ];

  for (const [name, [student_id, course, assignment, grade]] of cases) {
    const single = await teacher.post("/grades/create", { student_id, course, assignment, grade });
    assert.equal(single.status, 400, `single: ${name}`);
    assert.equal(single.body.errors.length, 1, `single: ${name}`);
  }

  const upload = await teacher.upload(csv(...cases.map(([, values]) => values.join(","))));
  assert.equal(upload.status, 422);
  assert.deepEqual(
    upload.body.rejectedRows.map((r) => r.row),
    cases.map((_, index) => index + 2)
  );
  assert.equal(await app.count("grades"), 0);
});

test("missing, boolean and list values are rejected", async () => {
  for (const grade of [undefined, null, true, [90], { a: 1 }]) {
    const response = await teacher.post("/grades/create", {
      student_id: student.id,
      course: "CS4417",
      assignment: "Lab 1",
      grade
    });
    assert.equal(response.status, 400, JSON.stringify(grade));
  }
});

test("marks of 0 and 100 are accepted on both paths", async () => {
  for (const grade of [0, 100]) {
    const single = await teacher.post("/grades/create", {
      student_id: student.id,
      course: " CS4417 ",
      assignment: "Single",
      grade
    });
    assert.equal(single.status, 201);
  }

  const upload = await teacher.upload(
    csv(`${student.id},CS4417,Csv,0`, `${invited.id}, CS4417 ,Csv, 100 `)
  );
  assert.equal(upload.status, 201);

  assert.deepEqual(await app.db.all("SELECT course, grade FROM grades ORDER BY id"), [
    { course: "CS4417", grade: 0 },
    { course: "CS4417", grade: 100 },
    { course: "CS4417", grade: 0 },
    { course: "CS4417", grade: 100 }
  ]);
});

test("a mixed upload reports what really happened", async () => {
  const response = await teacher.upload(
    csv(
      `${student.id},CS4417,Lab 1,88`,
      `${teacher.id},CS4417,Lab 1,88`,
      "",
      `${student.id},CS4417,Lab 2,`,
      `${student.id},CS4417,Lab 3,70`
    )
  );

  assert.equal(response.status, 201);
  assert.deepEqual(response.body, {
    message: "2 of 4 grade(s) imported.",
    outcome: "partial",
    submitted: 4,
    inserted: 2,
    skipped: 2,
    failed: 0,
    rejectedRows: response.body.rejectedRows
  });
  assert.deepEqual(response.body.rejectedRows[0], {
    row: 3,
    reasons: ["student_id is not a student in this class"]
  });
  assert.equal(await app.count("grades"), 2);
  assert.deepEqual(await lastUploadAudit(), {
    status: "partial",
    details: "submitted=4 inserted=2 skipped=2 failed=0"
  });
});

test("database failures are counted and never reported as success", async () => {
  const errors = mock.method(console, "error", () => {});
  await app.db.run(`
    CREATE TRIGGER fail_some BEFORE INSERT ON grades WHEN NEW.course = 'FAIL'
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);

  const partial = await teacher.upload(
    csv(`${student.id},FAIL,Lab 1,88`, `${student.id},CS4417,Lab 1,88`)
  );
  const partialAudit = await lastUploadAudit();
  const failed = await teacher.upload(csv(`${student.id},FAIL,Lab 1,88`));
  const failedAudit = await lastUploadAudit();

  await app.db.run("DROP TRIGGER fail_some");
  errors.mock.restore();

  assert.equal(partial.body.outcome, "partial");
  assert.equal(partial.body.failed, 1);
  assert.equal(partialAudit.status, "partial");
  assert.equal(failed.status, 500);
  assert.equal(failed.body.outcome, "failed");
  assert.equal(failedAudit.status, "failed");
  assert.equal(await app.count("grades"), 1);
});

test("a fully valid upload is logged as success", async () => {
  // A leading byte order mark is what Excel writes.
  const response = await teacher.upload(`\uFEFF${csv(`${student.id},CS4417,Lab 1,88`)}`);

  assert.equal(response.body.outcome, "success");
  assert.equal((await lastUploadAudit()).status, "success");
});

test("unsuitable files are refused", async () => {
  const good = csv(`${student.id},CS4417,Lab 1,88`);
  const refused = [
    await teacher.upload(good, { name: "grades.txt" }),
    await teacher.upload(good, { type: "application/x-msdownload" }),
    await teacher.upload("x".repeat(2 * 1024 * 1024 + 1)),
    await teacher.upload(""),
    await teacher.upload(csv()),
    await teacher.upload(csv(...Array(5001).fill(`${student.id},CS4417,Lab 1,88`)))
  ];

  for (const response of refused) {
    assert.equal(response.status, 400, response.body.message);
    assert.equal((await lastUploadAudit()).status, "failed");
  }

  assert.equal(await app.count("grades"), 0);
});

test("no upload leaves a file behind", async () => {
  const marker = `synthetic-${Date.now()}`;
  const uploads = path.join(__dirname, "..", "uploads");
  const listing = () => ({
    uploads: fs.existsSync(uploads) ? fs.readdirSync(uploads) : [],
    data: fs.readdirSync(tempDir).filter((name) => !name.startsWith("test.db")),
    temp: fs.readdirSync(os.tmpdir()).filter((name) => name.includes(marker))
  });
  const before = listing();
  const name = `${marker}.csv`;

  await teacher.upload(csv(`${student.id},CS4417,Lab 1,88`), { name });
  await teacher.upload(csv("bad,row,,"), { name });
  await teacher.upload('"unclosed\u0000,quote', { name });
  await teacher.upload("x".repeat(2 * 1024 * 1024 + 1), { name });

  // An upload the client abandons half way.
  await new Promise((resolve) => {
    const request = http.request(`${app.url}/grades/upload`, {
      method: "POST",
      headers: {
        "Content-Type": "multipart/form-data; boundary=b",
        "Content-Length": 100000
      }
    });
    request.on("error", resolve);
    request.write(
      `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\nstudent_id`,
      () => setTimeout(() => request.destroy(new Error("abandoned")), 50)
    );
  });

  assert.deepEqual(listing(), before);

  const record = await app.db.get("SELECT * FROM grade_uploads ORDER BY id DESC");
  assert.equal(record.original_filename, name);
  assert.equal(record.stored_filename, "not stored");
});
