# PondoSync — Complete System Documentation

> **Generated:** 2026-11-30 · **Inspection Method:** Full source code audit + live database query + automated test execution  
> **Scope:** Documents ONLY what is actually implemented. Discrepancies with outdated docs (`README.md`, `docs/API.md`, `docs/SYSTEM_DESIGN.md`) are explicitly called out.

---

## Table of Contents

- [Part 1 — System Overview](#part-1--system-overview)
- [Part 2 — Technology Stack](#part-2--technology-stack)
- [Part 3 — Page and Navigation Inventory](#part-3--page-and-navigation-inventory)
- [Part 4 — Feature and Function Inventory](#part-4--feature-and-function-inventory)
- [Part 5 — Database Documentation](#part-5--database-documentation)
- [Part 6 — Backend API Documentation](#part-6--backend-api-documentation)
- [Part 7 — Project File and Folder Structure](#part-7--project-file-and-folder-structure)
- [Part 8 — System Workflows and Data Flow](#part-8--system-workflows-and-data-flow)
- [Part 9 — Security and Access Control](#part-9--security-and-access-control)
- [Part 10 — Installation and Deployment](#part-10--installation-and-deployment)
- [Part 11 — Testing and Current System Status](#part-11--testing-and-current-system-status)
- [Part 12 — Diagrams and Feature Status Summary](#part-12--diagrams-and-feature-status-summary)

---

## Part 1 — System Overview

### Full Name and Purpose

**PondoSync** (subtitled *Financial Transparency System for JPCS BatStateU Lipa*) is a web-based financial management application built for the **Junior Philippine Computer Society (JPCS) — Lipa Chapter** at Batangas State University. The word *Pondo* is Filipino for "fund."

### Main Objectives

1. Record, categorize, and track all chapter income and expenses in a centralized digital ledger.
2. Provide real-time financial dashboards and analytics for officers and members.
3. Generate official Cash Flow Statements that match the chapter's existing paper-based format.
4. Enable an AI-powered financial chatbot for natural-language queries against the ledger.
5. Maintain an immutable audit trail of every financial transaction change.

### Problems It Addresses

- Manual paper-based tracking is error-prone and opaque.
- Members lack visibility into how organizational funds are spent.
- Generating official financial statements is time-consuming.
- Financial questions require manual computation by the treasurer.

### Intended Users

| Role | Description | Access |
|------|-------------|--------|
| **Admin** | JPCS officers (Treasurer, Auditor, President, Adviser) | Full CRUD on transactions, user management, cash flow report generation, all analytics |
| **Viewer** | Regular JPCS members | Read-only dashboard, analytics, records, chatbot. Cannot create/edit/delete transactions, manage users, or access Cash Flow Reports |

### Architecture

PondoSync is a **monorepo** Single-Page Application:

- **Frontend:** Vanilla JavaScript + HTML/CSS SPA served as static files. Navigation is handled client-side by `app.js` manipulating page visibility via CSS classes.
- **Backend:** Node.js + Express REST API.
- **Database:** PostgreSQL hosted on **Neon** (serverless Postgres), accessed via the `pg` library. The codebase contains a MySQL-to-PostgreSQL abstraction layer (`db.js`) that translates `?` placeholders to `$n` syntax.
- **AI:** Google Gemini API for the financial chatbot.
- **Deployment:** Configured for Vercel (static frontend + serverless Node.js functions), with development served locally via Express on a single port.

---

## Part 2 — Technology Stack

### Frontend

| Technology | Version | Purpose |
|-----------|---------|---------|
| **JavaScript (ES6+ / ES Modules)** | — | Core application logic (vanilla, no framework) |
| **HTML5** | — | Two entry pages: `index.html` (landing/login), `dashboard.html` (SPA shell) |
| **CSS3 (Custom Properties)** | — | Dark/gold theme via `variables.css`; 12 CSS files totaling ~265 KB |
| **Three.js** | `0.160.0` | 3D logo rendering on landing/login page and dashboard background |
| **Chart.js** | `4.4.4` | Financial charts (bar, line, doughnut) on dashboard and in chatbot responses |
| **Cropper.js** | `1.6.2` | Avatar image cropping in profile settings |
| **Lucide Icons** | `latest` (CDN) | SVG icon system throughout the UI |
| **Google Fonts** | — | `Inter` (300–700) for body, `Outfit` (400–800) for headings |
| **Tiptap v2 (ProseMirror)** | Custom bundle | Rich-text document editor for Cash Flow Reports |
| **es-module-shims** | `1.10.0` | Import map polyfill for Three.js ES module loading |

**Tiptap Bundle Extensions** (self-hosted at `js/vendor/tiptap-editor.bundle.js`, 343 KB):
`StarterKit`, `Underline`, `TextAlign`, `TextStyle`, `FontSize` (custom), `PageBreak` (custom), `ReportTable` (custom, resizable), `TableRow`, `TableHeader`, `TableCell`. Exposed as `window.PondoSyncTiptap`.

### Backend

| Technology | Locked Version | Purpose |
|-----------|---------------|---------|
| **Node.js** | Runtime (no `.nvmrc`) | Server runtime |
| **Express** | `4.22.1` | HTTP server and routing |
| **pg** | `8.20.0` | PostgreSQL client (actual database driver) |
| **jsonwebtoken** | `9.0.3` | JWT authentication |
| **bcryptjs** | `2.4.3` | Password hashing (10 salt rounds) |
| **helmet** | `7.2.0` | Security headers (CSP disabled) |
| **cors** | `2.8.6` | Cross-origin resource sharing |
| **express-validator** | `7.3.2` | Input validation (used in auth and transaction routes) |
| **multer** | `1.4.5-lts.2` | File upload handling (avatars, receipts) |
| **docx** | `9.16.2` | DOCX generation for cash flow reports |
| **pdfkit** | `0.21.0` | PDF generation for cash flow reports |
| **dotenv** | `16.6.1` | Environment variable loading |
| **mysql2** | `3.22.1` | **UNUSED** — listed in dependencies but never imported; `db.js` uses `pg` exclusively |

### Database

| Component | Detail |
|-----------|--------|
| **DBMS** | PostgreSQL (version managed by Neon) |
| **Hosting** | Neon (serverless PostgreSQL) |
| **Connection** | `pg.Pool` via `DATABASE_URL` env var with SSL |
| **Abstraction** | `backend/src/config/db.js` wraps `pg.Pool` with a MySQL-compatible `query(sql, params)` that converts `?` → `$1, $2, ...` |
| **Tables** | 7 (`users`, `transactions`, `income`, `expenses`, `receipts`, `audit_log`, `cash_flow_reports`) |
| **Views** | 1 (`total_balance`) |
| **Functions** | 6 (`audit_insert_fn`, `audit_update_fn`, `audit_delete_fn`, `update_timestamp`, `monthly_report`, `category_breakdown`) |
| **Triggers** | 5 (3 audit + 1 `updated_at` on `transactions`, 1 `updated_at` on `users`) |

### External Services

| Service | Purpose |
|---------|---------|
| **Google Gemini API** (`gemini-3.1-flash-lite` default, with fallback chain) | AI chatbot responses; called from `chatbotController.js` using `GEMINI_API_KEY` |
| **Neon** | Managed PostgreSQL hosting |
| **Vercel** | Deployment target (configured via `vercel.json`) |
| **Render** | Alternative backend hosting (hardcoded fallback URL in `config.js`: `https://budgetbukas-api.onrender.com/api`) |
| **unpkg.com / cdn.jsdelivr.net / cdnjs.cloudflare.com** | CDN for frontend libraries |

---

## Part 3 — Page and Navigation Inventory

### Entry Points

| File | Purpose |
|------|---------|
| `frontend/public/index.html` | Landing page + Login form (788 lines) |
| `frontend/public/dashboard.html` | SPA shell containing all dashboard pages (1642 lines) |

### SPA Pages (inside `dashboard.html`)

Navigation is handled by `app.js` which shows/hides `<div>` page containers by toggling CSS classes.

| Page ID | Sidebar Label | Access | Main JS File | Purpose |
|---------|---------------|--------|-------------|---------|
| `page-dashboard` | Dashboard | All authenticated | `dashboard.js` | Financial summary cards, charts, analytics tabs |
| `page-records` | Records | All authenticated | `transactions.js` | Transaction list with search, filters, pagination |
| `page-receipts` | Receipts | All authenticated | `receipts.js` | View uploaded receipt images per expense |
| `page-chatbot` | Chatbot | All authenticated | `chatbot.js` | AI financial assistant with format toggles |
| `page-add-transaction` | Add Transaction | Admin only | `transactions.js` | Income/expense entry form |
| `page-cashflow-report` | Cash Flow Report | Admin only | `cashflow-report.js` | Report generator with Tiptap editor |
| `page-admin` | Admin Panel | Admin only | `admin.js` | User management (CRUD, roles, status) |

### Landing Page (`index.html`)

- **Landing view:** Hero section with parallax background (`hero-bg.png`), 3D JPCS and BSU logos rendered via Three.js (`login-3d.js`), "JPCS PondoSync" branding, and a "Login" CTA button.
- **Login view:** Animated card with email/password fields, password visibility toggle, "forgot password" link (non-functional — shows informational text only), and a "Sign In" button. 3D logos flank the card on desktop.

### Mobile Navigation

On screens ≤ 768px:
- Sidebar transforms into an off-canvas drawer (slide-in from left with overlay)
- Hamburger menu button in the top bar opens/closes the drawer
- Close button and overlay tap dismiss the drawer
- Organization Members panel is hidden
- Campus banner image is hidden
- Summary cards stack vertically
- Charts stack vertically
- Tables get horizontal scroll containers

### Modals and Dialogs

| Modal | Trigger | Purpose |
|-------|---------|---------|
| Add Transaction | "Add Transaction" page or inline button | Income/expense form with category, source, description, date |
| Edit Transaction | Edit icon on transaction row | Pre-filled form for modifying transactions |
| Delete Confirmation | Delete icon on transaction row | Custom confirm dialog |
| Receipt View | Click receipt thumbnail | Full-size receipt image viewer |
| Profile Settings | Avatar/name in sidebar footer | Edit name, email, password, crop/upload avatar |
| Add User | "Add User" button (admin) | Create new user with role, position, student ID |
| Edit User | Edit icon on user card (admin) | Modify user details |
| Financial Date Filter (mobile) | Calendar icon button | Date range picker in bottom-sheet modal |
| AI Unavailable | Chatbot when Gemini API fails | Offers retry with AI or fallback to offline engine |

### Theme

**Dark theme only** — the entire UI uses a dark background with gold accents defined in `variables.css`. The `[data-theme="light"]` CSS selectors exist only for chatbot message styling variations. There is no user-facing light/dark toggle.

> **Discrepancy:** `README.md` and `docs/SYSTEM_DESIGN.md` claim "Light/Dark Mode Toggle" — this is **not implemented**.

---

## Part 4 — Feature and Function Inventory

### A. Authentication and Account Management

| Feature | Implementation | Files |
|---------|---------------|-------|
| **Login** | Email + password → `POST /api/auth/login` → bcrypt compare → JWT (24h) | `authController.js` |
| **Demo login bypass** | Hardcoded `demo@test.com` / `demo123` returns admin JWT with `id: 0` bypassing DB | `authController.js:55-70` |
| **JWT Storage** | Token stored in `localStorage` as `bb_token`; user JSON as `bb_user` | `api.js`, `app.js` |
| **Session validation** | `GET /api/auth/me` verifies token + loads fresh user data | `authController.js` |
| **Password hashing** | bcryptjs with 10 salt rounds | `password.js` |
| **Force password change** | `must_change_password` flag forces new users to change password on first login | `authController.js` |
| **Profile editing** | Update name, email via `PUT /api/auth/profile` | `authController.js` |
| **Avatar management** | Upload (multer → base64 in `users.avatar_data` + MIME in `users.avatar_mime`), delete, fetch by user ID | `authController.js` |
| **User creation** | Admin creates users via `POST /api/users` with role, position, student_id, year_level, section | `userController.js` |
| **User editing** | Admin edits via `PUT /api/users/:id` | `userController.js` |
| **User deletion** | Admin deletes via `DELETE /api/users/:id` (protects id=1 admin) | `userController.js` |
| **Account status** | Admin toggles `is_active` via `PATCH /api/users/:id/status` | `userController.js` |
| **Role assignment** | Only `'admin'` or `'viewer'` (backend maps `'user'` → `'viewer'`) | `userController.js` |
| **Registration** | **NOT IMPLEMENTED** — despite `docs/API.md` claiming `POST /api/auth/register` | — |
| **Logout** | Client-side only: clears `localStorage` and redirects | `app.js` |

### B. Financial Transaction Management

| Feature | Detail |
|---------|--------|
| **Adding income** | Admin → `POST /api/transactions` with `type: 'income'`, `source`, `description`, `amount`, `date` → inserts into `transactions` + `income` |
| **Adding expenses** | Admin → same endpoint with `type: 'expense'`, `category`, `description`, `amount`, `date` → inserts into `transactions` + `expenses` |
| **Editing** | Admin → `PUT /api/transactions/:id` → updates `transactions` row + corresponding `income` or `expenses` row |
| **Deleting** | Admin → `DELETE /api/transactions/:id` → cascading delete removes `income`/`expenses`/`receipts` rows |
| **Categories** | Expense categories: freeform text in `expenses.category` (e.g., "Food & Beverages", "Venue Rental") |
| **Income sources** | Freeform text in `income.source` (e.g., "Membership Fee", "Donation") |
| **Descriptions** | Separate `income.description` and `expenses.description` text fields |
| **Audit logging** | Automatic via PostgreSQL triggers (`audit_insert_fn`, `audit_update_fn`, `audit_delete_fn`) on the `transactions` table |
| **Search** | Frontend filters transactions by keyword across source/category/description |
| **Pagination** | Backend returns paginated results; frontend renders page controls |
| **Validation** | `express-validator` checks in route definitions; amount must be > 0 |

**Transaction ↔ Income/Expenses Relationship:**
Every transaction row has exactly one child: either an `income` row (via `income.transaction_id` UNIQUE FK) or an `expenses` row (via `expenses.transaction_id` UNIQUE FK), determined by `transactions.type`. Deleting a transaction cascades to the child and any attached receipts.

### C. Dashboard and Financial Analytics

| Component | Source | Calculation |
|-----------|--------|-------------|
| **Total Funds** | `GET /api/transactions/dashboard/stats` | `SUM(amount) WHERE type='income'` |
| **Total Expenses** | Same endpoint | `SUM(amount) WHERE type='expense'` |
| **Remaining Balance** | Same endpoint | `total_income - total_expenses` (also available from `total_balance` view) |
| **Cash Flow tab** | `GET /api/transactions/dashboard/chart` | Monthly income vs. expense bar/line chart with date filtering |
| **Expenses tab** | `GET /api/transactions/dashboard/analytics` | Doughnut chart of expense categories |
| **Income tab** | Same endpoint | Doughnut chart of income sources |
| **Reports tab** | Same endpoint | Monthly financial summary table |
| **Financial Activity tab** | `GET /api/transactions/dashboard/analytics` | GitHub-style contribution heatmap for income and expense activity |
| **Date filter** | Frontend sends `startDate`/`endDate` query params | Backend filters `WHERE date BETWEEN` |
| **Recent transactions** | Dashboard stats endpoint | Last 5–10 transactions displayed in sidebar |

### D. Receipt Management

| Feature | Detail |
|---------|--------|
| **Upload** | Admin uploads via `POST /api/receipts/upload` (multer, in-memory) → base64 Data URI stored in `receipts.file_path` |
| **Storage** | Stored directly in PostgreSQL `receipts.file_path` as `data:image/...;base64,...` text |
| **Viewing** | `GET /api/receipts/:id` returns receipt data; frontend renders base64 image |
| **Relationship** | `receipts.expense_id` → `expenses.id` (one receipt per expense, overwritten on re-upload) |
| **OCR** | **NOT OPERATIONAL** — `ocrParser.js` exists but is never imported; `tesseract.js` absent from dependencies; `receipts.extracted_text` is always `NULL` |

> **Discrepancy:** `README.md` claims "OCR receipt scanning" — the code exists as an unused utility file but is never called.

### E. AI Chatbot

| Component | Detail |
|-----------|--------|
| **Provider** | Google Gemini API |
| **Default model** | `gemini-3.1-flash-lite` (configured in `chatbotController.js`; overridable via `GEMINI_MODEL` env var) |
| **Fallback models** | `gemini-2.5-flash-lite`, `gemini-2.0-flash-lite`, `gemini-1.5-flash` (tried in order if primary fails) |
| **Endpoint** | `POST /api/chatbot/query` (requires authentication) |
| **Data retrieval** | `financialAnalysisService.js` queries the database for financial context, which is injected into the AI prompt |
| **Offline engine** | If AI is unavailable or user selects "offline" mode, the chatbot uses deterministic `financialAnalysisService` responses without calling Gemini |
| **Format toggles** | Table, Graph, Overview — user can toggle which response formats are rendered |
| **Chart rendering** | AI markdown tables are parsed client-side and rendered as Chart.js visualizations |
| **Conversation** | **Stateless** — each query is independent; no conversation history is maintained |
| **Bilingual** | System prompt instructs AI to respond in Filipino or English based on the user's query language |
| **XSS in responses** | `formatInlineMarkdown()` applies regex-based markdown-to-HTML conversion; links are sanitized to `https://` only with `rel="noopener noreferrer"` |

### F. AI Financial Analysis Service

`financialAnalysisService.js` (1,128 lines) provides these deterministic analysis functions:

| Function | Purpose |
|----------|---------|
| `getMonthlyReport(month, year)` | Complete monthly financial report with totals, categories, sources |
| `comparePeriods(periodA, periodB)` | Side-by-side period comparison with difference calculations and percentage changes |
| `searchEventFinances(eventName)` | Keyword search across transaction descriptions for event-specific finances |
| `getHighestExpenses(limit)` | Top N expenses by amount |
| `getHighestIncome(limit)` | Top N income entries by amount |
| `getOverallSummary()` | Complete financial overview across all time |
| `getCategoryBreakdown(month, year)` | Expense breakdown by category for a specific period |

### G. Cash Flow Report Generator

**Status: Fully Implemented**

| Component | Detail |
|-----------|--------|
| **Page** | `page-cashflow-report` — sidebar item below "Add Transaction", admin-only |
| **Stage 1: Configure** | Select transactions from full ledger (search, type filter, group filter), configure title, report date, sections, signatories |
| **Stage 2: Edit & Export** | Full Tiptap rich-text editor on a white 8.5" × 13" folio page; formatting toolbar (bold, italic, underline, alignment, font size, block type, table controls, page break, undo/redo) |
| **Template** | Matches JPCS official format: college header, bordered tables, Times New Roman, signatories |
| **Background art** | `cashflow-template-bg.png` embedded as behind-document header image in DOCX export |
| **DOCX export** | Server-side via `docx` library → produces valid `.docx` with Folio dimensions (12240×18720 twips), header image, bordered tables |
| **PDF export** | Server-side via `pdfkit` → produces valid PDF |
| **Print** | Browser `window.print()` with print-specific CSS |
| **Report history** | Saved reports listed with open/download/delete actions |
| **Draft/Final status** | Reports can be saved as draft or finalized |
| **Auto-fill signatories** | "Load Officers" button populates signatory fields from active users with matching positions |
| **Anti-fabrication** | Opening cash split (hand/bank) only displayed when explicitly tracked in ledger data; untracked values show "Not separately tracked in ledger" |

### H. Other Features

| Feature | Detail |
|---------|--------|
| **Audit log** | Automatic INSERT/UPDATE/DELETE logging on `transactions` via PostgreSQL triggers. 297 entries in live DB (194 INSERT, 27 UPDATE, 76 DELETE) |
| **Performance Manager** | `performance-manager.js` monitors frame rate and dispatches `performancechange` events to downgrade 3D rendering quality on slow devices |
| **3D Models** | Landing page: JPCS logo + BSU logo GLBs with bloom postprocessing. Dashboard: 20 pesos coin GLB rotating in background. Skipped on mobile (≤768px) |
| **Cursor Glow** | `cursor-glow.js` creates a golden radial gradient that follows the mouse cursor on the login page |
| **Dust Particles** | `dust-particles.js` renders floating particle effects on the landing page |
| **Responsive layout** | Media queries at 480px, 640px, 768px, 900px, 1024px, 1200px, 1400px breakpoints |
| **Skeleton loading** | CSS skeleton placeholders shown while data loads |
| **Toast notifications** | Custom toast system for success/error/warning messages |
| **Custom confirm dialogs** | `showConfirm()` replaces browser `confirm()` with styled modals |

---

## Part 5 — Database Documentation

### Entity Relationship Diagram

```mermaid
erDiagram
    users ||--o{ transactions : "created by"
    transactions ||--o| income : "has income detail"
    transactions ||--o| expenses : "has expense detail"
    expenses ||--o{ receipts : "has receipt"
    users ||--o{ cash_flow_reports : "created by"
    users ||--o{ cash_flow_reports : "updated by"

    users {
        SERIAL id PK
        VARCHAR_100 name
        VARCHAR_150 email UK
        VARCHAR_255 password
        VARCHAR_20 role "CHECK admin/viewer, DEFAULT member"
        VARCHAR_500 avatar_url
        VARCHAR_100 position
        BOOLEAN must_change_password "DEFAULT true"
        BOOLEAN is_active "DEFAULT true"
        VARCHAR_20 student_id
        INTEGER year_level
        VARCHAR_20 section
        TEXT avatar_data
        VARCHAR_100 avatar_mime
        TIMESTAMP created_at
        TIMESTAMP updated_at
    }

    transactions {
        SERIAL id PK
        VARCHAR_20 type "CHECK income/expense"
        NUMERIC amount "CHECK gt 0"
        DATE date
        INTEGER user_id FK "NULLABLE ON DELETE SET NULL"
        TIMESTAMP created_at
        TIMESTAMP updated_at
    }

    income {
        SERIAL id PK
        INTEGER transaction_id FK_UK "ON DELETE CASCADE"
        VARCHAR_255 source
        TEXT description "NULLABLE"
    }

    expenses {
        SERIAL id PK
        INTEGER transaction_id FK_UK "ON DELETE CASCADE"
        VARCHAR_100 category
        TEXT description "NULLABLE"
    }

    receipts {
        SERIAL id PK
        INTEGER expense_id FK "ON DELETE CASCADE"
        TEXT file_path "base64 Data URI"
        VARCHAR_255 original_name
        TEXT extracted_text "NULLABLE always NULL"
        TIMESTAMP uploaded_at
    }

    audit_log {
        SERIAL id PK
        VARCHAR_50 action "NOT NULL"
        VARCHAR_50 table_name "NOT NULL"
        INTEGER record_id
        VARCHAR_255 user_info
        TIMESTAMP performed_at
    }

    cash_flow_reports {
        SERIAL id PK
        VARCHAR_255 title
        DATE report_date
        DATE start_date "NULLABLE"
        DATE end_date "NULLABLE"
        VARCHAR_255 event_filter "NULLABLE"
        JSONB selected_transaction_ids "DEFAULT empty array"
        JSONB selected_sections "DEFAULT empty object"
        JSONB signatories "DEFAULT empty object"
        JSONB financial_snapshot "DEFAULT empty object"
        JSONB document_json
        TEXT document_html
        VARCHAR_20 status "CHECK draft/final DEFAULT draft"
        INTEGER created_by FK "NULLABLE ON DELETE SET NULL"
        VARCHAR_150 created_by_name
        INTEGER updated_by FK "NULLABLE ON DELETE SET NULL"
        TIMESTAMP created_at
        TIMESTAMP updated_at
    }
```

### Live Database Statistics (2026-11-30)

| Table | Row Count |
|-------|-----------|
| `users` | 28 (6 admin, 22 viewer) |
| `transactions` | 118 (34 income, 84 expense) |
| `income` | 34 |
| `expenses` | 84 |
| `receipts` | 9 |
| `audit_log` | 297 (194 INSERT, 27 UPDATE, 76 DELETE) |
| `cash_flow_reports` | 1 (title: "Pinoy Big Spartan: CICS Edition", status: final) |

**Transaction date range:** Income: 2025-08-27 to 2026-05-23 · Expenses: 2025-09-15 to 2026-05-24

**Financial totals:** Total Income: ₱83,582.09 · Total Expenses: ₱56,530.54 · Remaining Balance: ₱27,051.55 · Beginning Balance: ₱11,656.09 (Opening Cash on Hand: ₱9,063.64, Opening Cash on Bank: ₱2,592.45)

### View: `total_balance`

```sql
SELECT
  COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS total_income,
  COALESCE(SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END), 0) AS total_expenses,
  (total_income - total_expenses) AS remaining_balance
FROM transactions;
```

### Functions

| Function | Arguments | Returns | Purpose |
|----------|-----------|---------|---------|
| `audit_insert_fn()` | — | trigger | Logs INSERT on transactions to `audit_log` |
| `audit_update_fn()` | — | trigger | Logs UPDATE on transactions to `audit_log` |
| `audit_delete_fn()` | — | trigger | Logs DELETE on transactions to `audit_log` |
| `update_timestamp()` | — | trigger | Sets `updated_at = NOW()` before UPDATE |
| `monthly_report(month, year)` | `integer, integer` | TABLE | Aggregates transactions by type for given month/year |
| `category_breakdown(month, year)` | `integer, integer` | TABLE | Aggregates expenses by category for given month/year |

### Triggers

| Trigger | Table | Event | Timing | Function |
|---------|-------|-------|--------|----------|
| `after_transaction_insert` | transactions | INSERT | AFTER | `audit_insert_fn()` |
| `after_transaction_update` | transactions | UPDATE | AFTER | `audit_update_fn()` |
| `after_transaction_delete` | transactions | DELETE | AFTER | `audit_delete_fn()` |
| `trg_transactions_updated_at` | transactions | UPDATE | BEFORE | `update_timestamp()` |
| `trg_users_updated_at` | users | UPDATE | BEFORE | `update_timestamp()` |

### Indexes

| Table | Index | Type | Columns |
|-------|-------|------|---------|
| users | `users_pkey` | UNIQUE btree | `id` |
| users | `users_email_key` | UNIQUE btree | `email` |
| users | `idx_users_lower_email` | btree | `lower(email)` |
| transactions | `transactions_pkey` | UNIQUE btree | `id` |
| transactions | `idx_transactions_date` | btree | `date` |
| transactions | `idx_transactions_type` | btree | `type` |
| transactions | `idx_transactions_user_id` | btree | `user_id` |
| income | `income_pkey` | UNIQUE btree | `id` |
| income | `income_transaction_id_key` | UNIQUE btree | `transaction_id` |
| income | `idx_income_source` | btree | `source` |
| expenses | `expenses_pkey` | UNIQUE btree | `id` |
| expenses | `expenses_transaction_id_key` | UNIQUE btree | `transaction_id` |
| receipts | `receipts_pkey` | UNIQUE btree | `id` |
| cash_flow_reports | `cash_flow_reports_pkey` | UNIQUE btree | `id` |
| cash_flow_reports | `idx_cash_flow_reports_status` | btree | `status` |
| cash_flow_reports | `idx_cash_flow_reports_updated_at` | btree | `updated_at DESC` |

### Schema Drift (Discrepancies Between `schema.sql` and Live Database)

| Item | `schema.sql` | Live Database | Cause |
|------|-------------|---------------|-------|
| `users.name` | `VARCHAR(150)` | `VARCHAR(100)` | Runtime DDL migration in `authController.js` |
| `users.role` default | `DEFAULT 'viewer'` | `DEFAULT 'member'` | Never migrated; CHECK still enforces `('admin','viewer')` |
| `receipts.file_path` | `VARCHAR(500)` | `TEXT` | Runtime DDL migration in `receiptController.js` for base64 storage |
| `users.avatar_data` | Not in schema | `TEXT` column present | Runtime DDL migration in `authController.js` |
| `users.avatar_mime` | Not in schema | `VARCHAR(100)` present | Runtime DDL migration in `authController.js` |
| `users.student_id` | Not in schema | `VARCHAR(20)` present | Runtime DDL migration in `userController.js` |
| `users.year_level` | Not in schema | `INTEGER` present | Runtime DDL migration in `userController.js` |
| `users.section` | Not in schema | `VARCHAR(20)` present | Runtime DDL migration in `userController.js` |
| `income.description` | Not in original schema | `TEXT NULLABLE` present | Migration `001_separate_income_category_description.sql` |
| `cash_flow_reports` table | Not in original schema | Present | Migration `002_create_cash_flow_reports.sql` |

---

## Part 6 — Backend API Documentation

### Authentication (`/api/auth`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| POST | `/api/auth/login` | No | — | Authenticate user, return JWT | `authController.login` |
| GET | `/api/auth/me` | Yes | Any | Get current user profile | `authController.getMe` |
| PUT | `/api/auth/profile` | Yes | Any | Update name/email | `authController.updateProfile` |
| PUT | `/api/auth/password` | Yes | Any | Change password (requires current password) | `authController.changePassword` |
| PUT | `/api/auth/force-change-password` | Yes | Any | Set new password when `must_change_password` is true | `authController.forceChangePassword` |
| POST | `/api/auth/avatar` | Yes | Any | Upload avatar image (multer, 5MB limit) | `authController.uploadAvatar` |
| DELETE | `/api/auth/avatar` | Yes | Any | Remove avatar | `authController.deleteAvatar` |
| GET | `/api/auth/avatar/:userId` | No | — | Fetch avatar image by user ID | `authController.getAvatar` |
| GET | `/api/auth/users` | Yes | Any | List all users (names, emails, positions, roles) | `authController.getAllUsers` |

### User Management (`/api/users`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| POST | `/api/users` | Yes | Admin | Create new user | `userController.createUser` |
| PUT | `/api/users/:id` | Yes | Admin | Update user details | `userController.updateUser` |
| PATCH | `/api/users/:id/password` | Yes | Admin | Reset user password | `userController.resetPassword` |
| PATCH | `/api/users/:id/status` | Yes | Admin | Toggle user active/inactive | `userController.toggleStatus` |
| DELETE | `/api/users/:id` | Yes | Admin | Delete user (protects id=1) | `userController.deleteUser` |

### Transactions (`/api/transactions`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| GET | `/api/transactions/dashboard/stats` | Yes | Any | Summary cards (totals, recent transactions) | `transactionController.getDashboardStats` |
| GET | `/api/transactions/dashboard/chart` | Yes | Any | Chart data (monthly income vs expenses) | `transactionController.getChartData` |
| GET | `/api/transactions/dashboard/analytics` | Yes | Any | Analytics data (categories, sources, heatmap) | `transactionController.getAnalytics` |
| GET | `/api/transactions/categories` | Yes | Any | List distinct expense categories and income sources | `transactionController.getCategories` |
| GET | `/api/transactions` | Yes | Any | Paginated transaction list with search/filter | `transactionController.getAll` |
| GET | `/api/transactions/:id` | Yes | Any | Single transaction detail | `transactionController.getById` |
| POST | `/api/transactions` | Yes | Admin | Create transaction (income or expense) | `transactionController.create` |
| PUT | `/api/transactions/:id` | Yes | Admin | Update transaction | `transactionController.update` |
| DELETE | `/api/transactions/:id` | Yes | Admin | Delete transaction (cascades) | `transactionController.delete` |

### Receipts (`/api/receipts`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| POST | `/api/receipts/upload` | Yes | Admin | Upload receipt image for an expense | `receiptController.upload` |
| GET | `/api/receipts` | Yes | Any | List all receipts | `receiptController.getAll` |
| GET | `/api/receipts/:id` | Yes | Any | Get single receipt | `receiptController.getById` |

### Chatbot (`/api/chatbot`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| POST | `/api/chatbot/query` | Yes | Any | Send financial question, get AI or offline response | `chatbotController.handleQuery` |

### Reports (`/api/reports`)

| Method | Endpoint | Auth | Role | Purpose | Controller |
|--------|----------|------|------|---------|------------|
| GET | `/api/reports/metadata` | Yes | Admin | Get all transactions + officers for report config | `reportController.getMetadata` |
| POST | `/api/reports/preview` | Yes | Admin | Generate preview (documentJson + documentHtml + snapshot) | `reportController.generatePreview` |
| POST | `/api/reports/export/docx` | Yes | Admin | Export in-progress document as DOCX | `reportController.exportDocx` |
| POST | `/api/reports/export/pdf` | Yes | Admin | Export in-progress document as PDF | `reportController.exportPdf` |
| GET | `/api/reports` | Yes | Admin | List saved reports | `reportController.listReports` |
| GET | `/api/reports/:id` | Yes | Admin | Get saved report by ID | `reportController.getReport` |
| GET | `/api/reports/:id/export/docx` | Yes | Admin | Export saved report as DOCX | `reportController.exportSavedDocx` |
| GET | `/api/reports/:id/export/pdf` | Yes | Admin | Export saved report as PDF | `reportController.exportSavedPdf` |
| POST | `/api/reports` | Yes | Admin | Save new report (draft or final) | `reportController.saveReport` |
| PUT | `/api/reports/:id` | Yes | Admin | Update existing report | `reportController.updateReport` |
| DELETE | `/api/reports/:id` | Yes | Admin | Delete saved report | `reportController.deleteReport` |

### Other Endpoints

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/api/health` | No | Health check → `{ success: true, status: 'ok' }` |
| GET | `/dashboard` | No | Serves `dashboard.html` as catch-all |

**Total: 34 API endpoints** (1 health + 9 auth + 5 users + 9 transactions + 3 receipts + 1 chatbot + 11 reports + catch-all)

---

## Part 7 — Project File and Folder Structure

```
jpcs finance web/
├── .env                          # Environment variables (12 keys)
├── .gitignore                    # Git ignore rules
├── package.json                  # Root monorepo: dev, start, install:backend, setup
├── package-lock.json             # Root lockfile
├── vercel.json                   # Vercel deployment config (BROKEN css/js routes)
├── README.md                     # Outdated project documentation
│
├── backend/
│   ├── package.json              # Backend deps (13 packages)
│   ├── package-lock.json         # Locked versions
│   ├── eng.traineddata           # UNUSED Tesseract training data
│   ├── test.png                  # UNUSED test image
│   ├── uploads/                  # LEGACY — files here are unreferenced remnants
│   │   ├── avatars/              # 2 old avatar PNGs
│   │   └── receipts/             # 4 old receipt images
│   └── src/
│       ├── server.js             # HTTP server startup (PORT from env)
│       ├── app.js                # Express app config (cors, helmet, routes)
│       ├── assets/
│       │   └── cashflow-template-bg.png   # DOCX header background image
│       ├── config/
│       │   └── db.js             # PostgreSQL pool + MySQL compat wrapper
│       ├── middleware/
│       │   ├── auth.js           # JWT verification middleware
│       │   ├── adminOnly.js      # Admin role check
│       │   └── roleCheck.js      # Configurable role check factory
│       ├── routes/
│       │   ├── authRoutes.js     # /api/auth/*
│       │   ├── userRoutes.js     # /api/users/*
│       │   ├── transactionRoutes.js  # /api/transactions/*
│       │   ├── receiptRoutes.js  # /api/receipts/*
│       │   ├── chatbotRoutes.js  # /api/chatbot/*
│       │   └── reportRoutes.js   # /api/reports/*
│       ├── controllers/
│       │   ├── authController.js       # 403 lines
│       │   ├── userController.js       # 238 lines
│       │   ├── transactionController.js # 868 lines
│       │   ├── receiptController.js    # 124 lines
│       │   ├── chatbotController.js    # 1263 lines
│       │   └── reportController.js     # 542 lines
│       ├── services/
│       │   ├── financialAnalysisService.js  # 1128 lines — deterministic financial queries
│       │   ├── reportFinancialService.js    # 682 lines — cash flow snapshot computation
│       │   └── reportExportService.js       # 566 lines — DOCX/PDF generation
│       ├── utils/
│       │   ├── helpers.js        # formatCurrency, formatDate utilities
│       │   ├── ocrParser.js      # UNUSED OCR parser (never imported)
│       │   └── password.js       # bcrypt hash/compare + generatePassword
│       └── migrations/
│           └── separateIncomeDescription.js  # Runtime income description migration
│
├── frontend/
│   ├── package.json              # Frontend: preview script only
│   └── public/
│       ├── index.html            # Landing + Login page (788 lines)
│       ├── dashboard.html        # SPA shell (1642 lines)
│       ├── js/
│       │   ├── config.js         # API_BASE_URL, APP_NAME constants
│       │   ├── api.js            # Fetch wrapper with JWT headers
│       │   ├── app.js            # SPA router, navigation, init (929 lines)
│       │   ├── dashboard.js      # Dashboard charts, stats, analytics (2489 lines)
│       │   ├── transactions.js   # Records page, add/edit/delete (1288 lines)
│       │   ├── receipts.js       # Receipt viewing (217 lines)
│       │   ├── chatbot.js        # AI chatbot + markdown renderer (2950 lines)
│       │   ├── cashflow-report.js # Report generator + Tiptap integration (1286 lines)
│       │   ├── admin.js          # User management (598 lines)
│       │   ├── financial-activity.js  # Heatmap tab (465 lines)
│       │   ├── login-3d.js       # Three.js landing/login 3D scene (759 lines)
│       │   ├── dashboard-3d.js   # Three.js dashboard coin (406 lines)
│       │   ├── performance-manager.js  # FPS monitor (150 lines)
│       │   ├── cursor-glow.js    # Mouse glow effect (177 lines)
│       │   ├── dust-particles.js # Particle effects (275 lines)
│       │   └── vendor/
│       │       └── tiptap-editor.bundle.js  # Tiptap v2 bundle (343 KB)
│       ├── css/
│       │   ├── variables.css     # CSS custom properties (158 vars)
│       │   ├── base.css          # Reset, typography
│       │   ├── layout.css        # Sidebar, main content, mobile drawer
│       │   ├── components.css    # Buttons, cards, modals, tables
│       │   ├── dashboard.css     # Dashboard + chatbot styles (6090+ lines)
│       │   ├── cashflow-report.css  # Report editor styles (1106 lines)
│       │   ├── financial-activity.css  # Heatmap styles
│       │   ├── landing.css       # Landing page styles
│       │   ├── animations.css    # Keyframes and transitions
│       │   ├── avatar.css        # Avatar/profile styles
│       │   ├── glass-card.css    # Glassmorphism card styles
│       │   └── skeletons.css     # Loading skeleton styles
│       └── assets/
│           ├── 3d models/
│           │   ├── 20 pesos.glb  # 2.7 MB coin model
│           │   ├── BSU logo.glb  # 5.7 MB
│           │   ├── JPCS logo.glb # 1.8 MB
│           │   └── studio.hdr    # 1.6 MB environment map
│           ├── images/
│           │   ├── hero-bg.png, here.png, screenshot.png
│           │   └── cashflow-template-bg.png
│           └── logos/
│               ├── bsu-logo.png, jpcs-logo.png
│               ├── logo.png, logo text.png, web-icon.png
│               └── icons/.gitkeep
│
├── database/
│   ├── schema.sql                # Base schema (outdated vs. live DB)
│   ├── migrations/
│   │   ├── 001_separate_income_category_description.sql
│   │   └── 002_create_cash_flow_reports.sql
│   ├── seed/.gitkeep
│   └── backups/
│       └── pre_income_migration_*.json (2 backup files)
│
├── docs/
│   ├── API.md                    # OUTDATED API documentation
│   └── SYSTEM_DESIGN.md          # OUTDATED system design
│
├── tests/
│   ├── backend/
│   │   ├── cashFlowReport.test.js    # 285 lines, 31 test cases
│   │   └── financialChatbot.test.js  # 143 lines, 26 test cases
│   └── frontend/.gitkeep
│
└── .history/                     # VS Code Local History snapshots (IDE artifact)
```

---

## Part 8 — System Workflows and Data Flow

### Workflow 1: User Login and Authentication

```mermaid
sequenceDiagram
    participant U as User Browser
    participant F as Frontend (app.js)
    participant A as /api/auth/login
    participant DB as PostgreSQL

    U->>F: Enter email + password, click Sign In
    F->>A: POST /api/auth/login {email, password}
    A->>A: Check demo bypass (demo@test.com)
    alt Demo account
        A-->>F: JWT with id:0, role:admin
    else Normal login
        A->>DB: SELECT * FROM users WHERE LOWER(email) = $1
        DB-->>A: User row
        A->>A: bcrypt.compare(password, hash)
        A->>A: Check is_active, must_change_password
        A->>A: jwt.sign({id, name, email, role})
        A-->>F: {token, user, mustChangePassword}
    end
    F->>F: Store in localStorage (bb_token, bb_user)
    F->>U: Redirect to dashboard.html
    F->>A: GET /api/auth/me (background verify)
```

### Workflow 2: Creating an Income Transaction

```mermaid
sequenceDiagram
    participant Admin as Admin Browser
    participant API as POST /api/transactions
    participant DB as PostgreSQL

    Admin->>API: {type:"income", amount:2500, source:"Membership Fee", description:"BSIT-1101", date:"2025-10-01"}
    API->>API: Verify JWT + admin role
    API->>API: Validate inputs (express-validator)
    API->>DB: INSERT INTO transactions (type, amount, date, user_id) VALUES (...)
    DB-->>API: {id: 119}
    API->>DB: INSERT INTO income (transaction_id, source, description) VALUES (119, ...)
    Note over DB: Trigger audit_insert_fn fires → audit_log entry
    DB-->>API: Success
    API-->>Admin: {success: true, data: {id: 119, ...}}
```

### Workflow 3: Creating an Expense Transaction

Same as income but inserts into `expenses` table instead of `income`, with `category` instead of `source`.

### Workflow 4: Editing and Deleting Transactions

- **Edit:** `PUT /api/transactions/:id` → updates `transactions` row + corresponding `income` or `expenses` row (audit trigger fires)
- **Delete:** `DELETE /api/transactions/:id` → deletes `transactions` row; CASCADE deletes `income`/`expenses` and `receipts` (audit trigger fires)

### Workflow 5: Uploading and Viewing Receipts

1. Admin selects an expense → clicks upload receipt
2. `POST /api/receipts/upload` with multipart form (expense_id + image file)
3. Multer stores file in memory buffer
4. Controller converts buffer to base64 Data URI
5. Checks if receipt exists for this expense_id → UPDATE or INSERT
6. Stores Data URI in `receipts.file_path` (PostgreSQL TEXT column)
7. Viewing: `GET /api/receipts/:id` → returns base64 string → frontend renders as `<img src="data:...">`

### Workflow 6: Loading Dashboard Statistics

1. `dashboard.js` calls `GET /api/transactions/dashboard/stats?startDate=...&endDate=...`
2. Backend runs three queries: total income SUM, total expense SUM, recent transactions
3. Frontend populates Total Funds / Total Expenses / Remaining Balance cards
4. Simultaneously calls `/dashboard/chart` for monthly bar/line data and `/dashboard/analytics` for category breakdowns

### Workflow 7: Generating Financial Analytics

1. User clicks analytics tab (Cash Flow / Expenses / Income / Reports / Financial Activity)
2. Frontend calls `GET /api/transactions/dashboard/analytics` with date range
3. Backend aggregates data by category, source, month
4. Frontend renders Chart.js charts and data tables
5. Financial Activity tab renders heatmap grid from transaction date distribution

### Workflow 8: AI Chatbot Financial Question

```mermaid
sequenceDiagram
    participant U as User
    participant F as chatbot.js
    participant API as POST /api/chatbot/query
    participant FAS as financialAnalysisService
    participant DB as PostgreSQL
    participant G as Gemini API

    U->>F: "What were our expenses in October 2025?"
    F->>API: {message: "...", formatPrefs: {table:true, graph:true}}
    API->>FAS: Detect intent, fetch financial context
    FAS->>DB: Query transactions, categories, etc.
    DB-->>FAS: Raw financial data
    FAS-->>API: Structured financial context
    API->>G: System prompt + financial context + user question
    G-->>API: Markdown response with tables
    API-->>F: {response: "...", source: "ai"}
    F->>F: formatResponse() → parse markdown, render tables
    F->>F: generateChartForData() → create Chart.js visualization
    F->>U: Display rich formatted response with chart
```

### Workflow 9: Offline Chatbot Response

Same as above but skips the Gemini API call. `financialAnalysisService` generates a deterministic structured response directly from database queries.

### Workflow 10: Cash Flow Report Generation and Editing

```mermaid
sequenceDiagram
    participant A as Admin
    participant CF as cashflow-report.js
    participant API as /api/reports
    participant RFS as reportFinancialService
    participant RES as reportExportService
    participant DB as PostgreSQL

    A->>CF: Select transactions from picker
    A->>CF: Configure title, sections, signatories
    A->>API: POST /api/reports/preview {selectedTransactionIds, ...}
    API->>RFS: computeCashFlowSnapshot(selectedIds)
    RFS->>DB: Fetch selected transactions + income/expenses
    RFS-->>API: {beginningBalance, inflowGroups, outflowGroups, totalFund}
    API->>RFS: buildTiptapDocument(snapshot, config)
    RFS-->>API: {documentJson, documentHtml}
    API-->>CF: Preview data
    CF->>CF: mountTiptapEditor(documentJson)
    A->>CF: Edit document directly in Tiptap
    A->>API: POST /api/reports {documentJson, documentHtml, status:"draft"}
    API->>DB: INSERT INTO cash_flow_reports
    A->>API: POST /api/reports/export/docx {title, documentJson}
    API->>RES: exportDocxBuffer(documentJson, title)
    RES-->>API: DOCX binary buffer
    API-->>A: .docx file download
```

---

## Part 9 — Security and Access Control

### Password Security

| Aspect | Implementation |
|--------|---------------|
| Hashing | bcryptjs with 10 salt rounds |
| Auto-generated passwords | `generatePassword()` in `password.js` creates 8-char alphanumeric passwords for new users |
| Force change | `must_change_password` flag checked on login; forces password change before accessing dashboard |

### JWT Authentication

| Aspect | Implementation |
|--------|---------------|
| Algorithm | HS256 (default jsonwebtoken) |
| Expiration | Hardcoded `24h` in `authController.js` (ignores `JWT_EXPIRES_IN` env var) |
| Secret | `JWT_SECRET` env var with **insecure fallback** `'pondosync_secret_fallback_123'` |
| Payload | `{id, name, email, role}` |
| Storage | `localStorage` (`bb_token`) — vulnerable to XSS |

### Authorization Middleware

| Middleware | Location | Purpose |
|-----------|----------|---------|
| `auth.js` | All protected routes | Verifies JWT, attaches `req.user` |
| `adminOnly.js` | User management, reports | Checks `req.user.role === 'admin'` |
| `roleCheck.js` | Transaction mutations, receipt upload | Factory: `requireRole('admin')` |

### Security Weaknesses Found

| Issue | Severity | Location | Detail |
|-------|----------|----------|--------|
| **Demo login bypass** | 🔴 Critical | `authController.js:55-70` | `demo@test.com` / `demo123` returns admin JWT with `id:0` bypassing database entirely |
| **JWT secret fallback** | 🔴 Critical | `auth.js:22`, `authController.js:248` | Falls back to hardcoded `'pondosync_secret_fallback_123'` if `JWT_SECRET` unset |
| **CORS wildcard** | 🟠 High | `app.js:20` | `origin: '*'` with `credentials: true` — browsers block this combination, but misconfigured clients could exploit |
| **CSP disabled** | 🟠 High | `app.js:13` | `helmet({ contentSecurityPolicy: false })` |
| **Error stack leak** | 🟠 High | `authController.js:127-128` | Login 500 errors return `debug: error.message, stack: error.stack` |
| **User list exposure** | 🟡 Medium | `GET /api/auth/users` | Returns all users (emails, `must_change_password` flags) to ANY authenticated user including viewers |
| **No rate limiting** | 🟡 Medium | All endpoints | No rate limiting on login, chatbot (Gemini API quota exposure), or any other endpoint |
| **localStorage JWT** | 🟡 Medium | `api.js`, `app.js` | JWT in localStorage is accessible to any XSS; httpOnly cookies would be more secure |
| **Profile update lacks validation** | 🟡 Medium | `authController.updateProfile` | No `express-validator`, no duplicate email check |
| **Duplicate function** | 🟢 Low | `authController.js` | `forceChangePassword` defined twice identically |

### Input Validation

- Transaction creation/editing uses `express-validator` checks in route definitions
- SQL injection protection: parameterized queries via `db.js` placeholder translation
- File uploads: multer with 5MB limit for avatars, in-memory storage for receipts

---

## Part 10 — Installation and Deployment

### Prerequisites

- **Node.js** (no specific version pinned; tested with Node 20+)
- **npm** (comes with Node.js)
- **PostgreSQL database** (Neon account or local PostgreSQL)

### Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `PORT` | No (default: 3000) | Backend server port |
| `NODE_ENV` | No | Environment mode |
| `FRONTEND_URL` | No | CORS origin (unused — CORS is `*`) |
| `DATABASE_URL` | **Yes** | PostgreSQL connection string (Neon) |
| `DB_HOST` | No | **UNUSED** — legacy MySQL variable |
| `DB_USER` | No | **UNUSED** — legacy MySQL variable |
| `DB_PASS` | No | **UNUSED** — legacy MySQL variable |
| `DB_NAME` | No | **UNUSED** — legacy MySQL variable |
| `DB_PORT` | No | **UNUSED** — legacy MySQL variable |
| `JWT_SECRET` | **Recommended** | JWT signing secret (falls back to insecure default) |
| `JWT_EXPIRES_IN` | No | **IGNORED** — hardcoded to 24h |
| `GEMINI_API_KEY` | Recommended | Google Gemini API key for chatbot |
| `GEMINI_MODEL` | No | Override default AI model |
| `GEMINI_FALLBACK_MODELS` | No | Comma-separated fallback model list |

### Installation Commands

```bash
# Clone or download the project
cd "jpcs finance web"

# Install backend dependencies
npm run setup
# OR: cd backend && npm install

# Create .env file with DATABASE_URL and JWT_SECRET at minimum

# Run database schema
# Apply database/schema.sql to your PostgreSQL database
# Then apply migrations in order:
#   database/migrations/001_separate_income_category_description.sql
#   database/migrations/002_create_cash_flow_reports.sql
# Note: Many schema changes are applied at runtime by controllers

# Start development server
npm run dev
# OR: npm start

# Server starts on http://localhost:3000
# Frontend is served by Express: http://localhost:3000/ (landing/login)
# Dashboard: http://localhost:3000/dashboard (after login)
```

### Deployment (`vercel.json`)

The `vercel.json` configuration has **broken routes**:
- `/css/*` and `/js/*` point to `frontend/src/css/$1` and `frontend/src/js/$1` — these paths don't exist
- Actual assets are at `frontend/public/css/` and `frontend/public/js/`
- The `/api/*` → `backend/src/server.js` and `/(*)` → `frontend/public/$1` routes are correct

### Common Issues

1. **Missing `DATABASE_URL`**: Backend won't start without a valid PostgreSQL connection string
2. **Neon SSL**: The `pg` driver may show SSL mode warnings — these are non-fatal
3. **Port conflicts**: Default port 3000; change via `PORT` env var
4. **Frontend API URL**: `config.js` has hardcoded fallback to `https://budgetbukas-api.onrender.com/api` — this activates when not on localhost
5. **Runtime DDL**: Several controllers run `ALTER TABLE` on startup to add missing columns; ensure the database user has DDL permissions

---

## Part 11 — Testing and Current System Status

### Automated Test Suites

#### Financial Chatbot Test Suite (`tests/backend/financialChatbot.test.js`)

**Result: ✅ 26 Passed, 0 Failed** (executed 2026-11-30)

| Test Group | Cases | Status |
|-----------|-------|--------|
| Monthly Report Data Retrieval | 4 | ✅ All pass |
| Mathematical Accuracy vs. Direct SQL | 3 | ✅ All pass |
| Period-Specific Category Breakdown | 3 | ✅ All pass |
| Period Comparison Differences & Percentages | 4 | ✅ All pass |
| Event Search & Transparency Flag | 4 | ✅ All pass |
| Missing Data Handling | 4 | ✅ All pass (includes live Gemini API call) |
| Authentication Middleware Security | 2 | ✅ All pass |
| Highest Expense Retrieval | 2 | ✅ All pass |

#### Cash Flow Report Test Suite (`tests/backend/cashFlowReport.test.js`)

**Result: ✅ 31 Passed, 0 Failed** (executed 2026-11-30)

| Test Group | Cases | Status |
|-----------|-------|--------|
| Admin-only Security & Access Control | 5 | ✅ All pass |
| Selectable Transaction Metadata & Snapshot Accuracy | 8 | ✅ All pass |
| Report Preview Generation Without Date Constraints | 5 | ✅ All pass |
| Report Draft Persistence & Ledger Immutability | 5 | ✅ All pass |
| DOCX XML & PDF Export Verification | 8 | ✅ All pass |

**Notable verified behaviors:**
- All-records beginning balance = ₱11,656.09, opening cash on hand = ₱9,063.64, cash on bank = ₱2,592.45
- Selective transaction snapshot correctly totals (Oct 2025 Membership Fees = ₱58,515, SIKLAB expenses = ₱10,831.84)
- DOCX exports contain valid ZIP structure, embedded header image, Folio dimensions, bordered tables, manual edits, and page breaks
- PDF exports begin with valid `%PDF-` header
- Report generation/editing does not modify original transaction records
- Viewer accounts blocked from all report endpoints (403)

#### Frontend Tests

No automated frontend tests exist (`tests/frontend/.gitkeep` is empty).

### Known Bugs

| Bug | Location | Impact |
|-----|----------|--------|
| **Receipt modal metadata not rendered** | `receipts.js` queries `#receipt-modal-info` and `.receipt-modal-image-area` which don't exist in `dashboard.html`'s `#receipt-modal` | Category, date, amount, description never appear in receipt view modal; broken-image fallback doesn't display |
| **Demo login `id:0` breaks foreign keys** | `authController.js:55-70` | Transactions created by demo user fail `transactions_user_id_fkey` since user id 0 doesn't exist |
| **`users.role` default is `'member'`** | Live DB column default | `'member'` doesn't match CHECK constraint `('admin','viewer')` — could cause INSERT failures if role isn't explicitly set |

### Unused Files and Dependencies

| Item | Type | Location |
|------|------|----------|
| `mysql2` | npm package | `backend/package.json` — installed but never imported |
| `ocrParser.js` | Utility | `backend/src/utils/ocrParser.js` — never imported by any controller |
| `eng.traineddata` | Data file | `backend/eng.traineddata` — Tesseract training data, unreferenced |
| `test.png` | Test file | `backend/test.png` — unreferenced |
| `backend/uploads/` | Directory | Contains old avatar and receipt files from pre-base64 era; uploads now go to DB |
| `.history/` | Directory | VS Code Local History IDE artifact |

### Technical Debt

1. **MySQL abstraction layer**: `db.js` translates `?` to `$n` for every query — adds overhead and complexity for a system that only uses PostgreSQL
2. **Runtime DDL migrations**: Multiple controllers run `ALTER TABLE` on startup instead of using proper migration files
3. **Monolithic CSS**: `dashboard.css` is 6,000+ lines covering dashboard, chatbot, and modal styles
4. **Monolithic chatbot.js**: 2,950 lines combining chatbot UI, markdown parser, chart generator, comparison renderer
5. **CDN version pinning**: `lucide@latest` will break if the CDN publishes breaking changes
6. **Base64 receipts in DB**: Large images stored as text in PostgreSQL can cause performance issues at scale
7. **Hardcoded production URLs**: `config.js` contains `budgetbukas-api.onrender.com` as fallback

---

## Part 12 — Diagrams and Feature Status Summary

### Overall System Architecture

```mermaid
flowchart TB
    subgraph Client["Browser (Client)"]
        LP["index.html<br/>Landing + Login"]
        SPA["dashboard.html<br/>SPA Shell"]
        THREE["Three.js<br/>3D Rendering"]
        CHART["Chart.js<br/>Charts"]
        TIPTAP["Tiptap v2<br/>Document Editor"]
    end

    subgraph Server["Node.js Backend"]
        EXPRESS["Express Server<br/>Port 3000"]
        AUTH["Auth Middleware<br/>JWT Verification"]
        CTRL["Controllers<br/>6 modules"]
        SVC["Services<br/>3 modules"]
        MW["Middleware<br/>auth, adminOnly, roleCheck"]
    end

    subgraph Data["Data Layer"]
        NEON["Neon PostgreSQL<br/>7 tables, 1 view"]
    end

    subgraph External["External Services"]
        GEMINI["Google Gemini API<br/>AI Chatbot"]
        CDN["CDN Libraries<br/>unpkg, jsdelivr, cdnjs"]
    end

    LP -->|Login| EXPRESS
    SPA -->|REST API| EXPRESS
    EXPRESS --> AUTH --> MW --> CTRL
    CTRL --> SVC
    SVC --> NEON
    CTRL -->|Chatbot| GEMINI
    THREE -.->|3D Models| SPA
    CHART -.->|Charts| SPA
    TIPTAP -.->|Report Editor| SPA
    CDN -.->|Libraries| Client
```

### User Authentication Flow

```mermaid
flowchart TD
    A["User submits email + password"] --> B{"Is demo@test.com?"}
    B -->|Yes| C["Return admin JWT with id:0"]
    B -->|No| D["Query users by email"]
    D --> E{"User found?"}
    E -->|No| F["401 Invalid credentials"]
    E -->|Yes| G{"is_active?"}
    G -->|No| H["403 Account deactivated"]
    G -->|Yes| I["bcrypt.compare password"]
    I --> J{"Match?"}
    J -->|No| F
    J -->|Yes| K["Generate JWT (24h)"]
    K --> L{"must_change_password?"}
    L -->|Yes| M["Return token + mustChangePassword flag"]
    L -->|No| N["Return token + user data"]
    M --> O["Frontend forces password change screen"]
    N --> P["Frontend loads dashboard"]
```

### Transaction Processing Flow

```mermaid
flowchart LR
    A["Admin submits form"] --> B["POST /api/transactions"]
    B --> C["JWT + Admin check"]
    C --> D["Validate inputs"]
    D --> E["INSERT transactions"]
    E --> F{"type?"}
    F -->|income| G["INSERT income"]
    F -->|expense| H["INSERT expenses"]
    E --> I["Trigger: audit_insert_fn"]
    I --> J["INSERT audit_log"]
    G --> K["Return success + transaction"]
    H --> K
```

### Cash Flow Report Generation Flow

```mermaid
flowchart TD
    A["Admin selects transactions"] --> B["Configure report settings"]
    B --> C["POST /api/reports/preview"]
    C --> D["computeCashFlowSnapshot"]
    D --> E["Query selected transactions"]
    E --> F["Calculate beginning balance, inflows, outflows"]
    F --> G["buildTiptapDocument"]
    G --> H["Return documentJson + documentHtml"]
    H --> I["Mount Tiptap editor"]
    I --> J["Admin edits document"]
    J --> K{"Action?"}
    K -->|Save| L["POST/PUT /api/reports"]
    K -->|Export DOCX| M["POST /api/reports/export/docx"]
    K -->|Export PDF| N["POST /api/reports/export/pdf"]
    K -->|Print| O["window.print()"]
    L --> P["Store in cash_flow_reports table"]
    M --> Q["Generate DOCX buffer with docx library"]
    N --> R["Generate PDF buffer with pdfkit"]
```

### Feature Status Table

| Feature | Status | Main Files | Notes |
|---------|--------|------------|-------|
| **Landing Page** | ✅ Implemented | `index.html`, `login-3d.js`, `landing.css` | 3D logos, parallax hero, responsive |
| **User Login** | ✅ Implemented | `authController.js`, `app.js` | Demo bypass is a security risk |
| **User Registration** | ❌ Not Implemented | — | Docs claim it exists; it does not |
| **Dashboard** | ✅ Implemented | `dashboard.js`, `dashboard.html`, `dashboard.css` | 3 summary cards, 5 analytics tabs |
| **Transaction CRUD** | ✅ Implemented | `transactionController.js`, `transactions.js` | Admin-only create/edit/delete |
| **Records Page** | ✅ Implemented | `transactions.js` | Search, filter, pagination, mobile cards |
| **Receipt Upload** | ✅ Implemented | `receiptController.js`, `receipts.js` | Base64 in DB; modal has rendering bug |
| **OCR Extraction** | ❌ Not Implemented | `ocrParser.js` (unused) | File exists but never imported; no tesseract.js dep |
| **AI Chatbot** | ✅ Implemented | `chatbotController.js`, `chatbot.js`, `financialAnalysisService.js` | Gemini API + offline fallback, format toggles |
| **Financial Analytics** | ✅ Implemented | `dashboard.js`, `financial-activity.js` | Charts, heatmaps, category breakdowns |
| **Admin Panel** | ✅ Implemented | `userController.js`, `admin.js` | User CRUD, role/status management |
| **Cash Flow Reports** | ✅ Implemented | `reportController.js`, `cashflow-report.js`, `reportFinancialService.js`, `reportExportService.js` | Full workflow: select → edit → export DOCX/PDF |
| **Audit Logging** | ✅ Implemented | PostgreSQL triggers | Automatic on transaction INSERT/UPDATE/DELETE |
| **3D Rendering** | ✅ Implemented | `login-3d.js`, `dashboard-3d.js` | JPCS/BSU logos + coin; skipped on mobile |
| **Mobile Responsiveness** | ✅ Implemented | CSS media queries across 12 files | Drawer sidebar, stacked layouts, card views |
| **Dark/Light Theme** | ⚠️ Partial | `variables.css`, `dashboard.css` | Dark only; `[data-theme="light"]` exists only for chatbot messages |
| **Performance Mode** | ✅ Implemented | `performance-manager.js` | FPS monitoring, adaptive 3D quality |
| **Profile & Avatar** | ✅ Implemented | `authController.js` | Upload, crop (Cropper.js), base64 storage |
| **Automated Tests** | ✅ Implemented | `tests/backend/*.test.js` | 57 test cases, all passing |

---

> **Document generated by automated source code audit.** All file paths, function names, table schemas, API endpoints, test results, and version numbers were verified against the actual codebase and live database on 2026-11-30. No source code, database records, or configuration files were modified during this inspection.

