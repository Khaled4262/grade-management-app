// P2 010: who may see and change what. classes.test.js covers the limits
// between classes.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startApp } = require("./helpers");

let app;
let people;
let cs4417;

before(async () => {
  app = await startApp();
  people = {
    anonymous: app.browser(),
    studentA: await app.signedIn("student-a", "student"),
    studentB: await app.signedIn("student-b", "student"),
    teacher: await app.signedIn("teacher", "teacher"),
    admin: await app.signedIn("admin", "admin")
  };

  const { studentA, studentB, teacher, admin } = people;
  const members = { teachers: [teacher], students: [studentA, studentB] };
  cs4417 = await app.addClass("CS4417", members);
  const cs2043 = await app.addClass("CS2043", members);

  await app.addGrade(studentA, cs4417, 91, teacher);
  await app.addGrade(studentA, cs2043, 72, teacher);
  await app.addGrade(studentB, cs4417, 64, admin);
});
after(() => app.stop());

test("students see only their own grades", async () => {
  const seen = async (person) =>
    (await person.get("/grades")).body.grades.map((g) => `${g.course}:${g.grade}`).sort();

  assert.deepEqual(await seen(people.studentA), ["CS2043:72", "CS4417:91"]);
  assert.deepEqual(await seen(people.studentB), ["CS4417:64"]);
});

test("a student cannot pick another student through the request", async () => {
  const { grades } = (
    await people.studentA.get(`/grades?student_id=${people.studentB.id}&id=${people.studentB.id}`)
  ).body;

  assert.deepEqual(grades.map((g) => g.grade).sort(), [72, 91]);
});

test("an assigned teacher and an admin see the class grades", async () => {
  for (const person of [people.teacher, people.admin]) {
    assert.equal((await person.get("/grades")).body.grades.length, 3);
  }
});

const newGrade = () => ({
  student_id: people.studentA.id,
  course: "CS4417",
  assignment: "Lab 9",
  grade: 50
});
const csvRow = () => `student_id,course,assignment,grade\n${people.studentA.id},CS4417,Lab 9,50\n`;

const reads = [
  ["own profile", (p) => p.get("/auth/me"), ["studentA", "teacher", "admin"]],
  ["grades", (p) => p.get("/grades"), ["studentA", "teacher", "admin"]],
  ["roster", (p) => p.get("/users/students"), ["teacher", "admin"]],
  ["classes", (p) => p.get("/classes"), ["teacher", "admin"]],
  ["user list", (p) => p.get("/users"), ["admin"]],
  ["audit logs", (p) => p.get("/logs"), ["admin"]]
];

for (const [name, request, allowed] of reads) {
  test(`read access: ${name}`, async () => {
    for (const who of ["anonymous", "studentA", "teacher", "admin"]) {
      const expected = allowed.includes(who) ? 200 : who === "anonymous" ? 401 : 403;
      assert.equal((await request(people[who])).status, expected, who);
    }
  });
}

const deniedWrites = [
  ["create grade", (p) => p.post("/grades/create", newGrade()), ["anonymous", "studentA"]],
  ["upload grades", (p) => p.upload(csvRow()), ["anonymous", "studentA"]],
  [
    "create user",
    (p) => p.post("/users", { name: "X", email: "x@example.test", role: "admin" }),
    ["anonymous", "studentA", "teacher"]
  ],
  [
    "change status",
    (p) => p.patch(`/users/${people.studentB.id}/status`, { status: "suspended" }),
    ["anonymous", "studentA", "teacher"]
  ],
  [
    "reissue activation",
    (p) => p.post(`/users/${people.studentB.id}/activation`),
    ["anonymous", "studentA", "teacher"]
  ],
  [
    "create class",
    (p) => p.post("/classes", { name: "CS9999" }),
    ["anonymous", "studentA", "teacher"]
  ],
  ["delete class", (p) => p.remove(`/classes/${cs4417.id}`), ["anonymous", "studentA", "teacher"]],
  [
    "add class member",
    (p) => p.put(`/classes/${cs4417.id}/members/${people.studentA.id}`),
    ["anonymous", "studentA", "teacher"]
  ],
  [
    "remove class member",
    (p) => p.remove(`/classes/${cs4417.id}/members/${people.studentA.id}`),
    ["anonymous", "studentA", "teacher"]
  ],
  ["send feedback", (p) => p.post("/feedback", { message: "hello" }), ["anonymous"]],
  ["sign out", (p) => p.post("/auth/logout"), ["anonymous"]],
  [
    "change password",
    (p) => p.post("/auth/change-password", { oldPassword: "a", newPassword: "b" }),
    ["anonymous"]
  ]
];

for (const [name, request, denied] of deniedWrites) {
  test(`denied write changes nothing: ${name}`, async () => {
    const snapshot = async () => ({
      users: await app.db.all("SELECT * FROM users ORDER BY id"),
      grades: await app.db.all("SELECT * FROM grades ORDER BY id"),
      classes: await app.db.all("SELECT * FROM classes"),
      classTeachers: await app.db.all("SELECT * FROM class_teachers"),
      classStudents: await app.db.all("SELECT * FROM class_students"),
      uploads: await app.count("grade_uploads"),
      feedback: await app.count("feedback"),
      tokens: await app.count("activation_tokens")
    });
    const before = await snapshot();

    for (const who of denied) {
      const expected = who === "anonymous" ? 401 : 403;
      assert.equal((await request(people[who])).status, expected, who);
    }

    assert.deepEqual(await snapshot(), before);
  });
}

test("teachers and admins can create and upload grades", async () => {
  for (const person of [people.teacher, people.admin]) {
    assert.equal((await person.post("/grades/create", newGrade())).status, 201);
    assert.equal((await person.upload(csvRow())).status, 201);
  }
});

test("an admin cannot change their own status", async () => {
  const response = await people.admin.patch(`/users/${people.admin.id}/status`, {
    status: "suspended"
  });

  assert.equal(response.status, 400);
  assert.equal((await people.admin.get("/users")).status, 200);
});
