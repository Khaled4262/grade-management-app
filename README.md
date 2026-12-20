# GradeVault

![React](https://img.shields.io/badge/react-19-61dafb) ![Express](https://img.shields.io/badge/express-5-lightgrey) ![License](https://img.shields.io/badge/license-ISC-blue)

Role-based grade management web app with a security-focused backend.

## What is this?

GradeVault lets students view their grades, teachers upload grades (single entry or CSV), and admins manage users and review audit logs. It was built for CS4417 to demonstrate security controls mapped to CWE entries: authentication, authorization, input validation, session management, and audit logging.

## Quick Start

Requires Node.js and npm. TODO: confirm the minimum Node version (Vite 8 and `sqlite3` 6 likely need a recent LTS).

```bash
git clone https://github.com/Khaled4262/grade-management-app.git
cd grade-management-app

# Backend (http://localhost:3000)
cd backend
npm install
cp .env.example .env   # then edit values (see Configuration)
node seedAdmin.js      # creates the first admin from ADMIN_EMAIL / ADMIN_PASSWORD
npm start

# Frontend (http://localhost:5173): in a second terminal, from the repo root
cd frontend
npm install
npm run dev
```

Sign in at <http://localhost:5173> with the admin credentials from `.env`.

![Login page](docs/screenshots/login.png)
*Figure: Sign-in page.*

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Vite :5173] -->|fetch, session cookie| S[Express API :3000]
  S --> M[authMiddleware<br/>role checks]
  M --> R[Routes<br/>auth, users, grades, logs, feedback]
  R --> D[(SQLite<br/>backend/db/secureapp.db)]
  R --> U[uploads/<br/>CSV files]
  R --> A[audit.js<br/>audit_logs]
  A --> D
```
*Figure: Components and how they connect.*

```mermaid
sequenceDiagram
  actor T as Teacher
  participant F as Frontend
  participant API as Express API
  participant DB as SQLite
  T->>F: Select grades.csv
  F->>F: Check .csv extension + MIME type
  F->>API: POST /grades/upload (session cookie)
  API->>API: requireTeacherOrAdmin, multer (2 MB, .csv)
  API->>API: Parse CSV, drop invalid rows
  API->>DB: INSERT grade_uploads + grades
  API->>DB: INSERT audit_logs
  API-->>F: 201 { inserted, failed }
```
*Figure: CSV grade upload flow.*

**Stack:** React 19 + Vite (frontend); Express 5, `sqlite3`, `express-session`, `bcrypt`, `multer`, `csv-parser`, `express-validator`, `express-rate-limit` (backend).

### Roles

| Capability | Student | Teacher | Admin |
|---|:-:|:-:|:-:|
| View own grades | ✅ | | |
| View all grades | | ✅ | ✅ |
| Create / upload grades | | ✅ | ✅ |
| Submit feedback | ✅ | ✅ | |
| Manage users, view audit logs | | | ✅ |

Admins can call `POST /feedback` via the API, but the UI does not expose it.

### Database

Tables are created on first start: `users`, `grades`, `audit_logs`, `feedback`, `grade_uploads`. Schema: [`backend/db/database.js`](backend/db/database.js).

## Configuration

Copy `backend/.env.example` to `backend/.env` and edit:

| Variable | Required | Default | Description |
|---|:-:|---|---|
| `SESSION_SECRET` | Yes | none | Session signing secret; server refuses to start without it |
| `ADMIN_EMAIL` | For seeding | none | Email of the first admin |
| `ADMIN_PASSWORD` | For seeding | none | Password of the first admin |
| `PORT` | No | `3000` | API port |
| `NODE_ENV` | No | none | `production` sets the `secure` cookie flag (requires HTTPS) |

The API URL (`http://localhost:3000`) is hardcoded in `frontend/src/api.js` and `frontend/src/App.jsx`, and the CORS origin (`http://localhost:5173`) in `backend/server.js`. Edit these to deploy elsewhere.

