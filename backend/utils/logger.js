// Logs a fixed set of diagnostic fields. Error messages are left out because
// parsers and validators can quote the submitted value in them.
function logError(context, err) {
  const frames = String((err && err.stack) || "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .map((line) => line.trim());

  console.error(context, {
    name: err && err.name,
    code: err && err.code,
    type: err && err.type,
    status: err && err.status,
    frames
  });
}

module.exports = { logError };
