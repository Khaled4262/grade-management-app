const express = require("express");
const { ipKeyGenerator } = require("express-rate-limit");
const { body } = require("express-validator");
const db = require("../db/database");
const {
  requireAuth,
  startSession,
  endSession,
  publicUser
} = require("../middleware/authMiddleware");
const { logAudit, writeAudit } = require("../utils/audit");
const { findActivation } = require("../utils/activation");
const passwords = require("../utils/passwords");
const { AttemptLimiter, limitBySource, refuse, MINUTE } = require("../utils/throttle");
const { validate, strongPassword } = require("../utils/validation");

const router = express.Router();

// Password hashing is deliberately slow, so every route that hashes has a cap.
const loginSourceLimit = limitBySource({ windowMs: MINUTE, max: 50 });
const registerSourceLimit = limitBySource({ windowMs: 15 * MINUTE, max: 20 });
const activateSourceLimit = limitBySource({ windowMs: 15 * MINUTE, max: 20 });
const passwordSourceLimit = limitBySource({ windowMs: 15 * MINUTE, max: 20 });

// Five tries per account from one address. The higher account-wide limit slows
// guessing spread over many addresses without letting one address lock out the
// account's owner.
const loginPairLimit = new AttemptLimiter({ limit: 5 });
const loginAccountLimit = new AttemptLimiter({ limit: 50 });
const passwordChangeLimit = new AttemptLimiter({ limit: 5 });

const isUniqueViolation = (err) =>
  err.code === "SQLITE_CONSTRAINT" && err.message.includes("UNIQUE");

router.post(
  "/register",
  registerSourceLimit,
  [
    body("name")
      .isString()
      .withMessage("Name is required")
      .trim()
      .notEmpty()
      .withMessage("Name is required"),
    body("email")
      .isEmail()
      .withMessage("Invalid email format")
      .normalizeEmail(),
    body("role")
      .isIn(["student", "teacher"])
      .withMessage("Role must be student or teacher"),
    strongPassword("password"),
    body("confirmPassword")
      .notEmpty()
      .withMessage("Confirm password is required")
  ],
  validate,
  async (req, res) => {
    const { name, email, role, password, confirmPassword } = req.body;

    if (password !== confirmPassword) {
      return res.status(400).json({
        message: "Passwords do not match"
      });
    }

    const emailTaken = () =>
      res.status(409).json({
        message: "An account with that email already exists"
      });

    if (await db.get("SELECT id FROM users WHERE email = ?", [email])) {
      return emailTaken();
    }

    const status = role === "teacher" ? "pending" : "active";
    const passwordHash = await passwords.hash(password);

    try {
      await db.run(
        `INSERT INTO users (full_name, email, password_hash, role, status)
         VALUES (?, ?, ?, ?, ?)`,
        [name, email, passwordHash, role, status]
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        return emailTaken();
      }

      throw err;
    }

    await logAudit({
      userEmail: email,
      action: "Register",
      status: "success",
      ipAddress: req.ip,
      details: `role=${role} account=${status}`
    });

    return res.status(201).json({
      status,
      message:
        status === "pending"
          ? "Teacher request received. You can sign in once an administrator approves it."
          : "Account created successfully. You can now sign in."
    });
  }
);

router.post(
  "/login",
  loginSourceLimit,
  [
    body("email")
      .isEmail()
      .withMessage("Invalid email format")
      .normalizeEmail(),
    body("password")
      .isString()
      .withMessage("Password is required")
      .notEmpty()
      .withMessage("Password is required")
  ],
  validate,
  async (req, res) => {
    const { email, password } = req.body;
    const pairKey = `${ipKeyGenerator(req.ip)}|${email}`;
    const audit = (status) =>
      logAudit({
        userEmail: email,
        action: "Login",
        status,
        ipAddress: req.ip
      });

    const waitSeconds = loginPairLimit.take(pairKey) || loginAccountLimit.take(email);

    if (waitSeconds) {
      await audit("blocked_rate_limit");
      return refuse(res, waitSeconds);
    }

    const user = await db.get("SELECT * FROM users WHERE email = ?", [email]);
    const match = Boolean(user) && (await passwords.verify(password, user.password_hash));

    if (!match) {
      await audit("failed");
      return res.status(401).json({
        message: "Invalid credentials"
      });
    }

    loginPairLimit.clear(pairKey);
    loginAccountLimit.refund(email);

    // Checked after the password, so only the owner learns the account status.
    if (user.status !== "active") {
      await audit(`blocked_${user.status}`);
      return res.status(403).json({
        message:
          user.status === "pending" ? "Account pending admin approval" : "Account is suspended"
      });
    }

    await startSession(req, res, user);
    await audit("success");

    return res.json({
      message: "Login successful",
      user: publicUser(user)
    });
  }
);

