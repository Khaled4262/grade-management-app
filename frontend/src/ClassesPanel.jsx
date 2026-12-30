import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "./api";
import { css } from "./styles";

// ── MemberList – teachers or students of one class, with add and remove ──────
export function MemberList({ title, members, candidates, onAdd, onRemove }) {
  const [picked, setPicked] = useState("");
  const available = candidates.filter((u) => !members.some((m) => m.id === u.id));

  const add = async () => {
    await onAdd(picked);
    setPicked("");
  };

  return (
    <div style={{ marginTop:14 }}>
      <div style={css.label}>{title} ({members.length})</div>
      {members.map((m) => (
        <div key={m.id} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8, padding:"6px 0", borderBottom:"1px solid #111827", fontSize:13 }}>
          <span>{m.name} · {m.email}{m.status !== "active" && ` (${m.status})`}</span>
          <button style={css.btnRed} aria-label={`Remove ${m.name}`} onClick={() => onRemove(m.id)}>Remove</button>
        </div>
      ))}
      <div style={{ display:"flex", gap:8, marginTop:8 }}>
        <select style={css.input} aria-label={`Add to ${title}`} value={picked} onChange={(e) => setPicked(e.target.value)}>
          <option value="">{available.length > 0 ? "Choose a user…" : "Nobody left to add"}</option>
          {available.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.email}</option>)}
        </select>
        <button style={{ ...css.btnSm, opacity: picked ? 1 : 0.4 }} disabled={!picked} onClick={add}>Add</button>
      </div>
    </div>
  );
}

// ── ClassesPanel – admins decide who teaches and who attends each class ───────
export function ClassesPanel() {
  const [classes, setClasses] = useState([]);
  const [users, setUsers]     = useState([]);
  const [name, setName]       = useState("");
  const [err, setErr]         = useState("");

  const load = useCallback(() =>
    Promise.all([apiFetch("/classes"), apiFetch("/users")])
      .then(([classData, userData]) => { setClasses(classData.classes); setUsers(userData.users); })
      .catch((e) => setErr(e.message)), []);

  useEffect(() => { load(); }, [load]);

  const change = async (method, path, body) => {
    setErr("");
    try {
      await apiFetch(path, { method, ...(body && { body: JSON.stringify(body) }) });
      await load();
      return true;
    } catch (e) {
      setErr(e.message);
      return false;
    }
  };

  const create = async () => {
    if (await change("POST", "/classes", { name })) setName("");
  };

  const withRole = (role) => users.filter((u) => u.role === role && u.status !== "suspended");

  return (
    <div style={{ textAlign:"left" }}>
      {err && <div style={css.err} role="alert">{err}</div>}
      <label style={css.label} htmlFor="class-name">New class</label>
      <div style={{ display:"flex", gap:8, marginBottom:8 }}>
        <input id="class-name" style={css.input} placeholder="CS4417" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key==="Enter"&&create()} />
        <button style={css.btnSm} onClick={create}>Create</button>
      </div>
      <p style={{ ...css.note, marginBottom:20 }}>Teachers see and grade only the classes listed here with their name. CSV files must use the class name in the course column.</p>

      {classes.map((c) => (
        <section key={c.id} aria-label={c.name} style={{ border:"1px solid #1e2d45", borderRadius:10, padding:16, marginBottom:16 }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <strong style={{ color:"#e2e8f0" }}>{c.name}</strong>
            <button style={css.btnRed} onClick={() => change("DELETE", `/classes/${c.id}`)}>Delete class</button>
          </div>
          {[["Teachers", c.teachers, "teacher"], ["Students", c.students, "student"]].map(([title, members, role]) => (
            <MemberList
              key={title}
              title={title}
              members={members}
              candidates={withRole(role)}
              onAdd={(id) => change("PUT", `/classes/${c.id}/members/${id}`)}
              onRemove={(id) => change("DELETE", `/classes/${c.id}/members/${id}`)}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
