const express = require("express");
const { body, param } = require("express-validator");
const db = require("../db/database");
const { requireAdmin, requireTeacherOrAdmin } = require("../middleware/authMiddleware");
const { writeAudit } = require("../utils/audit");
const { validate } = require("../utils/validation");

const router = express.Router();

const classId = param("id").isInt({ min: 1 }).withMessage("Class id must be an integer").toInt();
const memberId = param("userId").isInt({ min: 1 }).withMessage("User id must be an integer").toInt();

// Teachers get the names of their own classes. Admins get every class with its members.
router.get("/", requireTeacherOrAdmin, async (req, res) => {
  if (req.user.role === "teacher") {
    const classes = await db.all(
      `SELECT c.id, c.name
       FROM classes c
       JOIN class_teachers t ON t.class_id = c.id
       WHERE t.teacher_id = ?
       ORDER BY c.name`,
      [req.user.id]
    );

    return res.json({ classes });
  }

  const members = (table, column) =>
    db.all(
      `SELECT m.class_id, u.id, u.full_name AS name, u.email, u.status
       FROM ${table} m
       JOIN users u ON u.id = m.${column}
       ORDER BY u.full_name, u.id`
    );
  const [classes, teachers, students] = await Promise.all([
    db.all("SELECT id, name FROM classes ORDER BY name"),
    members("class_teachers", "teacher_id"),
    members("class_students", "student_id")
  ]);
  const inClass = (rows, id) =>
    rows.filter((row) => row.class_id === id).map(({ class_id: _, ...user }) => user);

  return res.json({
    classes: classes.map((item) => ({
      ...item,
      teachers: inClass(teachers, item.id),
      students: inClass(students, item.id)
    }))
  });
});

router.post(
  "/",
  requireAdmin,
  [
    body("name")
      .isString()
      .withMessage("Class name is required")
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage("Class name must be 1 to 100 characters")
  ],
  validate,
  async (req, res) => {
    const { name } = req.body;

    const id = await db.transaction(async (tx) => {
      if (await tx.get("SELECT id FROM classes WHERE name = ?", [name])) {
        return null;
      }

      const { lastID } = await tx.run("INSERT INTO classes (name) VALUES (?)", [name]);
      await writeAudit(tx, {
        userEmail: req.user.email,
        action: "Class create",
        status: "success",
        ipAddress: req.ip,
        details: `class=${name}`
      });

      return lastID;
    });

    if (!id) {
      return res.status(409).json({ message: "A class with that name already exists" });
    }

    return res.status(201).json({ message: "Class created", class: { id, name } });
  }
);

router.delete("/:id", requireAdmin, [classId], validate, async (req, res) => {
  const outcome = await db.transaction(async (tx) => {
    const target = await tx.get("SELECT id, name FROM classes WHERE id = ?", [req.params.id]);

    if (!target) {
      return { status: 404, message: "Class not found" };
    }

    if (await tx.get("SELECT id FROM grades WHERE class_id = ? LIMIT 1", [target.id])) {
      return { status: 409, message: "This class has grades, so it cannot be deleted" };
    }

    await tx.run("DELETE FROM classes WHERE id = ?", [target.id]);
    await writeAudit(tx, {
      userEmail: req.user.email,
      action: "Class delete",
      status: "success",
      ipAddress: req.ip,
      details: `class=${target.name}`
    });

    return { status: 200, message: "Class deleted" };
  });

  return res.status(outcome.status).json({ message: outcome.message });
});

// The user's role decides whether they teach the class or are enrolled in it.
const memberTables = {
  teacher: { table: "class_teachers", column: "teacher_id" },
  student: { table: "class_students", column: "student_id" }
};

function changeMember(add) {
  return async (req, res) => {
    const outcome = await db.transaction(async (tx) => {
      const target = await tx.get("SELECT id, name FROM classes WHERE id = ?", [req.params.id]);
      const user = await tx.get("SELECT id, email, role, status FROM users WHERE id = ?", [
        req.params.userId
      ]);

      if (!target || !user) {
        return { status: 404, message: target ? "User not found" : "Class not found" };
      }

      const membership = memberTables[user.role];

      if (!membership) {
        return { status: 400, message: "Admins already have access to every class" };
      }

      if (add && user.status === "suspended") {
        return { status: 409, message: "Suspended users cannot be added to a class" };
      }

      const { table, column } = membership;
      const { changes } = await tx.run(
        add
          ? `INSERT OR IGNORE INTO ${table} (class_id, ${column}) VALUES (?, ?)`
          : `DELETE FROM ${table} WHERE class_id = ? AND ${column} = ?`,
        [target.id, user.id]
      );

      if (changes > 0) {
        await writeAudit(tx, {
          userEmail: req.user.email,
          action: add ? "Class member add" : "Class member remove",
          status: "success",
          ipAddress: req.ip,
          target: user,
          details: `class=${target.name} role=${user.role}`
        });
      }

      return { status: 200, message: add ? "Added to the class" : "Removed from the class" };
    });

    return res.status(outcome.status).json({ message: outcome.message });
  };
}

router.put("/:id/members/:userId", requireAdmin, [classId, memberId], validate, changeMember(true));
router.delete(
  "/:id/members/:userId",
  requireAdmin,
  [classId, memberId],
  validate,
  changeMember(false)
);

module.exports = router;