router.post(
  "/activate",
  activateSourceLimit,
  [
    body("token")
      .isString()
      .withMessage("Activation link is required")
      .notEmpty()
      .withMessage("Activation link is required"),
    strongPassword("password"),
    body("confirmPassword")
      .notEmpty()
      .withMessage("Confirm password is required")
  ],
  validate,
  async (req, res) => {
    const { token, password, confirmPassword } = req.body;

    if (password !== confirmPassword) {
      return res.status(400).json({
        message: "Passwords do not match"
      });
    }

    const refused = () =>
      res.status(400).json({
        message: "This activation link is invalid, used or expired. Ask an administrator for a new one."
      });

    if (!(await findActivation(db, token))) {
      return refused();
    }

    const passwordHash = await passwords.hash(password);

    // Checked again inside the transaction, so a link works only once.
    const activated = await db.transaction(async (tx) => {
      const activation = await findActivation(tx, token);

      if (!activation) {
        return false;
      }

      await tx.run("UPDATE activation_tokens SET used_at = ? WHERE id = ?", [
        Date.now(),
        activation.id
      ]);
      await tx.run("UPDATE users SET password_hash = ?, status = 'active' WHERE id = ?", [
        passwordHash,
        activation.user_id
      ]);
      await writeAudit(tx, {
        userEmail: activation.email,
        action: "Account activation",
        status: "success",
        ipAddress: req.ip
      });

      return true;
    });

    if (!activated) {
      return refused();
    }

    return res.json({
      message: "Password set. You can now sign in."
    });
  }
);

router.post("/logout", requireAuth, async (req, res) => {
  await endSession(req, res);
  await logAudit({
    userEmail: req.user.email,
    action: "Logout",
    status: "success",
    ipAddress: req.ip
  });

  res.removeHeader("X-Session-Expires-In");
  return res.json({
    message: "Logout successful"
  });
});

router.get("/me", requireAuth, (req, res) => {
  return res.json({
    user: req.user
  });
});

router.post(
  "/change-password",
  requireAuth,
  passwordSourceLimit,
  [
    body("oldPassword")
      .isString()
      .withMessage("Old password is required")
      .notEmpty()
      .withMessage("Old password is required"),
    strongPassword("newPassword", "New password")
  ],
  validate,
  async (req, res) => {
    const { oldPassword, newPassword } = req.body;
    const audit = (status) =>
      logAudit({
        userEmail: req.user.email,
        action: "Password change",
        status,
        ipAddress: req.ip
      });

    const waitSeconds = passwordChangeLimit.take(req.user.id);

    if (waitSeconds) {
      await audit("blocked_rate_limit");
      return refuse(res, waitSeconds);
    }

    const { password_hash: currentHash } = await db.get(
      "SELECT password_hash FROM users WHERE id = ?",
      [req.user.id]
    );

    if (!(await passwords.verify(oldPassword, currentHash))) {
      await audit("failed");
      return res.status(401).json({
        message: "Old password is incorrect"
      });
    }

    const newHash = await passwords.hash(newPassword);

    // Matching the old hash stops two overlapping changes from both succeeding.
    // The database trigger ends every session of this user.
    const { changes } = await db.run(
      "UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?",
      [newHash, req.user.id, currentHash]
    );

    if (changes === 0) {
      await audit("failed");
      return res.status(409).json({
        message: "The password was changed by another request. Please sign in again."
      });
    }

    passwordChangeLimit.clear(req.user.id);
    await endSession(req, res);
    await audit("success");

    res.removeHeader("X-Session-Expires-In");
    return res.json({
      message: "Password changed successfully. Please sign in again."
    });
  }
);

module.exports = router;
