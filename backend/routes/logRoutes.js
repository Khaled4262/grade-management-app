const express = require("express");
const db = require("../db/database");
const { requireAdmin } = require("../middleware/authMiddleware");

const router = express.Router();

router.get("/", requireAdmin, async (req, res) => {
  const logs = await db.all(
    `SELECT
       datetime(created_at) AS time,
       user_email AS user,
       action,
       target_email AS target,
       details,
       ip_address AS ip,
       status
     FROM audit_logs
     ORDER BY created_at DESC, id DESC
     LIMIT 100`
  );

  return res.json({ logs });
});

module.exports = router;
