const { Readable } = require("stream");
const csv = require("csv-parser");

function wholeNumber(value) {
  if (typeof value === "string" && /^\d{1,15}$/.test(value.trim())) {
    return Number(value.trim());
  }

  return Number.isSafeInteger(value) ? value : null;
}

const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

// Admins may grade in every class, teachers only in classes assigned to them.
function findGradableClass(connection, user, name) {
  if (user.role === "admin") {
    return connection.get("SELECT id, name FROM classes WHERE name = ?", [name]);
  }

  return connection.get(
    `SELECT c.id, c.name
     FROM classes c
     JOIN class_teachers t ON t.class_id = c.id
     WHERE c.name = ? AND t.teacher_id = ?`,
    [name, user.id]
  );
}

// Suspended accounts and staff never count as students of a class.
function isStudentOfClass(connection, studentId, classId) {
  return connection.get(
    `SELECT u.id
     FROM class_students s
     JOIN users u ON u.id = s.student_id
     WHERE s.class_id = ? AND u.id = ? AND u.role = 'student' AND u.status != 'suspended'`,
    [classId, studentId]
  );
}

// The one validator for single grades and CSV rows. `outOfScope` is true when
// the class is not one the user may grade in. For a teacher, an unknown class
// and someone else's class look the same.
async function validateGrade(connection, user, input) {
  const studentId = wholeNumber(input.student_id);
  const course = trimmed(input.course);
  const assignment = trimmed(input.assignment);
  const grade = wholeNumber(input.grade);
  const errors = [];
  const gradedClass = course ? await findGradableClass(connection, user, course) : null;
  const outOfScope = Boolean(course) && !gradedClass;

  if (studentId === null) {
    errors.push({ field: "student_id", message: "student_id must be a whole number" });
  } else if (gradedClass && !(await isStudentOfClass(connection, studentId, gradedClass.id))) {
    errors.push({ field: "student_id", message: "student_id is not a student in this class" });
  }

  if (!course) {
    errors.push({ field: "course", message: "Course is required" });
  } else if (outOfScope) {
    errors.push({
      field: "course",
      message: user.role === "admin" ? "This class does not exist" : "This is not one of your classes"
    });
  }

  if (!assignment) {
    errors.push({ field: "assignment", message: "Assignment is required" });
  }

  if (grade === null || grade < 0 || grade > 100) {
    errors.push({ field: "grade", message: "Grade must be a whole number from 0 to 100" });
  }

  return { value: { studentId, gradedClass, assignment, grade }, errors, outOfScope };
}

function insertGrade(connection, value, uploadedBy) {
  return connection.run(
    `INSERT INTO grades (student_id, class_id, course, assignment, grade, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      value.studentId,
      value.gradedClass.id,
      value.gradedClass.name,
      value.assignment,
      value.grade,
      uploadedBy
    ]
  );
}

// Returns [{ row, data }]. `row` matches the spreadsheet row: the header is
// row 1, so the first grade is row 2. Fully blank rows are ignored.
function parseGradeCsv(buffer) {
  return new Promise((resolve, reject) => {
    const rows = [];
    let row = 1;

    Readable.from([buffer])
      .pipe(csv({ mapHeaders: ({ header }) => header.trim() }))
      .on("data", (data) => {
        row += 1;

        if (Object.values(data).some((cell) => String(cell).trim() !== "")) {
          rows.push({ row, data });
        }
      })
      .on("end", () => resolve(rows))
      .on("error", reject);
  });
}

module.exports = { validateGrade, insertGrade, parseGradeCsv };
