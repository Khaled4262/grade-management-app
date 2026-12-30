const express = require("express");
const session = require("express-session");
const cors = require("cors");

const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const gradeRoutes = require("./routes/gradeRoutes");
const classRoutes = require("./routes/classRoutes");
const logRoutes = require("./routes/logRoutes");
const feedbackRoutes = require("./routes/feedbackRoutes");
const { logError } = require("./utils/logger");

// Builds the app without listening, so tests can start it on any port.
function createApp() {
  if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET is missing from environment variables.");
  }

  const app = express();

  app.use(
    cors({
      origin: "http://localhost:5173",
      credentials: true,
      exposedHeaders: ["X-Session-Expires-In"]
    })
  );

  app.use(express.json());

  app.use(
    session({
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 1000 * 60 * 60
      }
    })
  );

  app.get("/", (req, res) => {
    res.send("Secure Software Backend Running");
  });

  app.use("/auth", authRoutes);
  app.use("/users", userRoutes);
  app.use("/grades", gradeRoutes);
  app.use("/classes", classRoutes);
  app.use("/logs", logRoutes);
  app.use("/feedback", feedbackRoutes);

  app.use((req, res) => {
    res.status(404).json({
      message: "Route not found"
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }

    // Malformed or oversized request bodies are the client's mistake.
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        message: "The request could not be read"
      });
    }

    logError("Unhandled server error:", err);
    return res.status(500).json({
      message: "Internal server error"
    });
  });

  return app;
}

module.exports = { createApp };
