// P2 003: teachers see and grade only the classes an admin assigned to them.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp } = require("./helpers");

let app;
let admin;
let teacherA;
let teacherB;
let onlyA;
let onlyB;
let both;
let classA;
let classB;

before(async () => {
  app = await startApp();
  admin = await app.signedIn("admin", "admin");
  teacherA = await app.signedIn("teacher-a", "teacher");
  teacherB = await app.signedIn("teacher-b", "teacher");
  onlyA = await app.signedIn("only-a", "student");
  onlyB = await app.addUser("only-b", "student");
  both = await app.addUser("both", "student");
  classA = await app.addClass("CS-A", { teachers: [teacherA], students: [onlyA, both] });
  classB = await app.addClass("CS-B", { teachers: [teacherB], students: [onlyB, both] });

  await app.addGrade(onlyA, classA, 71, teacherA);
  await app.addGrade(both, classA, 72, teacherA);
  await app.addGrade(both, classB, 73, teacherB);
  await app.addGrade(onlyB, classB, 74, teacherB);
});
after(() => app.stop());

const marks = async (person) =>
  (await person.get("/grades")).body.grades.map((g) => g.grade).sort();
const roster = async (person) =>
  Object.fromEntries(
    (await person.get("/users/students")).body.users.map((u) => [u.email, u.classes])
  );
const grade = (student, course, extra = {}) => ({
  student_id: student.id,
  course,
  assignment: "Lab 2",
  grade: 50,
  ...extra
});

test("each teacher sees exactly the grades of their class", async () => {
  assert.deepEqual(await marks(teacherA), [71, 72]);
  assert.deepEqual(await marks(teacherB), [73, 74]);
  assert.deepEqual(await marks(admin), [71, 72, 73, 74]);
  assert.deepEqual(await marks(onlyA), [71]);
});

test("each teacher sees exactly their students and only shared classes", async () => {
  assert.deepEqual(await roster(teacherA), { [onlyA.email]: ["CS-A"], [both.email]: ["CS-A"] });
  assert.deepEqual(await roster(teacherB), { [onlyB.email]: ["CS-B"], [both.email]: ["CS-B"] });
  assert.deepEqual(await roster(admin), {
    [onlyA.email]: ["CS-A"],
    [onlyB.email]: ["CS-B"],
    [both.email]: ["CS-A", "CS-B"]
  });
});

test("the class list shows teachers only their own classes", async () => {
  assert.deepEqual((await teacherA.get("/classes")).body.classes, [classA]);

  const all = (await admin.get("/classes")).body.classes;
  assert.deepEqual(all.map((c) => c.name), ["CS-A", "CS-B"]);
  assert.deepEqual(all[0].teachers.map((u) => u.id), [teacherA.id]);
  assert.deepEqual(all[0].students.map((u) => u.id).sort(), [onlyA.id, both.id].sort());
});

test("single grades outside the teacher's class are refused", async () => {
  const before = await app.count("grades");
  const other = await teacherA.post("/grades/create", grade(both, "CS-B"));
  const unknown = await teacherA.post("/grades/create", grade(both, "NO-SUCH-CLASS"));

  assert.equal(other.status, 403);
  // The answer does not reveal which classes exist.
  assert.equal(unknown.status, 403);
  assert.deepEqual(other.body, unknown.body);

  assert.equal((await teacherA.post("/grades/create", grade(onlyB, "CS-A"))).status, 400);
  assert.equal(await app.count("grades"), before);

  const denied = await app.db.get("SELECT * FROM audit_logs WHERE status = 'denied'");
  assert.equal(denied.user_email, teacherA.email);
});

test("CSV rows outside the teacher's class are skipped", async () => {
  const rows = [
    [both.id, "CS-A"],
    [both.id, "CS-B"],
    [onlyB.id, "CS-A"],
    [onlyB.id, "CS-B"],
    [onlyA.id, "cs-a"]
  ].map(([id, course]) => `${id},${course},Import,60`);
  const { body } = await teacherA.upload(["student_id,course,assignment,grade", ...rows].join("\n"));

  assert.equal(body.inserted, 2);
  assert.deepEqual(body.rejectedRows, [
    { row: 3, reasons: ["This is not one of your classes"] },
    { row: 4, reasons: ["student_id is not a student in this class"] },
    { row: 5, reasons: ["This is not one of your classes"] }
  ]);
  assert.deepEqual(
    await app.db.all("SELECT DISTINCT class_id, course FROM grades WHERE assignment = 'Import'"),
    [{ class_id: classA.id, course: "CS-A" }]
  );
  await app.db.run("DELETE FROM grades WHERE assignment = 'Import'");
});

