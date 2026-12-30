import { useState, useEffect, useCallback } from "react";
import { apiFetch, isSessionOver, onSessionChange } from "./api";
import { ClassesPanel } from "./ClassesPanel";
import { ActivationLink, GradesTable, SignOutWarning, UploadResult } from "./components";
import { css } from "./styles";

// ── Constants ─────────────────────────────────────────────────────────────────
// clicks and typing renew the server session at most this often
const RENEW_MS = 60 * 1000;

// ── Helpers ───────────────────────────────────────────────────────────────────

// strips markup characters from typed text. React's escaping is what stops XSS (CWE-79)
const sanitize = (str) => str.replace(/[<>"'`]/g, "");

// password must be 12+ chars with upper, lower, digit, and symbol (CWE-521)
const isStrongPassword = (pw) =>
  pw.length >= 12 &&
  /[A-Z]/.test(pw) &&
  /[a-z]/.test(pw) &&
  /[0-9]/.test(pw) &&
  /[^A-Za-z0-9]/.test(pw);

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// ── SessionTimer – counts down to the deadline the server reported (CWE-613) ─
function SessionTimer({ expiresAt, onExpire }) {
  const [now, setNow] = useState(() => Date.now());
  const secs = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const expired = secs === 0;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (expired) onExpire();
  }, [expired, onExpire]);

  const m = Math.floor(secs / 60), s = String(secs % 60).padStart(2, "0");
  return <span style={{ fontFamily:"'IBM Plex Mono',monospace", fontSize:12, color: secs < 120 ? "#f87171" : "#546e8a" }}>{secs < 120 && "⚠ "}Session: {m}:{s}</span>;
}

// ── LoginPage – shows the wait time the server enforces (CWE-307) ─────────────
function LoginPage({ onLogin, onRegister }) {
  const [email, setEmail]     = useState("");
  const [pass, setPass]       = useState("");
  const [err, setErr]         = useState("");
  const [lockSecs, setLockSecs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [showPass, setShowPass] = useState(false);

  const locked = lockSecs > 0;

  // lockout countdown
  useEffect(() => {
    if (!locked) return;
    const t = setInterval(() => setLockSecs((secs) => Math.max(0, secs - 1)), 1000);
    return () => clearInterval(t);
  }, [locked]);

  const submit = async () => {
    if (locked || loading) return;
    setErr("");
    if (!validEmail(email)) { setErr("Enter a valid email."); return; }

    setLoading(true);
    try {
      // backend handles auth via parameterized queries (CWE-89)
      const data = await apiFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim().toLowerCase(), password: pass }),
      });
      onLogin(data.user);
    } catch (e) {
      if (e.status === 429) setLockSecs(e.data.retryAfterSeconds);
      else setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={css.main}>
      <div style={css.card}>
        <div style={{ fontFamily:"'IBM Plex Mono',monospace", fontSize:11, fontWeight:700, letterSpacing:"0.1em", textTransform:"uppercase", color:"#38bdf8", marginBottom:8 }}>GradeVault</div>
        <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Sign in</h2>
        <p style={{ fontSize:13, color:"#546e8a", marginBottom:20 }}>All activity is logged. Authorized users only.</p>
        {err && <div style={css.err}>{err}</div>}
        {locked && <div style={css.warn}>Too many attempts. Try again in {lockSecs}s.</div>}
        <label style={css.label}>Email</label>
        <input style={{ ...css.input, marginBottom:14 }} type="email" placeholder="Email" value={email} disabled={locked || loading} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key==="Enter"&&submit()} />
        <label style={css.label}>Password</label>
        <div style={{ position:"relative", marginBottom:20 }}>
          <input style={{ ...css.input, paddingRight:42 }} type={showPass ? "text" : "password"} placeholder="Password" value={pass} disabled={locked || loading} onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => e.key==="Enter"&&submit()} />
          <button type="button" onClick={() => setShowPass((v) => !v)} style={{ position:"absolute", right:10, top:"50%", transform:"translateY(-50%)", background:"none", border:"none", cursor:"pointer", color:"#546e8a", fontSize:15, padding:0, lineHeight:1 }}>{showPass ? "-" : "+"}</button>
        </div>
        <button style={{ ...css.btn, opacity: (locked || loading) ? 0.5 : 1 }} disabled={locked || loading} onClick={submit}>
          {loading ? "Signing in…" : "Sign in"}
        </button>
        <hr style={{ border:"none", borderTop:"1px solid #1e2d45", margin:"16px 0" }} />
        <p style={{ fontSize:13, color:"#546e8a" }}>No account? <button style={{ ...css.btnSm, display:"inline" }} onClick={onRegister}>Register</button></p>
      </div>
    </div>
  );
}

