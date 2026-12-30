const express = require("express");
const path = require("path");
const multer = require("multer");
const db = require("../db/database");
const { requireAuth, requireTeacherOrAdmin } = require("../middleware/authMiddleware");
const { logAudit, writeAudit } = require("../utils/audit");
const { validateGrade, insertGrade, parseGradeCsv } = require("../utils/grades");
const { logError } = require("../utils/logger");

const router = express.Router();

const allowedMimeTypes = ["text/csv", "application/vnd.ms-excel"];
const MAX_ROWS = 5000;
const MAX_REPORTED_ROWS = 50;

// Uploads stay in memory, so no copy of the student records reaches the disk.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 1
  },
  fileFilter: (req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();

    if (extension !== ".csv") {
      return cb(new Error("Only .csv files are allowed"));
    }

    if (!allowedMimeTypes.includes(file.mimetype)) {
      return cb(new Error("Invalid file type"));
    }

    cb(null, true);
  }
}).single("file");

router.get("/", requireAuth, async (req, res) => {
  if (req.user.role === "student") {
    const grades = await db.all(
      `SELECT
         id,
         course,
         assignment,
         grade,
         date(created_at) AS date
       FROM grades
       WHERE student_id = ?
       ORDER BY created_at DESC, id DESC`,
      [req.user.id]
    );

    return res.json({ grades });
  }

  // Teachers see the classes assigned to them, admins see everything.
  const isTeacher = req.user.role === "teacher";
  const grades = await db.all(
    `SELECT
       g.id,
       g.student_id,
       s.full_name AS student,
       g.course,
       g.assignment,
       g.grade,
       u.full_name AS uploadedBy,
       date(g.created_at) AS date
     FROM grades g
     JOIN users s ON g.student_id = s.id
     JOIN users u ON g.uploaded_by = u.id
     ${isTeacher ? "JOIN class_teachers t ON t.class_id = g.class_id AND t.teacher_id = ?" : ""}
     ORDER BY g.created_at DESC, g.id DESC`,
    isTeacher ? [req.user.id] : []
  );

  return res.json({ grades });
});

router.post("/create", requireTeacherOrAdmin, async (req, res) => {
  const result = await db.transaction(async (tx) => {
    const { value, errors, outOfScope } = await validateGrade(tx, req.user, req.body || {});

    if (errors.length > 0) {
      return { errors, outOfScope };
    }

    const { lastID } = await insertGrade(tx, value, req.user.id);

    await writeAudit(tx, {
      userEmail: req.user.email,
      action: "Grade create",
      status: "success",
      ipAddress: req.ip,
      details: `class=${value.gradedClass.name} student=${value.studentId}`
    });

    return { gradeId: lastID };
  });

  if (result.outOfScope && req.user.role === "teacher") {
    await logAudit({
      userEmail: req.user.email,
      action: "Grade create",
      status: "denied",
      ipAddress: req.ip
    });

    return res.status(403).json({
      message: "This is not one of your classes"
    });
  }

  if (result.errors) {
    return res.status(400).json({
      message: "Validation failed",
      errors: result.errors
    });
  }

  return res.status(201).json({
    message: "Grade created successfully",
    gradeId: result.gradeId
  });
});

// Imports the valid rows and counts every other row as skipped or failed.
async function importGrades(tx, rows, { user, ip, filename }) {
  const valid = [];
  const rejectedRows = [];

  for (const { row, data } of rows) {
    const { value, errors } = await validateGrade(tx, user, data);

    if (errors.length > 0) {
      rejectedRows.push({ row, reasons: errors.map((error) => error.message) });
    } else {
      valid.push({ row, value });
    }
  }

  const skipped = rejectedRows.length;
  let inserted = 0;

  for (const { row, value } of valid) {
    try {
      await insertGrade(tx, value, user.id);
      inserted += 1;
    } catch (err) {
      logError("Insert grade row error:", err);
      rejectedRows.push({ row, reasons: ["Could not be saved"] });
    }
  }

  const failed = valid.length - inserted;
  const complete = inserted === rows.length;
  const outcome = complete ? "success" : inserted > 0 ? "partial" : "failed";

  await tx.run(
    `INSERT INTO grade_uploads (uploaded_by, original_filename, stored_filename)
     VALUES (?, ?, 'not stored')`,
    [user.id, filename]
  );
  await writeAudit(tx, {
    userEmail: user.email,
    action: "CSV grade upload",
    status: outcome,
    ipAddress: ip,
    details: `submitted=${rows.length} inserted=${inserted} skipped=${skipped} failed=${failed}`
  });

  return {
    message: `${inserted} of ${rows.length} grade(s) imported.`,
    outcome,
    submitted: rows.length,
    inserted,
    skipped,
    failed,
    rejectedRows: rejectedRows.sort((a, b) => a.row - b.row).slice(0, MAX_REPORTED_ROWS)
  };
}

router.post("/upload", requireTeacherOrAdmin, (req, res, next) => {
  const refuseFile = async (message) => {
    await logAudit({
      userEmail: req.user.email,
      action: "CSV grade upload",
      status: "failed",
      ipAddress: req.ip,
      details: message
    });

    return res.status(400).json({ message });
  };

  upload(req, res, async (uploadErr) => {
    try {
      if (uploadErr) {
        return await refuseFile(uploadErr.message || "File upload failed");
      }

      if (!req.file) {
        return await refuseFile("CSV file is required");
      }

      const rows = await parseGradeCsv(req.file.buffer).catch(() => null);

      if (!rows) {
        return await refuseFile("Could not read the CSV file");
      }

      if (rows.length === 0) {
        return await refuseFile("CSV file is empty");
      }

      if (rows.length > MAX_ROWS) {
        return await refuseFile(`CSV file has more than ${MAX_ROWS} rows`);
      }

      const result = await db.transaction((tx) =>
        importGrades(tx, rows, {
          user: req.user,
          ip: req.ip,
          filename: req.file.originalname
        })
      );

      const status = result.inserted > 0 ? 201 : result.failed > 0 ? 500 : 422;
      return res.status(status).json(result);
    } catch (err) {
      await logAudit({
        userEmail: req.user.email,
        action: "CSV grade upload",
        status: "failed",
        ipAddress: req.ip,
        details: "The import was rolled back"
      });
      return next(err);
    }
  });
});

module.exports = router;
