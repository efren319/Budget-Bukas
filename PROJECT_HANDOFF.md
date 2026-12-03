# PondoSync — Complete Project Context Handoff

> **Last Updated:** 2026-12-02  
> **Git State:** Branch `master` tracking `origin/master` (`https://github.com/efren319/Budget-Bukas.git`), clean working tree at commit `c52aa40`.  
> **Authority Rule:** This handoff reflects **verified source code** as of `c52aa40` plus the complete chronological history of decisions from the prior development chat. Any discrepancies with older docs (`README.md`, `docs/*.md`, `PondoSync_Complete_System_Documentation.md`) are explicitly noted.

---

## Status Legend
Every major capability in this document is tagged with its audited status:
- **IMPLEMENTED AND VERIFIED** — Present in source code and verified via tests, automated checks, or direct runtime/DOM verification in the prior session.
- **IMPLEMENTED BUT NOT VERIFIED** — Present in source code, not freshly re-tested/captured at handoff time (or only verified earlier before subsequent UI changes).
- **REQUESTED BUT NOT IMPLEMENTED** — Discussed or left as follow-up work, not built in code.
- **PARTIALLY IMPLEMENTED** — Exists in partial/incomplete form in source code.
- **REMOVED OR SUPERSEDED** — Previously built/discussed, later intentionally removed or replaced by user direction.
- **KNOWN ISSUE** — Verified bug, schema/deploy mismatch, or broken edge case in current source code.

---

## 1. Project Overview
- **System Name:** **PondoSync** *(internally transitioned from earlier working title **BudgetBukas**; still referenced in legacy `bb_token`/`bb_user` localStorage keys, GitHub repo `Budget-Bukas`, and Render fallback `budgetbukas-api.onrender.com`)*.
- **Target Organization:** Junior Philippine Computer Society — Lipa Chapter (**JPCS BatStateU TNEU Lipa Campus**, College of Informatics and Computing Sciences / CICS).
- **Purpose:** Full-stack financial management, transparency ledger, visual analytics, AI-assisted financial querying, and official Statement of Cash Flow report generation/export platform for JPCS officers and organization members.

---

## 2. Project Background and Objectives
1. Replace manual spreadsheet tracking and manual Word formatting of JPCS Lipa Chapter financial records with a centralized, auditable PostgreSQL-backed ledger.
2. Provide **officers (`admin`)** with transaction CRUD, bulk operations, receipt image storage, user/member lifecycle management, and an official 3-step Statement of Cash Flow generator with multi-page WYSIWYG editing and DOCX/PDF/Print export.
3. Provide **members (`viewer`)** with read-only financial transparency: live KPI metrics, interactive charts, annual heatmaps, searchable/filterable ledger records, digital receipts, and a natural-language financial AI assistant.
4. Maintain a distinctive dark brown / bronze / gold aesthetic paired with subtle 3D branding and a Performance Mode for lower-powered devices.

---

## 3. Technology Stack
### Backend (`backend/package.json`)
- **Runtime / Server:** Node.js (CommonJS), `express` (`^4.21.0`), `dotenv` (`^16.4.5`)
- **Database Driver:** `pg` (`^8.20.0`) connecting to PostgreSQL (Neon serverless) *(Note: `mysql2` `^3.11.0` remains in `backend/package.json` but is unused in source code)*
- **Security & Validation:** `helmet` (`^7.1.0`), `cors` (`^2.8.5`), `express-validator` (`^7.2.0`), `jsonwebtoken` (`^9.0.2`), `bcryptjs` (`^2.4.3`, legacy password fallback alongside native Node `crypto.scrypt`)
- **File Uploads:** `multer` (`^1.4.5-lts.1`, in-memory buffer -> base64 stored in PostgreSQL)
- **Document Export:** `docx` (`^9.16.2` for `.docx` OOXML generation), `pdfkit` (`^0.21.0` for `.pdf` generation)
- **Unused Legacy OCR Dep:** `backend/src/utils/ocrParser.js` calls `require('tesseract.js')` (with `backend/eng.traineddata` and `backend/test.png`), but `tesseract.js` is not in `backend/package.json` and `ocrParser.js` is never imported anywhere.

### Frontend (`frontend/public/`, no build step / vanilla HTML+CSS+ES)
- **Core:** Semantic HTML5, modular vanilla CSS3 (`variables.css` design tokens + 11 stylesheets), vanilla ES modules/scripts
- **3D Rendering:** `three@0.160.0` via ES module importmap + `es-module-shims@1.10.0` (`EffectComposer`, `UnrealBloomPass`, `OutputPass`, `GLTFLoader`)
- **Charts & Media:** `chart.js@4.4.4` (UMD), `cropperjs@1.6.2` (1:1 avatar cropping)
- **Rich Document Editor:** Self-hosted TipTap v2 bundle (`frontend/public/js/vendor/tiptap-editor.bundle.js`, 343 KB) exposing `window.PondoSyncTiptap` (`StarterKit`, `Underline`, `TextAlign`, `TextStyle`, `FontSize`, custom `PageBreak`, custom `ReportTable` with border toggle & column widths)
- **Icons & Fonts:** `lucide@latest`, Google Fonts (`Inter`, `Lora`, `Outfit`)

### External Services
- **PostgreSQL (Neon):** Managed cloud Postgres via `DATABASE_URL`
- **Google Gemini REST API (`v1beta`):** `generateContent` endpoint using `GEMINI_API_KEY` (`x-goog-api-key` header)
- **Deployment Targets Referenced:** Express monolithic serve (`/api/*` + static `frontend/public`), Render (`budgetbukas-api.onrender.com` fallback in `config.js`), and a broken/stale `vercel.json` *(see Known Bugs)*.

---

## 4. System Architecture
- **Monolithic Express Architecture (`backend/src/server.js` -> `backend/src/app.js`):**
  - Serves static frontend assets directly from `frontend/public/` alongside `/api/*` REST routes on `PORT || 3000`.
  - Clean route -> middleware (`auth`, `adminOnly` / `requireRole`) -> controller -> service layering (`financialAnalysisService.js`, `reportFinancialService.js`, `reportExportService.js`).