// ── RegisterPage – enforces strong password policy (CWE-521) ─────────────────
function RegisterPage({ onLogin }) {
  const [form, setForm] = useState({ name:"", email:"", role:"student", pass:"", confirm:"" });
  const [err, setErr]   = useState("");
  const [done, setDone] = useState("");
  const [loading, setLoading] = useState(false);
  const [showReg, setShowReg] = useState(false);
  const [showRegConfirm, setShowRegConfirm] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.name.trim())            { setErr("Name required."); return; }
    if (!validEmail(form.email))      { setErr("Valid email required."); return; }
    if (!isStrongPassword(form.pass)) { setErr("Password must be 12+ chars with upper, lower, number, and symbol."); return; }
    if (form.pass !== form.confirm)   { setErr("Passwords do not match."); return; }

    setErr("");
    setLoading(true);
    try {
      const data = await apiFetch("/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: sanitize(form.name), email: form.email.trim().toLowerCase(), role: form.role, password: form.pass, confirmPassword: form.confirm }),
      });
      setDone(data.message);
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  if (done) return (
    <div style={css.main}><div style={css.card}>
      <div style={css.ok}>{done}</div>
      <button style={css.btn} onClick={onLogin}>Back to sign in</button>
    </div></div>
  );

  return (
    <div style={css.main}>
      <div style={css.card}>
        <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Create account</h2>
        <p style={{ fontSize:13, color:"#546e8a", marginBottom:20 }}>Student accounts work right away. Teacher accounts need administrator approval first.</p>
        {err && <div style={css.err}>{err}</div>}
        {[["name","Full name","text","Jane Smith"],["email","University email","email","you@unb.ca"]].map(([k,lbl,type,ph]) => (
          <div key={k} style={{ marginBottom:14 }}>
            <label style={css.label}>{lbl}</label>
            <input style={css.input} type={type} placeholder={ph} value={form[k]} onChange={(e) => set(k, sanitize(e.target.value))} />
          </div>
        ))}
        <label style={css.label}>Role</label>
        <select style={{ ...css.input, marginBottom:14 }} value={form.role} onChange={(e) => set("role", e.target.value)}>
          <option value="student">Student</option>
          <option value="teacher">Teacher (needs approval)</option>
        </select>
        <label style={css.label}>Password</label>
        <div style={{ position:"relative", marginBottom:6 }}>
          <input style={{ ...css.input, paddingRight:42 }} type={showReg ? "text" : "password"} placeholder="Min 12 chars" value={form.pass} onChange={(e) => set("pass", e.target.value)} />
          <button type="button" onClick={() => setShowReg((v) => !v)} style={{ position:"absolute", right:10, top:"50%", transform:"translateY(-50%)", background:"none", border:"none", cursor:"pointer", color:"#546e8a", fontSize:15, padding:0, lineHeight:1 }}>{showReg ? "-" : "+"}</button>
        </div>
        <p style={css.note}>12+ chars · uppercase · lowercase · number · symbol</p>
        <label style={{ ...css.label, marginTop:12 }}>Confirm password</label>
        <div style={{ position:"relative", marginBottom:20 }}>
          <input style={{ ...css.input, paddingRight:42 }} type={showRegConfirm ? "text" : "password"} placeholder="Re-enter password" value={form.confirm} onChange={(e) => set("confirm", e.target.value)} />
          <button type="button" onClick={() => setShowRegConfirm((v) => !v)} style={{ position:"absolute", right:10, top:"50%", transform:"translateY(-50%)", background:"none", border:"none", cursor:"pointer", color:"#546e8a", fontSize:15, padding:0, lineHeight:1 }}>{showRegConfirm ? "-" : "+"}</button>
        </div>
        <button style={{ ...css.btn, opacity: loading ? 0.5 : 1 }} disabled={loading} onClick={submit}>
          {loading ? "Creating…" : "Create account"}
        </button>
        <hr style={{ border:"none", borderTop:"1px solid #1e2d45", margin:"16px 0" }} />
        <p style={{ fontSize:13, color:"#546e8a" }}>Have an account? <button style={{ ...css.btnSm, display:"inline" }} onClick={onLogin}>Sign in</button></p>
      </div>
    </div>
  );
}

