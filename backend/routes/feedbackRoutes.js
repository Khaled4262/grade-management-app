const express = require("express");
const { body } = require("express-validator");
const db = require("../db/database");
const { requireAuth } = require("../middleware/authMiddleware");
const { logAudit } = require("../utils/audit");
const { validate } = require("../utils/validation");

const router = express.Router();

router.post(
  "/",
  requireAuth,
  [
    body("message")
      .isString()
      .withMessage("Feedback message is required")
      .trim()
      .notEmpty()
      .withMessage("Feedback message is required")
      .isLength({ max: 1000 })
      .withMessage("Feedback must be 1000 characters or less")
  ],
  validate,
  async (req, res) => {
    const { lastID } = await db.run(
      `INSERT INTO feedback (user_id, message)
       VALUES (?, ?)`,
      [req.user.id, req.body.message]
    );

    await logAudit({
      userEmail: req.user.email,
      action: "Feedback submission",
      status: "success",
      ipAddress: req.ip
    });

    return res.status(201).json({
      message: "Feedback submitted successfully",
      feedbackId: lastID
    });
  }
);

module.exports = router;
