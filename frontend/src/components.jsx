import { css } from "./styles";

const gradeColor = (grade) => (grade >= 80 ? "#34d399" : grade >= 60 ? "#fbbf24" : "#f87171");

// ── GradesTable – staff also see which student each grade belongs to ──────────
export function GradesTable({ grades, showStudent = false }) {
  const headings = [...(showStudent ? ["Student ID", "Student"] : []), "Course", "Assignment", "Grade"];

  return (
    <table style={{ width:"100%", borderCollapse:"collapse", fontSize:13 }}>
      <thead><tr>{headings.map((h) => <th key={h} style={css.th}>{h}</th>)}</tr></thead>
      <tbody>{grades.map((g) => (
        <tr key={g.id}>
          {showStudent && <td style={css.td}>{g.student_id}</td>}
          {showStudent && <td style={css.td}>{g.student}</td>}
          <td style={css.td}>{g.course}</td>
          <td style={css.td}>{g.assignment}</td>
          <td style={{ ...css.td, fontWeight:700, color: gradeColor(g.grade) }}>{g.grade}%</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

// ── UploadResult – the counts the server returned, never an assumption ────────
export function UploadResult({ result }) {
  const style = { success: css.ok, partial: css.warn, failed: css.err }[result.outcome];
  const hidden = result.skipped + result.failed - result.rejectedRows.length;

  return (
    <div style={style} role="status">
      <strong>{result.message}</strong>
      <div style={{ marginTop:4 }}>
        Submitted {result.submitted} · Imported {result.inserted} · Skipped {result.skipped} · Failed {result.failed}
      </div>
      {result.rejectedRows.length > 0 && (
        <ul style={{ margin:"8px 0 0", paddingLeft:18 }}>
          {result.rejectedRows.map((r) => <li key={r.row}>Row {r.row}: {r.reasons.join(", ")}</li>)}
          {hidden > 0 && <li>…and {hidden} more</li>}
        </ul>
      )}
    </div>
  );
}

// ── SignOutWarning – shown when the server did not confirm the sign-out ───────
export function SignOutWarning({ onRetry }) {
  return (
    <div style={{ ...css.warn, maxWidth:440, margin:"1rem auto 0" }} role="alert">
      <strong>Sign-out was not confirmed.</strong> The server could not be reached, so your session may stay open for up to 15 minutes. Do not leave a shared computer yet.
      <div style={{ marginTop:8 }}><button style={css.btnSm} onClick={onRetry}>Try signing out again</button></div>
    </div>
  );
}

// ── ActivationLink – shown once. The token follows #, so it is never sent in a URL ──
export function ActivationLink({ activation }) {
  return (
    <div style={{ marginTop:6 }}>
      <div style={{ fontFamily:"monospace", fontSize:13, overflowWrap:"anywhere" }}>{`${window.location.origin}/#activate=${activation.token}`}</div>
      <div style={{ fontSize:11, marginTop:4 }}>⚠ Copy this link now. It will not be shown again. Works once, until {new Date(activation.expiresAt).toLocaleString()}.</div>
    </div>
  );
}