// ── ActivatePage – lets the owner of an invited account set its password ──────
function ActivatePage({ token, onLogin }) {
  const [pass, setPass]       = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr]         = useState("");
  const [done, setDone]       = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if (!isStrongPassword(pass)) { setErr("Password must be 12+ chars with upper, lower, number, and symbol."); return; }
    if (pass !== confirm)        { setErr("Passwords do not match."); return; }

    setErr("");
    setLoading(true);
    try {
      const data = await apiFetch("/auth/activate", {
        method: "POST",
        body: JSON.stringify({ token, password: pass, confirmPassword: confirm }),
      });
      setDone(data.message);
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  if (done) return (
    <div style={css.main}><div style={css.card}>
      <div style={css.ok}>{done}</div>
      <button style={css.btn} onClick={onLogin}>Go to sign in</button>
    </div></div>
  );

  return (
    <div style={css.main}>
      <div style={css.card}>
        <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Set your password</h2>
        <p style={{ fontSize:13, color:"#546e8a", marginBottom:20 }}>This link works once and expires after 24 hours.</p>
        {err && <div style={css.err}>{err}</div>}
        <label style={css.label} htmlFor="new-pass">Password</label>
        <input id="new-pass" style={css.input} type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        <p style={css.note}>12+ chars · uppercase · lowercase · number · symbol</p>
        <label style={{ ...css.label, marginTop:12 }} htmlFor="new-confirm">Confirm password</label>
        <input id="new-confirm" style={{ ...css.input, marginBottom:20 }} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button style={{ ...css.btn, opacity: loading ? 0.5 : 1 }} disabled={loading} onClick={submit}>
          {loading ? "Saving…" : "Set password"}
        </button>
      </div>
    </div>
  );
}

