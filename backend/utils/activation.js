const crypto = require("crypto");

const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

const digest = (token) => crypto.createHash("sha256").update(token).digest("hex");

async function revokeActivations(tx, userId) {
  await tx.run(
    `UPDATE activation_tokens SET revoked_at = ?
     WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
    [Date.now(), userId]
  );
}

// Replaces any earlier token. Only the digest is stored, so the returned token
// cannot be recovered later.
async function issueActivation(tx, userId, adminId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + ACTIVATION_TTL_MS;

  await revokeActivations(tx, userId);
  await tx.run(
    `INSERT INTO activation_tokens (user_id, token_hash, created_by, expires_at)
     VALUES (?, ?, ?, ?)`,
    [userId, digest(token), adminId, expiresAt]
  );

  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

function findActivation(connection, token) {
  return connection.get(
    `SELECT t.id, t.user_id, u.email
     FROM activation_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ?
       AND t.used_at IS NULL
       AND t.revoked_at IS NULL
       AND t.expires_at > ?
       AND u.status = 'pending'`,
    [digest(token), Date.now()]
  );
}

module.exports = { issueActivation, revokeActivations, findActivation };
