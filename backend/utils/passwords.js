const bcrypt = require("bcrypt");

const COST = 12;

// Stored for accounts whose owner has not chosen a password yet. It is not a
// bcrypt hash, so no password can ever match it.
const UNSET_PASSWORD = "!";

module.exports = {
  UNSET_PASSWORD,
  hash: (password) => bcrypt.hash(password, COST),
  verify: (password, storedHash) => bcrypt.compare(password, storedHash)
};