## Usage

**CSV format** (max 2 MB; invalid rows are skipped):

```csv
student_id,course,assignment,grade
2,CS4417,Lab 1,88
```

**API example** (teacher or admin):

```bash
# Log in and save the session cookie
curl -c jar.txt -H "Content-Type: application/json" \
  -d '{"email":"teacher@example.com","password":"<password>"}' \
  http://localhost:3000/auth/login

# Create one grade
curl -b jar.txt -H "Content-Type: application/json" \
  -d '{"student_id":2,"course":"CS4417","assignment":"Lab 1","grade":88}' \
  http://localhost:3000/grades/create

# Upload a CSV
curl -b jar.txt -F "file=@grades.csv;type=text/csv" http://localhost:3000/grades/upload
```

### API endpoints

| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/auth/register` | Public | Create a student or teacher account (active immediately) |
| POST | `/auth/login` | Public | Start a session (rate limited) |
| POST | `/auth/logout` | Signed in | End session |
| GET | `/auth/me` | Signed in | Current user |
| POST | `/auth/change-password` | Signed in | Change own password (no UI yet) |
| GET | `/users` | Admin | List users |
| GET | `/users/students` | Teacher, Admin | List students |
| POST | `/users` | Admin | Create user; returns a temporary password |
| PATCH | `/users/:id/status` | Admin | Set `active`, `suspended`, or `pending` (not your own) |
| GET | `/grades` | Signed in | All grades (teacher/admin) or own grades (student) |
| POST | `/grades/create` | Teacher, Admin | Create one grade |
| POST | `/grades/upload` | Teacher, Admin | Import grades from CSV |
| GET | `/logs` | Admin | Latest 100 audit entries |
| POST | `/feedback` | Signed in | Submit feedback (max 1000 chars) |

![Teacher dashboard](docs/screenshots/teacher-grades.png)
*Figure: Teacher view with the grades table and upload tab.*

![Admin audit logs](docs/screenshots/admin-audit-logs.png)
*Figure: Admin audit log tab.*

## Security Controls

| CWE | Control |
|---|---|
| 79 XSS | Frontend strips `< > " ' \`` from inputs; server validates with `express-validator` |
| 89 SQL injection | Parameterized queries only |
| 256 Plaintext passwords | `bcrypt`, cost 12 |
| 307 Brute force | Frontend lockout (5 attempts, 30 s); API limit of 50 login requests/min/IP |
| 434 File upload | `.csv` + MIME check, 2 MB cap, sanitized stored names, uploads not served statically |
| 521 Weak passwords | 12+ chars with upper, lower, digit, symbol (client and server) |
| 613 Session expiry | 15 min inactivity timer (frontend), 1 h cookie `maxAge` (server), `httpOnly`, `sameSite=lax` |
| 269 / 285 Privilege and authorization | `requireAuth`, `requireTeacherOrAdmin`, `requireAdmin` on every protected route |

Audit logging covers logins (including blocked ones), logout, registration, password changes, user creation, status changes, grade creation, CSV uploads, and feedback.

## Development

```bash
cd frontend
npm run build    # production build
npm run lint     # ESLint
```

The backend has no tests (`npm test` is a placeholder).

## Contributing

Open an issue or pull request. Please keep changes scoped and match the existing code style.

**Team:** [Khaled Al Tamimi](https://github.com/Khaled4262) (frontend), [Zohaib](https://github.com/zohaibhassan02) (backend), [Omar Matter](https://github.com/Omaranasmo) and [Jaspreet](https://github.com/jaspreetUNB) (design, documentation).

## License

[ISC](LICENSE)

## Screenshots

Create `docs/screenshots/` and save these captures (PNG):

| File | Capture |
|---|---|
| `login.png` | Login page, signed out |
| `teacher-grades.png` | Teacher dashboard, Grades tab with sample rows |
| `admin-audit-logs.png` | Admin dashboard, Audit Logs tab |