// ── TeacherDashboard – grade viewing and secure CSV upload (CWE-434) ──────────
function TeacherDashboard({ user }) {
  const [tab, setTab]           = useState("grades");
  const [grades, setGrades]     = useState([]);
  const [gradesErr, setGradesErr] = useState("");
  const [file, setFile]         = useState(null);
  const [fileErr, setFileErr]   = useState("");
  const [result, setResult]     = useState(null);
  const [feedback, setFeedback] = useState("");
  const [fbOk, setFbOk]         = useState(false);
  const [students, setStudents] = useState([]);
  const [studentsErr, setStudentsErr] = useState("");
  const [classes, setClasses]   = useState(null);

  const loadGrades = useCallback(() =>
    apiFetch("/grades")
      .then((data) => { setGradesErr(""); setGrades(data.grades || []); })
      .catch((e) => setGradesErr(e.message)), []);

  // fetch all grades when the grades tab is active
  useEffect(() => {
    if (tab === "grades") loadGrades();
  }, [tab, loadGrades]);

    useEffect(() => {
    if (tab !== "students") return;
    apiFetch("/users/students")
      .then((data) => { setStudentsErr(""); setStudents(data.users || []); })
      .catch((e) => setStudentsErr(e.message));
  }, [tab]);

  // the classes an admin assigned to this teacher
  useEffect(() => {
    apiFetch("/classes")
      .then((data) => setClasses(data.classes))
      .catch(() => {});
  }, []);

  // validates file type and size before letting it through (CWE-434)
  const validateFile = (f) => {
    setFileErr(""); setResult(null);
    if (!f) return;
    if (!f.name.endsWith(".csv") || f.type !== "text/csv") { setFileErr("Only .csv files accepted."); return; }
    if (f.size > 2 * 1024 * 1024) { setFileErr("File must be under 2MB."); return; }
    setFile(f);
  };

  const upload = async () => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    setFileErr(""); setResult(null);
    try {
      setResult(await apiFetch("/grades/upload", { method: "POST", body: fd }));
      loadGrades();
    } catch (e) {
      // a processed file with no saved rows still comes with row details
      if (e.data?.outcome) setResult(e.data);
      else setFileErr(e.message);
    } finally {
      setFile(null);
    }
  };

  const submitFeedback = async () => {
    if (!feedback.trim()) return;
    try {
      await apiFetch("/feedback", { method: "POST", body: JSON.stringify({ message: feedback }) });
      setFbOk(true);
      setFeedback("");
    } catch {
      // silently fail – feedback is best-effort
    }
  };

  return (
    <div style={{ padding:"2rem", maxWidth:900, margin:"0 auto" }}>
      <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Welcome, {user.name}</h2>
      <p style={{ fontSize:13, color:"#546e8a", marginBottom:24 }}>Role: <span style={css.badge("cyan")}>Teacher</span></p>
      {classes && (
        <p style={{ fontSize:13, color:"#546e8a", marginBottom:16 }}>
          {classes.length > 0
            ? `Your classes: ${classes.map((c) => c.name).join(", ")}`
            : "You have no classes yet. Ask an administrator to assign you."}
        </p>
      )}
      <div style={{ display:"flex", gap:4, background:"#0b0f1a", border:"1px solid #1e2d45", borderRadius:10, padding:4, marginBottom:24 }}>
        {["grades","upload","feedback","students"].map((t) => <button key={t} style={css.tab(tab===t)} onClick={() => setTab(t)}>{{ grades:"Grades", upload:"Upload", feedback:"Feedback", students:"My Students" }[t]}</button>)}
      </div>

      {tab==="grades" && (
        <div>
          {gradesErr && <div style={css.err}>{gradesErr}</div>}
          <GradesTable grades={grades} showStudent />
        </div>
      )}

      {tab==="upload" && (
        <div style={{ maxWidth:480 }}>
          {fileErr && <div style={css.err}>{fileErr}</div>}
          {result && <UploadResult result={result} />}
          <div style={{ border:"1.5px dashed #1e3a52", borderRadius:10, padding:"24px", textAlign:"center", cursor:"pointer", background:"#0b0f1a" }} onClick={() => document.getElementById("fi").click()}>
            <div style={{ fontSize:13, color:"#64a0c8" }}>{file ? file.name : "Click to select a .csv file"}</div>
            <div style={css.note}>Only .csv · Max 2MB</div>
            <input id="fi" type="file" accept=".csv" style={{ display:"none" }} onChange={(e) => { validateFile(e.target.files[0]); e.target.value = ""; }} />
          </div>
          <p style={css.note}>🔒 File type and every row are checked on the server. The file itself is not kept. (CWE-434)</p>
          <button style={{ ...css.btn, marginTop:14, opacity: file?1:0.4 }} disabled={!file} onClick={upload}>Upload</button>
        </div>
      )}

      {tab==="feedback" && (
        <div style={{ maxWidth:480 }}>
          {fbOk && <div style={css.ok}>Feedback submitted.</div>}
          <label style={css.label}>Message</label>
          <textarea style={{ ...css.input, height:120, resize:"vertical", marginBottom:6 }} placeholder="Write here…" maxLength={1000} value={feedback} onChange={(e) => setFeedback(sanitize(e.target.value))} />
          <p style={css.note}>{feedback.length}/1000 · Shown as plain text (CWE-79)</p>
          <button style={{ ...css.btn, marginTop:12 }} onClick={submitFeedback}>Submit</button>
        </div>
      )}
         {tab === "students" && (
        <div>
          {studentsErr && <div style={css.err}>{studentsErr}</div>}
          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
            <thead>
              <tr>
                {["ID","Name","Email","Classes"].map((h) => (
                  <th key={h} style={css.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id}>
                  <td style={css.td}>{s.id}</td>
                  <td style={css.td}>{s.name}</td>
                  <td style={{ ...css.td, fontFamily:"'IBM Plex Mono',monospace", fontSize:12 }}>{s.email}</td>
                  <td style={css.td}>{s.classes.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── StudentDashboard – shows only the logged-in student's grades ──────────────
function StudentDashboard({ user }) {
  const [grades, setGrades]   = useState([]);
  const [gradesErr, setGradesErr] = useState("");

  useEffect(() => {
    apiFetch("/grades")
      .then((data) => setGrades(data.grades || []))
      .catch((e) => setGradesErr(e.message));
  }, []);

  return (
    <div style={{ padding:"2rem", maxWidth:900, margin:"0 auto" }}>
      <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Welcome, {user.name}</h2>
      <p style={{ fontSize:13, color:"#546e8a", marginBottom:24 }}>Role: <span style={css.badge("green")}>Student</span></p>

      {gradesErr && <div style={css.err}>{gradesErr}</div>}
      <GradesTable grades={grades} />
    </div>
  );
}

// ── AdminDashboard – user management and audit log (CWE-285, CWE-269) ─────────
function AdminDashboard({ user }) {
  const [tab, setTab]       = useState("users");
  const [users, setUsers]   = useState([]);
  const [usersErr, setUsersErr] = useState("");
  const [logs, setLogs]     = useState([]);
  const [logsErr, setLogsErr]  = useState("");
  const [confirm, setConfirm]  = useState(null);
  const [newU, setNewU]     = useState({ name:"", email:"", role:"student" });
  const [addErr, setAddErr] = useState("");
  const [addOk, setAddOk]   = useState(null);

  const [link, setLink]     = useState(null);

  const loadUsers = useCallback(() =>
    apiFetch("/users")
      .then((data) => { setUsersErr(""); setUsers(data.users || []); })
      .catch((e) => setUsersErr(e.message)), []);

  // fetch users when that tab is active
  useEffect(() => {
    if (tab === "users") loadUsers();
  }, [tab, loadUsers]);

  // activation links are shown once, so leaving the tab clears them
  const openTab = (t) => { setTab(t); setLink(null); setAddOk(null); };

  // fetch audit logs when that tab is active
  useEffect(() => {
    if (tab !== "logs") return;
    setLogsErr("");
    apiFetch("/logs")
      .then((data) => setLogs(data.logs || []))
      .catch((e) => setLogsErr(e.message));
  }, [tab]);

  const setStatus = async (id, status) => {
    try {
      await apiFetch(`/users/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      await loadUsers();
    } catch (e) {
      setUsersErr(e.message);
    } finally {
      setConfirm(null);
    }
  };

  const reissueLink = async (u) => {
    setLink(null);
    try {
      const data = await apiFetch(`/users/${u.id}/activation`, { method: "POST" });
      setLink({ name: u.name, activation: data.activation });
      setUsersErr("");
    } catch (e) {
      setUsersErr(e.message);
    }
  };

  // the status changes an admin can make for one user
  const actionsFor = (u) => {
    // someone who never set a password goes back to waiting for activation
    if (u.status === "suspended") return [{ label:"Reactivate", status: u.awaitingActivation ? "pending" : "active" }];
    if (u.status === "active" || u.awaitingActivation) return [{ label:"Suspend", status:"suspended" }];
    return [{ label:"Approve", status:"active" }, { label:"Decline", status:"suspended" }];
  };

  const addUser = async () => {
    setAddErr(""); setAddOk(null);
    if (!newU.name.trim())       { setAddErr("Name required."); return; }
    if (!validEmail(newU.email)) { setAddErr("Valid email required."); return; }
    try {
      const data = await apiFetch("/users", { method: "POST", body: JSON.stringify(newU) });
      // the activation link is returned only once
      setAddOk({ message: data.message, activation: data.activation });
      setNewU({ name:"", email:"", role:"student" });
    } catch (e) {
      setAddErr(e.message);
    }
  };

  return (
    <div style={{ padding:"2rem", maxWidth:900, margin:"0 auto" }}>
      <h2 style={{ color:"#e2e8f0", marginBottom:4 }}>Admin Panel</h2>
      <p style={{ fontSize:13, color:"#546e8a", marginBottom:24 }}>Role: <span style={css.badge("amber")}>Admin</span> · All actions are audited.</p>
      <div style={{ display:"flex", gap:4, background:"#0b0f1a", border:"1px solid #1e2d45", borderRadius:10, padding:4, marginBottom:24 }}>
        {["users","add","classes","logs"].map((t) => <button key={t} style={css.tab(tab===t)} onClick={() => openTab(t)}>{{ users:"Users", add:"Add User", classes:"Classes", logs:"Audit Logs" }[t]}</button>)}
      </div>

      {tab==="users" && (
        <div>
          {usersErr && <div style={css.err}>{usersErr}</div>}

          {link && <div style={css.ok}>New link for {link.name}. Earlier links no longer work.<ActivationLink activation={link.activation} /></div>}

          {confirm && (
            <div style={{ ...css.warn, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <span>Confirm {confirm.action} for <strong>{confirm.name}</strong>?</span>
              <div style={{ display:"flex", gap:8 }}>
                <button style={css.btnRed} onClick={() => setStatus(confirm.id, confirm.status)}>Confirm</button>
                <button style={css.btnSm} onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            </div>
          )}

          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
            <thead><tr>{["Name","Email","Role","Status","Joined","Action"].map((h) => <th key={h} style={css.th}>{h}</th>)}</tr></thead>
            <tbody>{users.map((u) => (
              <tr key={u.id}>
                <td style={css.td}>{u.name}</td>
                <td style={{ ...css.td, fontFamily:"'IBM Plex Mono',monospace", fontSize:12 }}>{u.email}</td>
                <td style={css.td}><span style={css.badge(u.role==="admin"?"amber":u.role==="teacher"?"cyan":"green")}>{u.role}</span></td>
                <td style={css.td}><span style={css.badge(u.status==="active"?"green":u.status==="pending"?"amber":"red")}>{u.awaitingActivation && u.status==="pending" ? "invited" : u.status}</span></td>
                <td style={css.td}>{u.joined || "-"}</td>
                <td style={css.td}>
                  <div style={{ display:"flex", gap:6 }}>
                    {u.awaitingActivation && u.status==="pending" && <button style={css.btnSm} onClick={() => reissueLink(u)}>New link</button>}
                    {actionsFor(u).map((a) => (
                      <button
                        key={a.label}
                        style={a.status==="suspended"?css.btnRed:css.btnSm}
                        disabled={u.email===user.email}
                        onClick={() => setConfirm({ id:u.id, name:u.name, action:a.label, status:a.status })}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}</tbody>
          </table>
          <p style={css.note}>🔒 Server-side role checks on every route. Least privilege enforced. (CWE-285, CWE-269)</p>
        </div>
      )}

      {tab==="add" && (
        <div style={{ maxWidth:440 }}>
          {addErr && <div style={css.err}>{addErr}</div>}
          {addOk && (
            <div style={css.ok}>
              <div>{addOk.message}</div>
              <ActivationLink activation={addOk.activation} />
            </div>
          )}
          {[["name","Full name","text","Jane Smith"],["email","Email","email","user@unb.ca"]].map(([k,lbl,type,ph]) => (
            <div key={k} style={{ marginBottom:14 }}>
              <label style={css.label}>{lbl}</label>
              <input style={css.input} type={type} placeholder={ph} value={newU[k]} onChange={(e) => setNewU((u) => ({ ...u, [k]: sanitize(e.target.value) }))} />
            </div>
          ))}
          <label style={css.label}>Role</label>
          <select style={{ ...css.input, marginBottom:16 }} value={newU.role} onChange={(e) => setNewU((u) => ({ ...u, role:e.target.value }))}>
            <option value="student">Student</option>
            <option value="teacher">Teacher</option>
            <option value="admin">Admin</option>
          </select>
          <div style={css.warn}>You get a one-time link to send them. They set their own password before they can sign in.</div>
          <button style={css.btn} onClick={addUser}>Create user</button>
          <p style={css.note}>🔒 Passwords are hashed with bcrypt and never stored in plaintext. (CWE-256)</p>
        </div>
      )}

      {tab==="classes" && <ClassesPanel />}

      {tab==="logs" && (
        <div>
          {logsErr && <div style={css.err}>{logsErr}</div>}
          <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
            <thead><tr>{["Time","User","Action","Target","Details","IP","Status"].map((h) => <th key={h} style={css.th}>{h}</th>)}</tr></thead>
            <tbody>{logs.map((l,i) => (
              <tr key={i}>
                <td style={{ ...css.td, fontFamily:"'IBM Plex Mono',monospace", fontSize:12, color:"#546e8a" }}>{l.time}</td>
                <td style={css.td}>{l.user}</td>
                <td style={css.td}>{l.action}</td>
                <td style={css.td}>{l.target || "-"}</td>
                <td style={{ ...css.td, fontSize:12, color:"#546e8a" }}>{l.details || "-"}</td>
                <td style={css.td}>{l.ip}</td>
                <td style={css.td}><span style={css.badge(l.status==="success"?"green":l.status==="partial"?"amber":"red")}>{l.status}</span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// reads the one-time token from an activation link (#activate=...)
const activationToken = () => new URLSearchParams(window.location.hash.slice(1)).get("activate");

// ── App – top-level routing, session persistence, and session management ───────
export default function App() {
  const [activation, setActivation]       = useState(activationToken);
  const [page, setPage]                   = useState(activation ? "activate" : "login");
  const [user, setUser]                   = useState(null);
  const [expiresAt, setExpiresAt]         = useState(null);
  const [notice, setNotice]               = useState(null);
  const [checkingSession, setCheckingSession] = useState(!activation);

  const showLogin = useCallback((nextNotice = null) => {
    setUser(null);
    setNotice(nextNotice);
    setPage("login");
  }, []);

  const login = (u) => { setUser(u); setNotice(null); setPage("dashboard"); };

  // Only the server can end a session, so an unconfirmed sign-out is not hidden.
  const logout = useCallback(async (nextNotice) => {
    try {
      await apiFetch("/auth/logout", { method: "POST" });
      showLogin(nextNotice);
    } catch (e) {
      if (!isSessionOver(e)) showLogin({ type: "signout-failed" });
    }
  }, [showLogin]);

  const expire = useCallback(
    () => logout({ type: "ended", message: "Your session timed out. Please sign in again." }),
    [logout]
  );

  // follow the deadline and session endings the server reports
  useEffect(() => onSessionChange((change) => {
    if (change.type === "active") setExpiresAt(change.expiresAt);
    else if (user || change.code === "SESSION_ENDED") showLogin({ type: "ended", message: change.message });
    else showLogin();
  }), [user, showLogin]);

  // clicks and typing count as activity, so tell the server about them
  useEffect(() => {
    if (!user) return;
    let last = Date.now();
    const renew = () => {
      if (Date.now() - last < RENEW_MS) return;
      last = Date.now();
      apiFetch("/auth/me").catch(() => {});
    };
    window.addEventListener("pointerdown", renew);
    window.addEventListener("keydown", renew);
    return () => {
      window.removeEventListener("pointerdown", renew);
      window.removeEventListener("keydown", renew);
    };
  }, [user]);

  // keep the activation token out of the address bar and history
  useEffect(() => {
    const clearHash = () => window.history.replaceState(null, "", window.location.pathname);
    const openLink = () => {
      const token = activationToken();
      if (!token) return;
      setActivation(token);
      setPage("activate");
      clearHash();
    };
    if (activationToken()) clearHash();
    window.addEventListener("hashchange", openLink);
    return () => window.removeEventListener("hashchange", openLink);
  }, []);

  // restore session on mount – avoids forcing re-login on page refresh (CWE-613)
  useEffect(() => {
    if (!checkingSession) return;
    apiFetch("/auth/me")
      .then((data) => { setUser(data.user); setPage("dashboard"); })
      .catch(() => {})
      .finally(() => setCheckingSession(false));
  }, [checkingSession]);

  if (checkingSession) {
    return (
      <div style={css.app}>
        <style>{`@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@600;700&family=IBM+Plex+Sans:wght@400;600;700&display=swap');`}</style>
        <nav style={css.nav}><span style={css.brand}>GradeVault</span></nav>
        <div style={css.main}>Loading…</div>
      </div>
    );
  }

  return (
    <div style={css.app}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@600;700&family=IBM+Plex+Sans:wght@400;600;700&display=swap');`}</style>
      <nav style={css.nav}>
        <span style={css.brand}>GradeVault</span>
        {user && <>
          <span style={{ fontFamily:"'IBM Plex Mono',monospace", fontSize:12, color:"#546e8a" }}>{user.email}</span>
          <SessionTimer key={expiresAt} expiresAt={expiresAt} onExpire={expire} />
          <button style={css.btnSm} onClick={() => logout()}>Sign out</button>
        </>}
      </nav>
      {page==="login" && notice?.type==="signout-failed" && <SignOutWarning onRetry={() => logout()} />}
      {page==="login" && notice?.type==="ended" && <div style={{ ...css.warn, maxWidth:440, margin:"1rem auto 0" }}>{notice.message}</div>}
      {page==="activate"  && <ActivatePage  key={activation} token={activation} onLogin={() => user ? setPage("dashboard") : showLogin()} />}
      {page==="login"     && <LoginPage     onLogin={login} onRegister={() => setPage("register")} />}
      {page==="register"  && <RegisterPage  onLogin={() => setPage("login")} />}
      {page==="dashboard" && user?.role==="teacher" && <TeacherDashboard user={user} />}
      {page==="dashboard" && user?.role==="admin"   && <AdminDashboard   user={user} />}
      {page==="dashboard" && user?.role==="student" && <StudentDashboard user={user} />}
    </div>
  );
}
