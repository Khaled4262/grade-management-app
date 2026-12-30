const express = require("express");
const { body, param } = require("express-validator");
const db = require("../db/database");
const { requireAdmin, requireTeacherOrAdmin } = require("../middleware/authMiddleware");
const { issueActivation, revokeActivations } = require("../utils/activation");
const { writeAudit } = require("../utils/audit");
const { UNSET_PASSWORD } = require("../utils/passwords");
const { validate } = require("../utils/validation");

const router = express.Router();

const userId = param("id").isInt({ min: 1 }).withMessage("User id must be an integer").toInt();

router.get("/", requireAdmin, async (req, res) => {
  const users = await db.all(
    `SELECT
       id,
       full_name AS name,
       email,
       role,
       status,
       password_hash = ? AS awaitingActivation,
       date(created_at) AS joined
     FROM users
     ORDER BY created_at DESC, id DESC`,
    [UNSET_PASSWORD]
  );

  return res.json({
    users: users.map((user) => ({
      ...user,
      awaitingActivation: Boolean(user.awaitingActivation)
    }))
  });
});

router.get("/students", requireTeacherOrAdmin, async (req, res) => {
  // Teachers see students of their own classes, and only those shared classes.
  const isTeacher = req.user.role === "teacher";
  const users = await db.all(
    `SELECT
       u.id,
       u.full_name AS name,
       u.email,
       u.role,
       u.status,
       date(u.created_at) AS joined,
       json_group_array(c.name) FILTER (WHERE c.name IS NOT NULL) AS classes
     FROM users u
     LEFT JOIN class_students s ON s.student_id = u.id
     LEFT JOIN classes c ON c.id = s.class_id
     ${isTeacher ? "JOIN class_teachers t ON t.class_id = c.id AND t.teacher_id = ?" : ""}
     WHERE u.role = 'student'
     GROUP BY u.id
     ORDER BY u.full_name ASC, u.id ASC`,
    isTeacher ? [req.user.id] : []
  );

  return res.json({
    users: users.map((user) => ({ ...user, classes: JSON.parse(user.classes).sort() }))
  });
});

router.post(
  "/",
  requireAdmin,
  [
    body("name")
      .isString()
      .withMessage("Name is required")
      .trim()
      .notEmpty()
      .withMessage("Name is required"),
    body("email")
      .isEmail()
      .withMessage("Valid email is required")
      .normalizeEmail(),
    body("role")
      .isIn(["student", "teacher", "admin"])
      .withMessage("Role must be student, teacher, or admin")
  ],
  validate,
  async (req, res) => {
    const { name, email, role } = req.body;

    const created = await db.transaction(async (tx) => {
      if (await tx.get("SELECT id FROM users WHERE email = ?", [email])) {
        return null;
      }

      const { lastID } = await tx.run(
        `INSERT INTO users (full_name, email, password_hash, role, status)
         VALUES (?, ?, ?, ?, 'pending')`,
        [name, email, UNSET_PASSWORD, role]
      );
      const activation = await issueActivation(tx, lastID, req.user.id);

      await writeAudit(tx, {
        userEmail: req.user.email,
        action: "Admin create user",
        status: "success",
        ipAddress: req.ip,
        target: { id: lastID, email },
        details: `role=${role}`
      });

      return { id: lastID, activation };
    });

    if (!created) {
      return res.status(409).json({
        message: "An account with that email already exists"
      });
    }

    return res.status(201).json({
      message: "User created. Send them the activation link so they can set a password.",
      user: {
        id: created.id,
        name,
        email,
        role,
        status: "pending"
      },
      activation: created.activation
    });
  }
);

router.post("/:id/activation", requireAdmin, [userId], validate, async (req, res) => {
  const outcome = await db.transaction(async (tx) => {
    const target = await tx.get("SELECT id, email, status, password_hash FROM users WHERE id = ?", [
      req.params.id
    ]);

    if (!target) {
      return { status: 404, body: { message: "User not found" } };
    }

    if (target.password_hash !== UNSET_PASSWORD || target.status !== "pending") {
      return {
        status: 409,
        body: { message: "Only accounts waiting for activation can get a new link" }
      };
    }

    const activation = await issueActivation(tx, target.id, req.user.id);

    await writeAudit(tx, {
      userEmail: req.user.email,
      action: "Activation link reissue",
      status: "success",
      ipAddress: req.ip,
      target
    });

    return {
      status: 201,
      body: { message: "New activation link created. Earlier links no longer work.", activation }
    };
  });

  return res.status(outcome.status).json(outcome.body);
});

router.patch(
  "/:id/status",
  requireAdmin,
  [
    userId,
    body("status")
      .isIn(["active", "suspended", "pending"])
      .withMessage("Status must be active, suspended, or pending")
  ],
  validate,
  async (req, res) => {
    const { status } = req.body;

    if (req.user.id === req.params.id) {
      return res.status(400).json({
        message: "You cannot change your own account status"
      });
    }

    // The status change and its audit entry are saved together or not at all.
    const outcome = await db.transaction(async (tx) => {
      const target = await tx.get(
        "SELECT id, email, role, status, password_hash FROM users WHERE id = ?",
        [req.params.id]
      );

      if (!target) {
        return { status: 404, message: "User not found" };
      }

      if (status === "active" && target.password_hash === UNSET_PASSWORD) {
        return {
          status: 409,
          message: "This user has not set a password yet. Send them an activation link instead."
        };
      }

      await tx.run("UPDATE users SET status = ? WHERE id = ?", [status, target.id]);

      if (status === "suspended") {
        await revokeActivations(tx, target.id);
      }

      const approved = target.status === "pending" && status === "active";

      await writeAudit(tx, {
        userEmail: req.user.email,
        action: approved ? "Account approval" : `Admin status change to ${status}`,
        status: "success",
        ipAddress: req.ip,
        target,
        details: `role=${target.role} from=${target.status} to=${status}`
      });

      return { status: 200, message: "User status updated successfully" };
    });

    return res.status(outcome.status).json({ message: outcome.message });
  }
);

module.exports = router;