- **Database Compatibility Shim (`backend/src/config/db.js`):**
  - Wraps `pg.Pool` (`max: 10`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 15000`, non-local SSL `rejectUnauthorized: false`) with MySQL-compatible `pool.execute`, `pool.query`, and `pool.getConnection()` methods.
  - Translates `?` placeholders into `$1..$n` (even safely handling literal `?`), parses SQL `DATE` OID `1082` as raw `YYYY-MM-DD` strings to avoid timezone shift bugs, and auto-appends `RETURNING id` on `INSERT`.
- **Single-Page Dashboard + Dedicated Landing/Auth (`index.html` + `dashboard.html`):**
  - `index.html` handles landing hero + smooth login reveal; `dashboard.html` hosts all 7 SPA sections switched via sidebar `.sidebar-link[data-page]`.
  - Frontend caches query-versioned CSS/JS assets (`?v=...` query params in `index.html` and `dashboard.html`).

---

## 5. Database Structure
Core schema lives in `database/schema.sql`, SQL migrations in `database/migrations/`, and idempotent startup DDL guards inside controllers (`authController.migrateAvatarColumns`, `userController.ensureHardUserDeleteSchema`, `transactionController.ensureIncomeDescriptionSchema`, `reportController.ensureReportSchema`). *(Note: `db.js` itself contains no schema creation SQL.)*

### Tables & Key Columns
1. **`users`**
   - `id` (`SERIAL PK`), `name`, `email` (`UNIQUE`), `password` (`$scrypt$...` or bcrypt hash), `role` (`'admin' | 'viewer'`), `position`, `avatar_url`, `avatar_data` (`TEXT`, runtime DDL), `avatar_mime` (`VARCHAR(100)`, runtime DDL), `must_change_password` (`BOOLEAN`), `is_active` (`BOOLEAN`), `student_id`, `year_level`, `section`, `created_at`, `updated_at`.
   - Index: `idx_users_lower_email` on `LOWER(email)`.
   - *Schema drift noted in prior DB docs:* live Neon `users.name` may be `VARCHAR(100)` vs `150` in `schema.sql`, and historical default role `'member'` existed prior to `'viewer'` standardization.
2. **`transactions`**
   - `id` (`SERIAL PK`), `type` (`'income' | 'expense'`), `amount` (`DECIMAL(12,2) > 0`), `date` (`DATE`), `user_id` (`INT NULL FK -> users(id) ON DELETE SET NULL`), `created_at`, `updated_at`.
   - Runtime DDL (`userController.js`) enforces nullable `user_id` and `ON DELETE SET NULL` FK so hard-deleting users preserves ledger entries, and purges legacy `%_deleted_%` soft-delete rows.
   - Triggers: `trg_transactions_updated_at` and `after_transaction_insert` / `update` / `delete` logging into `audit_log`.
3. **`income`**
   - `id` (`SERIAL PK`), `transaction_id` (`INT NOT NULL UNIQUE FK -> transactions(id) ON DELETE CASCADE`), `source` (`VARCHAR(255)`), `description` (`TEXT`, added by migration `001` & controller guard).
4. **`expenses`**
   - `id` (`SERIAL PK`), `transaction_id` (`INT NOT NULL UNIQUE FK -> transactions(id) ON DELETE CASCADE`), `category` (`VARCHAR(100)`), `description` (`TEXT`).
5. **`receipts`**
   - `id` (`SERIAL PK`), `expense_id` (`INT NOT NULL FK -> expenses(id) ON DELETE CASCADE`), `file_path` (`TEXT` in live DB for base64 data URIs; `VARCHAR(500)` in `schema.sql`), `original_name`, `extracted_text` *(unused)*, `uploaded_at`.
6. **`audit_log`**
   - `id` (`SERIAL PK`), `action` (`INSERT|UPDATE|DELETE`), `table_name`, `record_id`, `user_info`, `performed_at`. Trigger-populated automatically.
7. **`cash_flow_reports`** *(migration `002` + `reportController.ensureReportSchema()`)*
   - `id` (`SERIAL PK`), `title`, `file_name` (`VARCHAR(255)`, runtime DDL + unique lowercase index `uq_cash_flow_reports_file_name_lower` for non-empty filenames), `report_date` (`DATE`), `start_date` (`DATE NULL`), `end_date` (`DATE NULL`), `event_filter` (`VARCHAR(255)`), `selected_transaction_ids` (`JSONB`), `selected_sections` (`JSONB`), `signatories` (`JSONB`), `financial_snapshot` (`JSONB`), `document_json` (`JSONB`), `document_html` (`TEXT`), `status` (`'draft' | 'final'`), `created_by` (`FK -> users(id) ON DELETE SET NULL`), `created_by_name`, `updated_by` (`FK -> users(id) ON DELETE SET NULL`), `created_at`, `updated_at`.

### Views & Stored Functions (`database/schema.sql`)
- View `total_balance` (`total_income`, `total_expenses`, `remaining_balance`)
- Functions: `monthly_report(INT, INT)`, `category_breakdown(INT, INT)`, trigger helpers `update_timestamp()`, `audit_insert_fn()`, `audit_update_fn()`, `audit_delete_fn()`.

---

## 6. User Roles and Permissions
- **Stored Roles:** `'admin'` and `'viewer'` (`userController.userValidation` also accepts `'user'`). No public self-registration (`POST /api/auth/register` does not exist — removed/unused); users are created strictly by admins.
- **Public (`index.html`, `/api/health`, `/api/auth/login`, `/api/auth/avatar/:userId`):** Landing showcase, login, health ping, avatar image serving.
- **Member (`viewer`):** Read-only access to Dashboard Analytics & Financial Activity, Transaction Records (search/filter/sort/view receipts), Digital Receipts, Financial AI Assistant (personal chat persistence via `localStorage`), Profile/Password/Avatar settings (`GET /api/auth/users` for Organization Members panel).
- **Officer (`admin`):** Everything `viewer` has **plus**: Add/Edit/Delete/Bulk-Delete Transactions (`#page-add-transaction`, `#page-records`), Upload Expense Receipts, Cash Flow Report Generator (`#page-cashflow-report`), and User Management (`#page-admin`: create, edit, activate/deactivate, bulk status toggle, reset password, delete/bulk delete).
- **Important Account Safeguards (`userController.js` & `admin.js`):**
  - Admins cannot deactivate or delete **themselves** or super-admin **`id === 1`**.
  - Forced password change modal (`#force-password-modal`) triggers when `must_change_password === true`.

---

## 7. Website Pages and Navigation
1. **Landing & Login (`frontend/public/index.html`):**
   - Hero showcase with rotating 3D `JPCS logo.glb`, animated golden spotlight glow behind the coin (`glow-orb`), tagline, `"Get Started"` smooth transition into sign-in card (with borderless arrow-only back button), Performance Mode toggle. **[IMPLEMENTED AND VERIFIED earlier in session; CSS/HTML unchanged recently]**
2. **Dashboard Overview (`#page-dashboard`):**
   - 3 KPI cards (`Total Funds`, `Total Expenses`, `Remaining Balance`), Organization Members card (scroll-capped height, subtle blue dot instead of "New" pill badge on new members, hierarchy sort via `POSITION_HIERARCHY`), Financial Analytics multi-tab workspace (`Cash Flow`, `Expenses`, `Income`, `Reports`, `Financial Activity`), shared interactive Financial Date Filter calendar (+ mobile bottom-sheet modal). **[IMPLEMENTED AND VERIFIED earlier; `dashboard.js` untouched recently]**
3. **Add Transaction (`#page-add-transaction`, admin-only):**
   - Income/Expense glider switch, custom searchable dropdowns for Income Sources (with "Other" custom input) & Expense Categories (with "Other" custom input), single custom calendar picker, optional non-blocking receipt uploader (expenses only). **[IMPLEMENTED AND VERIFIED earlier]**
4. **Transaction Records (`#page-records`):**
   - Shared pill toolbar (search bar with currency match, Category/Source popover `#records-group-trigger`, Type filter popover `#filter-type-trigger`, Date Range calendar `#date-range-trigger`, admin `Select` mode toggle `#btn-records-select-mode`), 7-row paginated table (`date DESC, amount DESC, id DESC` tie-breaker so pagination has zero duplicate rows across pages), `(i)` hover tooltip for cut descriptions, bulk delete bar. **[IMPLEMENTED AND VERIFIED]**
5. **Digital Receipts (`#page-receipts`):**
   - Grid of uploaded receipt image cards opening zoomable/pannable `#receipt-modal`. **[PARTIALLY IMPLEMENTED / KNOWN ISSUE — modal metadata & broken fallback fail due to missing DOM IDs]**
6. **AI Financial Assistant (`#page-chatbot` + floating `#chat-widget`):**
   - Empty->active ChatGPT-inspired UI with white/light glassmorphism & yellow/gold glow, clickable capsule prompt chips that populate textarea (do not auto-send), `AI` vs `Ledger Engine` (`offline_only`) mode toggle, `Tools` format options (`Graph`, `Table`, `Overview`) toggled directly without `X` chips, minimalist floating full-description hover card, inline Chart.js graphs, non-destructive edit & cascade delete. *(Gemini API Usage Monitor widget & backend endpoint were **REMOVED**.)* **[IMPLEMENTED BUT NOT VERIFIED against live Gemini key in latest pass; `chatbotController.js` & `chatbot.js` tested earlier]**
7. **Cash Flow Report (`#page-cashflow-report`, admin-only):**
   - 3-stage top stepper (`1 Transactions — 2 Details — 3 Export`; no bottom Back/Continue footer buttons), responsive split view (Config left + sticky scalable Folio/Letter/A4 live Preview right on Steps 1–2), full-screen Document Preview modal with thumbnail rail & safe-centered zoom/drag-pan, Step 3 multi-page TipTap editor + DOCX/PDF/Print export, minimalist borderless Saved Reports list below. **[IMPLEMENTED AND VERIFIED (Step 1/2/toolbar/preview/backend DOCX+PDF tests); Step 3 interactive browser editing verified earlier before later Step 1/2 refinements]**
8. **Admin / User Management (`#page-admin`, admin-only):**
   - User status filter (`Active Only`/`Inactive Only`/`All Users`), search, hierarchy/name sort, desktop table + mobile card list, `Select` mode with **status mutual exclusion** (cannot mix active & inactive selections; button morphs between `Deactivate` and green `Activate`), single/bulk delete, Add/Edit/Reset Password modals. **[IMPLEMENTED AND VERIFIED]**
9. **Account Profile Drawer (`#settings-panel`):**
   - Edit name/email, change password, upload/crop 512x512 JPEG avatar (`Cropper.js`), lightbox viewer. **[IMPLEMENTED BUT NOT VERIFIED recently]**

---

## 8. Existing Features and Functions
- **Dashboard Polling & Caching:** 15-second live polling diff-checks totals and surfaces `"New Financial Activity"` toast (`dashboard.js`). Tab analytics cached in memory per filter range; invalidated on transaction mutations. **[IMPLEMENTED AND VERIFIED earlier]**
- **Dual 53-Week Financial Heatmaps:** Income (green) and Expense (red) calendars under Analytics `Financial Activity` tab (`financial-activity.js`) with synced day selection and right-hand daily list. **[IMPLEMENTED AND VERIFIED earlier]**
- **Income Category vs Description Separation:** Clean separation across DB (`income.source` + `income.description`), forms, records table, analytics, chatbot, and Cash Flow reports. **[IMPLEMENTED AND VERIFIED]**
- **Deterministic Server Pagination & Bulk Deletion:** `transactions.js` + `transactionController.js` sort by primary key (`date`/`amount`/`user_name`) plus `, t.amount DESC, t.id DESC` tie-breakers so identical-date rows never duplicate across pages. Bulk delete accepts up to 500 IDs atomically. **[IMPLEMENTED AND VERIFIED]**
- **Minimalist Description Hover Popover:** Shared `window.syncTableDescTruncation(tbodyOrId)` in `transactions.js` detects overflowing descriptions on `#records-tbody` and `#cf-picker-tbody`, adds `.chat-desc-truncate` + `(i)` icon, and displays the compact `#chat-desc-hover-modal` managed globally by `chatbot.js` (no header bar, compact dark/light frosted card, no overlapping native `title`). **[IMPLEMENTED AND VERIFIED via DOM checks + screenshot for `(i)` icon; interactive hover CSS/DOM checked in code]**
- **Preview Drag-and-Hold Pan & Wheel Passthrough:** Inline `#cf-preview-viewport` uses `overflow: hidden` (without `overscroll-behavior: contain`) so wheel scrolling while hovering the preview scrolls the page cleanly, while `bindDragPan()` pans `scrollLeft`/`scrollTop` on left-click drag across zoomed/multi-page previews (also active in Document Preview modal `#cf-expand-viewport`). **[IMPLEMENTED AND VERIFIED]**
- **Official Stationery Print/PDF/DOCX Generation:** Embeds `cashflow-template-bg.png` behind content (`word/header1.xml` in DOCX; page template underlay in PDFKit; repeating fixed header/footer chrome in TipTap/Print with `@page { size: 8.5in 13in; margin: 0; }`). Unentered Ending Cash on Hand / Bank defaults cleanly to `₱0.00` (auto-split puts Net/Total Fund into Cash on Hand first, remainder into Bank) instead of `"Not separately tracked in ledger"`. Empty selection still renders the full official template with *"There is still no record selected."* **[IMPLEMENTED AND VERIFIED]**

---

## 9. Backend and API Overview
All API routers are mounted in `backend/src/app.js`:

| Group | Base / Path | Guard | Handler / Purpose |
|---|---|---|---|
| System | `GET /api/health` | Public | DB ping (`SELECT 1`), `no-store` |
| System | `GET /dashboard` | Public | Serves `frontend/public/dashboard.html` |
| Auth | `POST /api/auth/login` | Public | Login + scrypt/bcrypt check + auto-rehash + demo user bypass |
| Auth | `GET /api/auth/me` | `auth` | Active profile lookup |
| Auth | `PUT /api/auth/profile` | `auth` | Update own `name`, `email` |
| Auth | `PUT /api/auth/password` | `auth` | Update own password |
| Auth | `PUT /api/auth/force-change-password` | `auth` | Clear `must_change_password` flag *(note duplicate fn definition in `authController.js`)* |
| Auth | `POST /api/auth/avatar` | `auth` | Upload `avatar` (multer 2MB `image/*` -> base64) |
| Auth | `DELETE /api/auth/avatar` | `auth` | Remove user avatar |
| Auth | `GET /api/auth/avatar/:userId` | Public | Serve decoded avatar binary (or SVG fallback on miss) |
| Auth | `GET /api/auth/users` | `auth` | Directory list for Organization Members (admin also sees `is_active` filter options in `/admin`) |
| Users | `POST /api/users/` | `auth + admin` | Create user (`userValidation`) |
| Users | `PUT /api/users/:id` | `auth + admin` | Update user fields & role |
| Users | `PATCH /api/users/:id/password` | `auth + admin` | Admin reset password (sets `must_change_password = true`) |
| Users | `PATCH /api/users/:id/status` | `auth + admin` | Toggle `is_active` (blocks self & `id === 1`) |
| Users | `POST /api/users/bulk-status` | `auth + admin` | Bulk activate/deactivate users |
| Users | `POST /api/users/bulk-delete` | `auth + admin` | Bulk hard delete users (preserves transactions via `SET NULL`) |
| Users | `DELETE /api/users/:id` | `auth + admin` | Hard delete single user |
| Transactions | `GET /api/transactions/dashboard/stats` | `auth` | Summary KPIs (`total_income`, `total_expenses`, `remaining_balance`) |
| Transactions | `GET /api/transactions/dashboard/chart` | `auth` | Chart time-series data |
| Transactions | `GET /api/transactions/dashboard/analytics` | `auth` | Filtered charts, breakdowns & recent lists |
| Transactions | `GET /api/transactions/categories` | `auth` | Distinct categories/sources |
| Transactions | `GET /api/transactions/` | `auth` | Paginated/filtered/sorted ledger (`page`, `limit`, `search`, `type`, `source`, `category`, `startDate`, `endDate`, `sort`, `order`) |
| Transactions | `POST /api/transactions/bulk-delete` | `auth + admin` | Atomic batch delete (up to 500 IDs) |
| Transactions | `GET /api/transactions/:id` | `auth` | Fetch single transaction |
| Transactions | `POST /api/transactions/` | `auth + admin` | Create income/expense |
| Transactions | `PUT /api/transactions/:id` | `auth + admin` | Update transaction |
| Transactions | `DELETE /api/transactions/:id` | `auth + admin` | Delete transaction |
| Receipts | `POST /api/receipts/upload` | `auth + admin` | Upload expense receipt (`5MB` JPG/PNG/WEBP -> base64) |
| Receipts | `GET /api/receipts/` | `auth` | List receipts joined with transaction/category |
| Receipts | `GET /api/receipts/:id` | `auth` | Single receipt details |
| Chatbot | `POST /api/chatbot/query` | `auth` | Financial query dispatcher (`mode`: AI or `offline_only`; history/tools context) |
| Reports | `GET /api/reports/metadata` | `auth + admin` | Ledger transactions, officers, sources, categories |
| Reports | `POST /api/reports/preview` | `auth + admin` | Build financial snapshot + ProseMirror JSON + rendered HTML |
| Reports | `POST /api/reports/export/docx` | `auth + admin` | Generate DOCX binary from live editor JSON |
| Reports | `POST /api/reports/export/pdf` | `auth + admin` | Generate PDF binary from live editor JSON |
| Reports | `GET /api/reports/` | `auth + admin` | List saved reports |
| Reports | `GET /api/reports/:id` | `auth + admin` | Load saved report draft/final |
| Reports | `GET /api/reports/:id/export/docx` | `auth + admin` | Export saved report DOCX |
| Reports | `GET /api/reports/:id/export/pdf` | `auth + admin` | Export saved report PDF |
| Reports | `POST /api/reports/` | `auth + admin` | Save new report (unique `file_name` check) |
| Reports | `PUT /api/reports/:id` | `auth + admin` | Update saved report |
| Reports | `DELETE /api/reports/:id` | `auth + admin` | Delete saved report |

### Environment Variable Names Needed (`.env` keys only — NO secret values)
- `PORT`, `NODE_ENV`, `FRONTEND_URL` *(currently unused in `cors`)*
- `DATABASE_URL` *(primary Neon Postgres connection string)*, `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME`, `DB_PORT` *(legacy/unused by `db.js`)*
- `JWT_SECRET`, `JWT_EXPIRES_IN` *(currently hardcoded `24h` in `authController.js`)*
- `GEMINI_API_KEY`, plus optional overrides `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`
- Optional Identity Verification module: `IDENTITY_VERIFICATION_ENABLED` (`true`/`false`), `IDENTITY_VERIFICATION_ENCRYPTION_KEY`, `IDENTITY_FACE_MAX_DISTANCE` (`0.60`), `IDENTITY_NAME_MIN_SCORE` (`0.75`)

---

## 10. AI and External Integrations
- **Chatbot Engine (`chatbotController.js` + `financialAnalysisService.js`):**
  - Supports Tagalog/Taglish & English financial queries (11 intents: balance, monthly/range cashflow, top expenses, category/source breakdown, SIKLAB/event queries, item searches, comparisons, etc.).
  - Queries PostgreSQL live for grounded financial facts before calling Google Gemini (`v1beta`, 20s timeout, fallback cascade `gemini-3.1-flash-lite` -> `gemini-flash-lite-latest` -> `gemini-3.5-flash-lite` -> `gemini-3.5-flash` -> `gemini-3.8-flash`).
  - Stops retry cascade immediately on HTTP `429` (`rate_limit`); triggers client-side `#ai-unavailable-modal` letting users switch to `"Use Automated Report"` (`offline_only` Ledger Engine).
- **Gemini AI Usage / Quota Monitor:** **REMOVED OR SUPERSEDED.** All frontend widget UI and backend quota routes were completely removed at `U[5720]`; ignore mentions in `README.md`.

---

## 11. UI/UX Design Standards
- **Theme:** Dark espresso/chocolate & bronze-gold aesthetic (`variables.css`): gold accent `#d9a441` / `var(--gold)`, warm muted helper text, subtle frosted glass cards (`rgb(13 9 4 / 60%)`, `backdrop-filter`). Performance Mode disables 3D canvases, costly blurs/glows, and animations (`body.perf-mode` / `performance-manager.js`).
- **Latest Approved Minimalist UI Standards (DO NOT REGRESS):**
  1. **Cash Flow Report Top Chrome:** Show `"Cash Flow Report"` + inline stepper (`✓ Transactions — 2 Details — 3 Export`) with **no subtitle** under the heading and **no pill backdrop** around the stepper. On **Step 3 (`#cf-stage-edit.active`)**, hide the `"Cash Flow Report"` title and **center the stepper horizontally**.
  2. **Cash Flow Step 1 (Select Transactions) + Transaction Records (`#page-records`) Unification:**
     - Both share `.premium-table-container`, `.data-table`, `.bulk-select-check`, `.row-selected`, pill `.cf-picker-search`, pill Category/Source popover, and pill filter/date popovers (`components.css`).
     - `#cf-picker-table` intentionally **removes the `Type` column** (`5` columns total) and **colors `Amount` green (`var(--success)`) for income / red (`var(--danger)`) for expense** instead. `Date` (`132px`) and `Category / Source` (`186px`) use `overflow: visible; text-overflow: clip; max-width: none` so dates (`May 24, 2026`) and categories (`Food & Beverages`, `CATEGORY / SOURCE`) **never cut off**.
     - `#records-table` retains its `Type` badge column and white bold amounts. Sort listeners in `transactions.js` MUST stay scoped strictly to `#records-table th.sortable` (not `.data-table th.sortable` globally) so they don't collide with `#cf-picker-table`.
     - Description truncation on both tables reuses `window.syncTableDescTruncation()` + minimalist `#chat-desc-hover-modal` (`padding: 8px 12px`, no header bar, no overlapping native `title`).
  3. **Cash Flow Step 2 (Report Details):**
     - Minimalist borderless stacked sections (`Details`, `Balances`, `Signatories`) with 12px gold uppercase section headings — **zero nested bordered cards, zero dashed boxes**.
     - Progressive disclosure toggles (`Beginning cash` reveals 3-col Total/On hand/On bank; `Split ending cash manually` reveals 2-col On hand/On bank; `Target Total Fund` stays small muted helper text; `+ Add adviser` reveals Adviser row via `#cf-sig-adv-enabled`). `"Load officers"` is a plain right-aligned gold text link.
     - **Removed** bottom Back/Continue action bar & gradient fade — stage navigation happens strictly via the top stepper tabs!
  4. **Signatories Format:** Centered/grouped `"Noted by:"` header above President + Adviser (`Prepared by`, `Audited by`, `Noted by:` line over President & Adviser).
  5. **Saved Reports (`#cf-history-section`):** Borderless hairline-separated minimalist section with 5 columns (`Name` with optional title subtitle, `Date`, `Records`, `Saved`, `...` `more-horizontal` menu), right-aligned refresh icon button, clean `"No saved reports yet"` empty state.
  6. **Preview & Document Preview Modal:**
     - Shows full JPCS stationery preview even with 0 selected transactions (*"There is still no record selected."*) + `"No records yet"` muted header status; `"Loading preview..."` is plain centered muted text (no dashed box).
     - Inline preview `#cf-preview-viewport` uses `overflow: hidden` so hovering + wheel scrolling scrolls the page; click-and-hold drags to pan (`bindDragPan`).
     - Document Preview modal (`#cf-preview-expand-modal`) has padded `.cf-expand-header` (`12px 18px`) and `.cf-expand-single-slot { margin: auto; }` inside flex column stretch so zooming in/out always stays horizontally centered instead of snapping left.
  7. **Asset Cache-Busting Rule:** Whenever editing JS/CSS, always bump `?v=...` query params in `dashboard.html` (or `index.html`) AND tell the user to **`Ctrl + Shift + R`**.
  8. **Theme Toggle Note:** Partial `[data-theme="light"]` chatbot CSS rules exist in `dashboard.css`, but there is **no UI light-mode switcher**; keep dark gold/brown as the active design system.

---

## 12. Mobile and Responsive Requirements
- **Breakpoints Verified Across CSS:** `1400px`, `1200px`, `1100px`, `1024px`, `980px`, `960px`, `900px`, `768px`, `640px`, `600px`, `560px`, `480px`, plus `(hover: hover) and (pointer: fine)`, `(hover: none), (pointer: coarse)`, `prefers-reduced-motion`, and `@media print`.
- **Key Mobile Behaviors (`<= 980px` / `<= 768px` / `<= 560px`):**
  - Sidebar turns into slide-out drawer (`84vw`, max `280px`).
  - 3D WebGL backgrounds/coins and heavy glow effects are skipped on mobile / Performance Mode.
  - `#page-admin` & Cash Flow Saved Reports switch from tables to stacked cards (`.admin-users-cards`, `.cf-history-cards`).
  - Cash Flow Step 1 shows mobile `Config` / `Live Preview` switcher (`cf-mobile-pane-bar`), Step 2 stacks preview below form (non-sticky) and collapses multi-column grids to 1 column below `560px`, Step 3 scales paper width proportionally with fluid header/footer chrome.
  - `@media print` forces `@page { size: 8.5in 13in; margin: 0; }`, hides all UI chrome, and prints clean white pages without side margins or shadow artifacts.

---

## 13. Implemented Changes
All major changes implemented across this session (now committed at `c52aa40` on `master`):
1. **Analytics & Dashboard (`dashboard.js`, `financial-activity.js`, CSS):** Multi-tab analytics, dual 53-week GitHub-style heatmaps in `Financial Activity` tab, interactive date range calendars (+ mobile modal), Performance Mode toggle, fixed member panel scroll height & blue dot indicator for new members, removed broken "View Details" links, notification bell & topbar search bar.
2. **Landing Page 3D & Auth Perf (`index.html`, `login-3d.js`, `authController.js`, `password.js`):** 3D `JPCS logo.glb` coin front rotation + cursor tilt + animated golden glow behind coin, smooth hero->login transition, `crypto.scrypt` password hashing + automatic login rehash + faster auth flow.
3. **Income Category/Description Separation (`transactionController.js`, `migrations/001_*.sql`, `transactions.js`, `chatbotController.js`, `financialAnalysisService.js`):** Separated `income.source` and `income.description` end-to-end; added custom "Other" option & unified dropdown scrollbars in Add Transaction; auto-apply filters cleanly in Records.
4. **Chatbot Redesign (`chatbot.js`, `dashboard.css`):** Restyled to ChatGPT-inspired layout with white/light glassmorphism + yellow/gold glow, pill tool toggles without `X`, `Overview` toggle replacing list mode, suggested prompts pasted into textarea instead of auto-sent, minimalist hover description modal (`no header`), **completely removed Gemini AI Usage widget & monitoring code**.
5. **Bulk Selection, Admin Mutual Exclusion & Pagination Fix (`transactions.js`, `admin.js`, `transactionController.js`, `userController.js`, `components.css`):** Added explicit `Select` mode toggle button -> revealed checkboxes + bulk Delete (Transactions) and Activate/Deactivate/Delete (Admin) with status mutual exclusion (active vs inactive cannot be mixed); fixed duplicate rows across Records pages using deterministic `amount DESC, id DESC` tie-breakers.
6. **Cash Flow Report Complete Generator + Redesign (`cashflow-report.js`, `cashflow-report.css`, `reportController.js`, `reportFinancialService.js`, `reportExportService.js`, TipTap vendor bundle):**
   - Built full backend snapshot/model/DOCX/PDF pipeline (`cash_flow_reports` table + unique `file_name`), Step 3 multi-page TipTap editor, clean `@page` print rules.
   - Redesigned Step 1 (pill search/filter/type toolbar copied across to Transaction Records, shared `.premium-table-container`, sortable `Date` & `Amount`, Type column removed & Amount colored green/red, Date/Category never clipped, cut descriptions get `(i)` tooltip modal).
   - Redesigned Step 2 into minimalist borderless sections (`Details`, `Balances` progressive toggles, `Signatories` with `Noted by:` President + Adviser layout, removed bottom Back/Continue bar), centered Step 3 stepper, minimalist `"Loading preview..."` text, minimalist borderless Saved Reports, fixed inline Preview wheel passthrough + drag-and-hold panning (`bindDragPan`), and fixed Document Preview modal centered zoom + left header padding (`12px 18px`).
7. **Critical Startup Bug Fixed (`dashboard.html`, `app.js`, `dashboard.css`):** Removed conflicting `custom-dropdown` class from `#date-range-picker-dropdown` and added null guard in `initCustomDropdowns()` so `initApp()` no longer throws `TypeError` and cleanly runs `initAdmin()` (restoring User Management list).
8. **Optional Detachable Identity Verification Module (`IDENTITY_VERIFICATION_MODULE.md`):**
   - Added isolated optional ID OCR (`tesseract.js` + `sharp`, modular adapters for PhilSys National ID & Philippine Driver's License) and live webcam face comparison (`@vladmandic/face-api` + `@tensorflow/tfjs-backend-wasm`, comparing live capture strictly against the encrypted ID photo) without touching core login, permissions, or `users`/financial tables.
   - Added 4 isolated PostgreSQL tables via `database/migrations/003_create_identity_verification_tables.sql` (and `rollback_003_identity_verification_tables.sql`), AES-256-GCM encryption at rest (`cryptoVault.js`), clickable Verified badges with strict owner/admin/viewer RBAC, user-initiated removal & admin revocation, and full disable/removal support (`IDENTITY_VERIFICATION_ENABLED=false`, documented in `IDENTITY_VERIFICATION_MODULE.md`).

---

## 14. Pending Features and Improvements
1. **Fix Digital Receipts Modal Bug (`receipts.js` vs `dashboard.html`):** **[KNOWN ISSUE / PENDING FIX]** Add `#receipt-modal-info` and `.receipt-modal-image-area` (or update `receipts.js:130,175,194` to match `dashboard.html:1676-1682`) so receipt metadata and image-load error fallbacks work.
2. **Fix/Align `vercel.json` Deployment Routing (if deploying to Vercel):** **[KNOWN ISSUE]** `vercel.json` currently rewrites `/css/*` and `/js/*` to nonexistent `frontend/src/css/$1` and `frontend/src/js/$1` instead of `frontend/public/...`.
3. **Interactive Verification of Modal Zoom + Hover Modal + Live Gemini Chatbot:** **[REQUESTED / RECOMMENDED VERIFY]** Visual/E2E click-through in a real browser checking expanded Document Preview zoom in/out centering, drag-pan feel across Step 1/2, Admin Panel live render after hard refresh, Receipt modal, and Step 3 DOCX/PDF save + export cycle end-to-end.
4. **Code Hygiene / Dead File Cleanup (only if requested):** **[OPTIONAL CLEANUP]**
   - Duplicate `forceChangePassword` declaration in `backend/src/controllers/authController.js:134` & `:222`.
   - Unused OCR files (`backend/src/utils/ocrParser.js`, `backend/eng.traineddata`, `backend/test.png`) and unused `mysql2` dependency.
   - Stale docs (`README.md`, `docs/API.md`, `docs/SYSTEM_DESIGN.md` still reference MySQL, `register`, Tesseract, Cloud Monitoring).
   - Remove hardcoded `demo@test.com` / `demo123` `id: 0` bypass and hardcoded `'pondosync_secret_fallback_123'` JWT fallback before strict production hardening.

---

## 15. Known Bugs and Limitations
1. **`receipts.js` Missing DOM Targets:** **KNOWN ISSUE.** `receipts.js:130,175,194` queries `#receipt-modal-info` and `.receipt-modal-image-area`, neither of which exists in `dashboard.html:1676-1682`, breaking receipt metadata display and error fallback in `#receipt-modal`.
2. **`vercel.json` Stale `frontend/src/*` Paths:** **KNOWN ISSUE.** Routes `/css/(.*)` -> `frontend/src/css/$1` and `/js/(.*)` -> `frontend/src/js/$1`, which do not exist on disk (`frontend/public/` holds them). *(Render / Express monolith serves `frontend/public/` cleanly.)*
3. **Insecure Auth Fallbacks & Demo Account (`id: 0`):** **KNOWN ISSUE.** `auth.js` and `authController.js` fall back to `'pondosync_secret_fallback_123'` if `JWT_SECRET` is missing; `demo@test.com` / `demo123` issues an admin token with `id: 0` without DB backing (transactions/receipts using `id: 0` must guard FKs; `reportController` maps `<= 0` to `NULL`). Also `JWT_EXPIRES_IN` `.env` var is ignored (hardcoded `'24h'`), `FRONTEND_URL` is unused (`cors({ origin: '*' })`), and no Express rate limiting exists.
4. **Duplicate Controller Function:** `forceChangePassword` is declared twice in `backend/src/controllers/authController.js` (`:134` and `:222`); JS exports the second definition.
5. **Base64 Blobs in Postgres:** Avatars (`users.avatar_data`) and receipts (`receipts.file_path`) store base64 strings directly inside PostgreSQL rather than external object storage.
6. **External/Static Test Gaps:** `tests/frontend/` is empty (`.gitkeep` only); existing frontend verification scripts live outside git inside Antigravity scratch storage (`verify_empty_preview.js`, `verify_bulk_select.js`, `render_step2_preview.js`) using VM/DOM harnesses + Neon/localhost API calls rather than full Playwright interactive browser E2E.
7. **Browser Hard Refresh Required After Edits:** Aggressive browser caching of static CSS/JS requires bumping `?v=` query strings in `dashboard.html` / `index.html` and telling the user **`Ctrl + Shift + R`**.

---

## 16. Important Development Decisions
1. **No Frontend Build Step / Bundler Added:** Keep pure `frontend/public/` static files + prebuilt TipTap vendor bundle (`tiptap-editor.bundle.js`). Do not introduce Vite/Webpack/React unless explicitly requested.
2. **Scoped CSS & Shared Components:** Reuse existing tokens (`variables.css`) and shared styles (`.premium-table-container`, `.data-table`, `.bulk-select-check`, `.cf-picker-*` popovers, `.records-desc-wrap` + `window.syncTableDescTruncation`, `#chat-desc-hover-modal`) instead of duplicating page-specific styles.
3. **No Auto-Migrations in `db.js`:** Runtime DDL fixes stay idempotently inside controller startup guards alongside SQL scripts in `database/migrations/` unless user specifically asks for a migration overhaul.
4. **Selective Cash Flow Snapshots Must Never Mutate Ledger:** Cash Flow Report creation/editing only reads selected transaction IDs and stores frozen JSON/HTML snapshots in `cash_flow_reports`; PostgreSQL `transactions`, `income`, and `expenses` remain untouched.
5. **Status & Branch Discipline:** Primary branch is `master` (NOT `main`). Keep `user_id ON DELETE SET NULL` for user deletions so historical financial transactions are never lost. Never expose secrets; keep PowerShell syntax (`;` with `$LASTEXITCODE` checks instead of `&&` where needed on Windows PowerShell).
6. **Respect Low-Overhead Testing:** User explicitly prefers targeted, low-token verification (run syntax checks + affected tests/checks cleanly without bloated multi-round browser harnesses unless visual verification is actually needed).

---

## 17. Files and Directories That Matter
- **Root:** `package.json`, `vercel.json`, `.gitignore`, `.env` *(secret values — do NOT inspect/print values)*, `PondoSync_Complete_System_Documentation.md` *(snapshot from `2026-11-30`)*, `IDENTITY_VERIFICATION_MODULE.md` *(detachable module guide & removal steps)*
- **Frontend Entry & Config:** `frontend/public/index.html`, `frontend/public/dashboard.html`, `frontend/public/js/config.js`, `frontend/public/js/api.js`, `frontend/public/js/app.js`, `frontend/public/js/performance-manager.js`
- **Frontend Feature JS:** `frontend/public/js/dashboard.js`, `financial-activity.js`, `transactions.js`, `receipts.js`, `chatbot.js`, `admin.js`, `cashflow-report.js`, `identity-verification.js` *(optional)*, `login-3d.js`, `dashboard-3d.js`, `vendor/tiptap-editor.bundle.js`
- **Frontend CSS:** `frontend/public/css/variables.css`, `base.css`, `layout.css`, `components.css`, `dashboard.css`, `financial-activity.css`, `cashflow-report.css`, `identity-verification.css` *(optional)*, `landing.css`, `glass-card.css`, `animations.css`, `avatar.css`, `skeletons.css`
- **Backend Core:** `backend/src/server.js`, `backend/src/app.js`, `backend/src/config/db.js`, `backend/package.json`
- **Backend Middleware & Utils:** `backend/src/middleware/{auth,adminOnly,roleCheck}.js`, `backend/src/utils/{password,helpers,ocrParser}.js`
- **Backend Routes & Controllers:** `backend/src/routes/*`, `backend/src/controllers/{auth,user,transaction,receipt,chatbot,report}Controller.js`
- **Optional Detachable Module:** `backend/src/modules/identityVerification/{config,utils,adapters,services,controllers,routes}/*`
- **Backend Services & Stationery:** `backend/src/services/{financialAnalysisService,reportFinancialService,reportExportService}.js`, `backend/src/assets/cashflow-template-bg.png`
- **Database & Tests:** `database/schema.sql`, `database/migrations/{001_separate_income_category_description.sql,002_create_cash_flow_reports.sql,003_create_identity_verification_tables.sql,rollback_003_identity_verification_tables.sql}`, `tests/backend/{cashFlowReport.test.js,financialChatbot.test.js,identityVerification.test.js}`

---

## 18. Testing and Verification Status
*Note: Only `npm` scripts `dev` / `start` exist; there is no `npm test` script.*

| Suite / Check | Last Run Timing vs Current State | Result Reported | Scope & Notes |
|---|---|---|---|
| `tests/backend/identityVerification.test.js` | Ran after final edit (`task-335`) | **36 Passed, 0 Failed** | Unit + live Neon DB + Tesseract OCR + WASM face matching + RBAC + removal + `IDENTITY_VERIFICATION_ENABLED=false` toggle |
| `tests/backend/cashFlowReport.test.js` | Ran after final edit (`task-335`) | **32 Passed, 0 Failed** | Real Express HTTP + Neon DB + RBAC + snapshot math + DOCX XML + PDF header checks |
| `tests/backend/financialChatbot.test.js` | Ran during current session | **26 Passed, 0 Failed** | Live Neon DB + Gemini API + intent routing + math accuracy |
| Playwright E2E `verify_iv_browser.py` | Ran after final JS/WASM fix (`task-330`) | **Passed (0 console/page/404 errors)** | Verified login, navigation, Settings Identity Verification wizard, mock PhilSys OCR scan, Step 3 camera UI, Admin button, and `IDENTITY_VERIFICATION_ENABLED=false` |
| `node --check` (all backend & frontend JS files) | Passed after edits | **Passed** | Syntax valid across modified & newly added JS files |

---

## 19. Instructions for the Next Chat
1. **Start Here:** Read `PROJECT_HANDOFF.md` in full before inspecting any application code, then read **only** the specific files relevant to the user's new request.
2. **Trust Source Code Over Old Docs:** `README.md`, `docs/*.md`, and even the `2026-11-30` `PondoSync_Complete_System_Documentation.md` lag behind `c52aa40` in key areas (41 endpoints, scrypt hashing, Step 1–3 Cash Flow redesign, removed Gemini usage widget). Verify in code before acting.
3. **Protect Existing UI Decisions:** Never re-add Step 2 card boxes/dashed borders/Back-Continue footer buttons, the Cash Flow `Type` pill column, the bordered Saved Reports card, the bordered preview loading box, the `Full Description` tooltip header, or `custom-dropdown` on `#date-range-picker-dropdown`. Keep `transactions.js` sort listeners scoped strictly to `#records-table th.sortable`.
4. **Verify Tactically:** Run `node --check` on edited frontend JS, run `node tests/backend/cashFlowReport.test.js` / `financialChatbot.test.js` when touching backend/chatbot/reports, keep testing token/cost lean, bump `?v=` query strings in `dashboard.html`/`index.html` after CSS/JS edits, and remind the user to press `Ctrl + Shift + R`.
5. **Update Handoff:** Whenever major architecture, database, or UI decisions change, keep `PROJECT_HANDOFF.md` updated.

