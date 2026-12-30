const db = require("../db/database");
const { logError } = require("./logger");

// Pass a transaction as `connection` when the action must not happen without
// its audit entry. Errors then propagate and roll the action back.
async function writeAudit(connection, { userEmail, action, status, ipAddress, target, details }) {
  await connection.run(
    `INSERT INTO audit_logs
       (user_email, action, status, ip_address, target_user_id, target_email, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      userEmail || null,
      action,
      status,
      ipAddress || null,
      target ? target.id : null,
      target ? target.email : null,
      details || null
    ]
  );
}

async function logAudit(entry) {
  try {
    await writeAudit(db, entry);
  } catch (err) {
    logError("Audit log error:", err);
  }
}

module.exports = {
  logAudit,
  writeAudit
};
