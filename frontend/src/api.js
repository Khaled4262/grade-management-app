const API_BASE = "http://localhost:3000";

let sessionListener = null;

// Tells the app when the server moves the session deadline or ends the session.
// Returns a function that stops listening.
function onSessionChange(listener) {
  sessionListener = listener;
  return () => {
    if (sessionListener === listener) sessionListener = null;
  };
}

// central fetch wrapper – sends cookies for session auth, throws on non-2xx.
// The error carries `status`, `code` and the response `data`.
async function apiFetch(path, options = {}) {
  const isFormData = options.body instanceof FormData;

  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...options,
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...(options.headers || {}),
    },
  }).catch(() => {
    throw new Error("Could not reach the server.");
  });

  const data = await response.json().catch(() => ({}));
  const secondsLeft = response.headers.get("X-Session-Expires-In");

  if (secondsLeft !== null) {
    sessionListener?.({ type: "active", expiresAt: Date.now() + Number(secondsLeft) * 1000 });
  }

  if (isSessionOver(data)) {
    sessionListener?.({ type: "ended", code: data.code, message: data.message });
  }

  if (!response.ok) {
    const message = data.errors?.[0]?.message || data.message || "Request failed";
    throw Object.assign(new Error(message), { status: response.status, code: data.code, data });
  }

  return data;
}

// true when the server has confirmed there is no usable session
function isSessionOver({ code }) {
  return code === "SESSION_ENDED" || code === "AUTH_REQUIRED";
}

export { apiFetch, isSessionOver, onSessionChange };