test("admins grade in any existing class, but only enrolled students", async () => {
  assert.equal((await admin.post("/grades/create", grade(onlyB, "CS-B"))).status, 201);
  assert.equal((await admin.post("/grades/create", grade(onlyA, "CS-B"))).status, 400);
  assert.equal((await admin.post("/grades/create", grade(onlyA, "NO-SUCH-CLASS"))).status, 400);
  await app.db.run("DELETE FROM grades WHERE assignment = 'Lab 2'");
});

test("assignment changes apply to the next request of an open session", async () => {
  const path = `/classes/${classB.id}/members/${teacherA.id}`;

  assert.equal((await admin.put(path)).status, 200);
  assert.deepEqual(await marks(teacherA), [71, 72, 73, 74]);

  assert.equal((await admin.remove(path)).status, 200);
  assert.deepEqual(await marks(teacherA), [71, 72]);
  assert.equal((await teacherA.post("/grades/create", grade(both, "CS-B"))).status, 403);
});

test("a teacher without classes sees nothing", async () => {
  const idle = await app.signedIn("no-classes", "teacher");

  assert.deepEqual(await marks(idle), []);
  assert.deepEqual(await roster(idle), {});
  assert.equal((await idle.post("/grades/create", grade(onlyA, "CS-A"))).status, 403);
});

test("a student who becomes a teacher gains no class access", async () => {
  const promoted = await app.addUser("promoted", "student");
  await admin.put(`/classes/${classA.id}/members/${promoted.id}`);
  await app.db.run("UPDATE users SET role = 'teacher' WHERE id = ?", [promoted.id]);

  const session = app.browser();
  await session.login(promoted.email);
  assert.deepEqual(await marks(session), []);
});

test("an unenrolled student keeps their grades but gets no new ones", async () => {
  const path = `/classes/${classA.id}/members/${onlyA.id}`;

  await admin.remove(path);
  assert.deepEqual(await marks(onlyA), [71]);
  assert.equal((await teacherA.post("/grades/create", grade(onlyA, "CS-A"))).status, 400);
  await admin.put(path);
});

test("admins manage classes and every change is audited once", async () => {
  const created = await admin.post("/classes", { name: "  CS-NEW  " });
  const { id } = created.body.class;
  const member = `/classes/${id}/members/${onlyB.id}`;

  assert.equal(created.status, 201);
  assert.equal(created.body.class.name, "CS-NEW");
  assert.equal((await admin.post("/classes", { name: "cs-new" })).status, 409);
  assert.equal((await admin.post("/classes", { name: "   " })).status, 400);

  // Repeating a change is harmless and is not logged again.
  for (const call of [admin.put, admin.put, admin.remove, admin.remove]) {
    assert.equal((await call(member)).status, 200);
  }

  assert.equal((await admin.remove(`/classes/${id}`)).status, 200);

  const log = await app.db.all(
    "SELECT user_email, action, target_email FROM audit_logs WHERE details LIKE 'class=CS-NEW%' ORDER BY id"
  );
  assert.deepEqual(log, [
    { user_email: admin.email, action: "Class create", target_email: null },
    { user_email: admin.email, action: "Class member add", target_email: onlyB.email },
    { user_email: admin.email, action: "Class member remove", target_email: onlyB.email },
    { user_email: admin.email, action: "Class delete", target_email: null }
  ]);
});

test("invalid class changes are refused", async () => {
  const suspended = await app.addUser("suspended", "student", "suspended");

  assert.equal((await admin.put(`/classes/${classA.id}/members/${suspended.id}`)).status, 409);
  assert.equal((await admin.put(`/classes/${classA.id}/members/${admin.id}`)).status, 400);
  assert.equal((await admin.put(`/classes/${classA.id}/members/99999`)).status, 404);
  assert.equal((await admin.put(`/classes/99999/members/${onlyA.id}`)).status, 404);
  assert.equal((await admin.remove("/classes/99999")).status, 404);

  // Deleting a class must never delete grades.
  assert.equal((await admin.remove(`/classes/${classA.id}`)).status, 409);
  assert.deepEqual(await marks(teacherA), [71, 72]);
});
