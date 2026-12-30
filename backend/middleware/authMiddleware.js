const db = require("../db/database");

const IDLE_LIMIT_MS = 15 * 60 * 1000;
const SESSION_LIMIT_MS = 60 * 60 * 1000;

function publicUser(row) {
  return {
    id: row.id,
    name: row.full_name,
    email: row.email,
    role: row.role,
    status: row.status
  };
}

// Tells the browser how long the session lasts if nothing else happens.
function sendDeadline(res, auth) {
  const now = Date.now();
  const remaining = Math.min(
    auth.lastSeenAt + IDLE_LIMIT_MS - now,
    auth.startedAt + SESSION_LIMIT_MS - now
  );

  res.set("X-Session-Expires-In", String(Math.max(0, Math.floor(remaining / 1000))));
}

function startSession(req, res, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) {
        return reject(err);
      }

      const now = Date.now();

      // Only identifiers go in the session. Role and status are read from the
      // database on every request.
      req.session.auth = {
        userId: user.id,
        version: user.session_version,
        startedAt: now,
        lastSeenAt: now
      };

      sendDeadline(res, req.session.auth);
      resolve();
    });
  });
}

function endSession(req, res) {
  return new Promise((resolve, reject) => {
    req.session.destroy((err) => {
      if (err) {
        return reject(err);
      }

      res.clearCookie("connect.sid");
      resolve();
    });
  });
}

function endReason(auth, user) {
  const now = Date.now();

  if (now - auth.lastSeenAt >= IDLE_LIMIT_MS) {
    return "You were signed out after 15 minutes without activity.";
  }

  if (now - auth.startedAt >= SESSION_LIMIT_MS) {
    return "Your session reached its one-hour limit. Please sign in again.";
  }

  if (!user || user.status !== "active" || user.session_version !== auth.version) {
    return "Your session is no longer valid. Please sign in again.";
  }

  return null;
}

function guard(allowedRoles, deniedMessage) {
  return async (req, res, next) => {
    const auth = req.session && req.session.auth;

    if (!auth) {
      return res.status(401).json({
        code: "AUTH_REQUIRED",
        message: "Authentication required"
      });
    }

    const user = await db.get(
      "SELECT id, full_name, email, role, status, session_version FROM users WHERE id = ?",
      [auth.userId]
    );
    const reason = endReason(auth, user);

    if (reason) {
      await endSession(req, res);
      return res.status(401).json({
        code: "SESSION_ENDED",
        message: reason
      });
    }

    auth.lastSeenAt = Date.now();
    sendDeadline(res, auth);
    req.user = publicUser(user);

    if (!allowedRoles.includes(user.role)) {
      return res.status(403).json({
        message: deniedMessage
      });
    }

    next();
  };
}

module.exports = {
  requireAuth: guard(["student", "teacher", "admin"], "Access denied"),
  requireAdmin: guard(["admin"], "Admin access required"),
  requireTeacherOrAdmin: guard(["teacher", "admin"], "Teacher or admin access required"),
  startSession,
  endSession,
  publicUser
};
