# GradeVault

Role-based grade management web app with tested security controls.

![Version](https://img.shields.io/badge/version-1.0.0-blue) ![Node](https://img.shields.io/badge/node-%3E%3D22.12-339933) ![License](https://img.shields.io/badge/license-ISC-blue)

## What is this?

Students view their own grades, teachers grade the classes assigned to them, and admins manage accounts, classes and audit logs. Built for CS4417 to demonstrate security controls mapped to CWE entries. It is a course project: use synthetic data only.

![Sign-in page](docs/screenshots/login.png)
*Figure: Sign-in page.*

## Quick Start

Requires Node.js 22.12+ and npm.

```bash
git clone https://github.com/Khaled4262/grade-management-app.git
cd grade-management-app/backend
npm install
cp .env.example .env   # set SESSION_SECRET, ADMIN_EMAIL and ADMIN_PASSWORD
node seedAdmin.js      # creates the first admin
npm start              # http://localhost:3000
```

In a second terminal, from the repository root:

```bash
cd frontend
npm install
npm run dev            # http://localhost:5173
```

Open <http://localhost:5173> and sign in with the admin account from `.env`.

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Vite :5173] -->|fetch + session cookie| S[Express API :3000]
  S --> M[Access guard<br/>account, role, session]
  M --> R[Routes<br/>users, classes, grades, logs]
  R --> D[(SQLite)]
  R --> A[Audit log]
  A --> D
```
*Figure: Protected requests pass the access guard before reaching a route.*

```mermaid
sequenceDiagram
  actor T as Teacher
  participant F as Frontend
  participant API as Express API
  participant DB as SQLite
  T->>F: Select grades.csv
  F->>API: POST /grades/upload
  API->>DB: Check account, role and session
  API->>API: Parse the file in memory
  API->>DB: Check class, enrolment and mark per row
  API->>DB: Save valid grades and an audit entry
  API-->>F: Counts and rejected rows
```
*Figure: CSV grade upload.*

**Stack:** React 19, Vite 8, Express 5, SQLite (`sqlite3`).

### Roles

| Capability | Student | Teacher | Admin |
|---|:-:|:-:|:-:|
| View grades | Own | Assigned classes | All |
| Add grades for enrolled students | | Assigned classes | All classes |
| List students | | Assigned classes | All |
| Approve teachers, manage users and classes | | | ✅ |
| View audit logs | | | ✅ |

- **Students** can sign in as soon as they register.
- **Teachers** who register need admin approval, then a class assignment.
- **Accounts created by an admin** start with a one-time activation link, valid for 24 hours. The app does not send email, so the admin passes the link on.

![Admin classes tab](docs/screenshots/admin-classes.png)
*Figure: Admins assign teachers and students to classes.*

## Configuration

Set these in `backend/.env`:

| Variable | Required | Default | Description |
|---|:-:|---|---|
| `SESSION_SECRET` | Yes | none | Signs session cookies. The server does not start without it |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | For `seedAdmin.js` | none | First admin account |
| `PORT` | No | `3000` | API port |
| `NODE_ENV` | No | none | `production` sends the session cookie over HTTPS only |
| `DB_PATH` | No | `backend/db/secureapp.db` | SQLite file, created or upgraded on start |

- **Fixed URLs:** the API URL is set in `frontend/src/api.js` and the allowed frontend origin in `backend/app.js`.
- **Single process:** sessions and rate limits are kept in memory and reset on restart.
- **Reverse proxy:** `trust proxy` is not set, so clients behind a proxy share one address for rate limits.

## Usage

**CSV format:** up to 2 MB and 5,000 rows. `course` is the class name. Invalid rows are skipped and reported.

```csv
student_id,course,assignment,grade
2,CS4417,Lab 2,91
```

**API example** (bash, on a new database; replace the admin email and password with yours):

```bash
API=http://localhost:3000
JSON="Content-Type: application/json"

# Register a student (user 2), then sign in as the admin
curl -H "$JSON" -d '{"name":"Sam Student","email":"sam@example.com","role":"student","password":"Example-Pass-1!","confirmPassword":"Example-Pass-1!"}' $API/auth/register
curl -c jar.txt -H "$JSON" -d '{"email":"admin@example.com","password":"ChangeMe-Admin-Pass1!"}' $API/auth/login

