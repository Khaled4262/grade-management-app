require("dotenv").config();

const db = require("./db/database");
const passwords = require("./utils/passwords");

async function seedAdmin() {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminEmail || !adminPassword) {
    throw new Error("ADMIN_EMAIL or ADMIN_PASSWORD is missing from .env");
  }

  await db.ready;

  const existingAdmin = await db.get("SELECT email FROM users WHERE role = 'admin' LIMIT 1");

  if (existingAdmin) {
    console.log(`Admin already exists: ${existingAdmin.email}`);
    return;
  }

  const { lastID } = await db.run(
    `INSERT INTO users (full_name, email, password_hash, role, status)
     VALUES (?, ?, ?, 'admin', 'active')`,
    ["System Admin", adminEmail, await passwords.hash(adminPassword)]
  );

  console.log("Admin user created with ID:", lastID);
  console.log("Admin email:", adminEmail);
}

seedAdmin()
  .catch((err) => {
    console.error("Seed script error:", err.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
