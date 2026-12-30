require("dotenv").config();

const { createApp } = require("./app");
const db = require("./db/database");
const { logError } = require("./utils/logger");

const PORT = process.env.PORT || 3000;
const app = createApp();

db.ready
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    logError("Database setup failed:", err);
    process.exit(1);
  });
