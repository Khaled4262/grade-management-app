const { body, validationResult } = require("express-validator");

// Returns field names and messages only, never the submitted values.
function validate(req, res, next) {
  const errors = validationResult(req);

  if (errors.isEmpty()) {
    return next();
  }

  return res.status(400).json({
    message: "Validation failed",
    errors: errors.array().map((error) => ({
      field: error.path,
      message: error.msg
    }))
  });
}

function strongPassword(field, label = "Password") {
  return body(field)
    .isString()
    .withMessage(`${label} is required`)
    .isLength({ min: 12 })
    .withMessage(`${label} must be at least 12 characters`)
    .matches(/[A-Z]/)
    .withMessage(`${label} must contain at least one uppercase letter`)
    .matches(/[a-z]/)
    .withMessage(`${label} must contain at least one lowercase letter`)
    .matches(/[0-9]/)
    .withMessage(`${label} must contain at least one number`)
    .matches(/[^A-Za-z0-9]/)
    .withMessage(`${label} must contain at least one symbol`);
}

module.exports = { validate, strongPassword };