# Create a class (class 1), enrol the student and add grades
curl -b jar.txt -H "$JSON" -d '{"name":"CS4417"}' $API/classes
curl -b jar.txt -X PUT $API/classes/1/members/2
curl -b jar.txt -H "$JSON" -d '{"student_id":2,"course":"CS4417","assignment":"Lab 1","grade":88}' $API/grades/create
curl -b jar.txt -F "file=@grades.csv;type=text/csv" $API/grades/upload
```

![Teacher dashboard](docs/screenshots/teacher-grades.png)
*Figure: Grades of a teacher's own classes.*

### API endpoints

| Method | Path | Access | Description |
|---|---|---|---|
| POST | `/auth/register` | Public | Create a student or request a teacher account |
| POST | `/auth/activate` | Activation link | Set the first password |
| POST | `/auth/login` | Public | Start a session |
| POST | `/auth/logout` | Signed in | End the session |
| GET | `/auth/me` | Signed in | Current user |
| POST | `/auth/change-password` | Signed in | Change password and end all own sessions (API only) |
| GET | `/users` | Admin | List users |
| POST | `/users` | Admin | Create a user and activation token |
| GET | `/users/students` | Teacher, Admin | List students |
| POST | `/users/:id/activation` | Admin | Replace an unused activation token |
| PATCH | `/users/:id/status` | Admin | Approve, suspend or reactivate another user |
| GET | `/classes` | Teacher, Admin | List classes |
| POST | `/classes` | Admin | Create a class |
| DELETE | `/classes/:id` | Admin | Delete a class without grades |
| PUT, DELETE | `/classes/:id/members/:userId` | Admin | Add or remove a teacher or student |
| GET | `/grades` | Signed in | List grades |
| POST | `/grades/create` | Teacher, Admin | Add one grade (API only) |
| POST | `/grades/upload` | Teacher, Admin | Import a CSV (UI for teachers only) |
| GET | `/logs` | Admin | Latest 100 audit entries |
| POST | `/feedback` | Signed in | Send feedback, max 1,000 characters (UI for teachers only) |

## Security Controls

Tests are in `backend/tests/` unless a path is given.

| CWE | Control | Test |
|---|---|---|
| 79 | React escapes user text; no raw HTML is rendered | `frontend/tests/ui.test.js` |
| 89 | Parameterized queries for all user input | `auth.test.js` |
| 209, 532 | Validation errors and logs omit submitted values | `redaction.test.js` |
| 256 | Passwords hashed with `bcrypt`, cost 12 | `auth.test.js` |
| 269 | Teacher accounts need admin approval | `teacher-approval.test.js` |
| 285 | Account status, role and session version checked on every protected request | `access.test.js`, `session-revocation.test.js` |
| 307 | Login blocked after five failed tries per account and address, for 30 s, doubling up to 15 min. Registration, activation and password change are also limited | `throttling.test.js` |
| 434 | CSV uploads checked by extension, MIME type and size; never written to disk | `grades.test.js` |
| 521 | Passwords need 12+ characters with upper, lower, digit and symbol | `auth.test.js` |
| 613 | Sessions end after 15 min idle or 1 h in total, and on suspension, role change or password change. Cookies are `httpOnly` and `sameSite=lax` | `idle-timeout.test.js`, `session-revocation.test.js`, `auth.test.js` |
| 639 | Teachers read and write only assigned classes | `classes.test.js` |
| 640 | Activation tokens work once, expire after 24 h and are stored as SHA-256 digests | `activation.test.js` |

The audit log records sign-ins, account and class changes, grade writes, CSV imports and feedback.

![Admin audit log](docs/screenshots/admin-audit-logs.png)
*Figure: Audit log with the acting user, target and result.*

## Development

```bash
# in backend/
npm test         # integration tests on a temporary database

# in frontend/
npm test         # component and session tests
npm run lint     # ESLint
npm run build    # production build
```

### Screenshots

After a UI change, retake these in `docs/screenshots/` with synthetic data:

| File | Capture |
|---|---|
| `login.png` | Sign-in page |
| `teacher-grades.png` | Teacher, Grades tab |
| `admin-classes.png` | Admin, Classes tab |
| `admin-audit-logs.png` | Admin, Audit Logs tab |

## Contributing

Open an issue or pull request. Keep changes small, match the existing style and run the tests.

**Team:** [Khaled Al Tamimi](https://github.com/Khaled4262) (frontend), [Zohaib](https://github.com/zohaibhassan02) (backend), [Omar Matter](https://github.com/Omaranasmo) and [Jaspreet](https://github.com/jaspreetUNB) (design, documentation).

## License

[ISC](LICENSE)
