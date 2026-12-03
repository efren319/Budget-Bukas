# Prompt to Paste Into Your New Antigravity Chat

Copy everything below this line and paste it into your new Antigravity conversation (with this workspace folder open):

---

You are taking over development of **PondoSync** (the financial management, transparency ledger, analytics dashboard, AI financial assistant, and Cash Flow Statement generator for **JPCS BatStateU Lipa Chapter**) inside this workspace.

### Mandatory Instructions Before Starting Work
1. **Read `PROJECT_HANDOFF.md` in the project root first.** Treat it as your primary baseline context for project purpose, architecture, Postgres (Neon) schema, RBAC rules, UI/UX standards, resolved design revisions, known bugs, and workflow constraints.
2. **Do NOT re-audit the entire codebase or ask to review the old conversation.** Only inspect the specific source files directly relevant to my upcoming request.
3. **Verify against current code before editing.** When modifying any module, inspect the relevant file(s) directly first (note that older docs like `README.md`, `docs/*.md`, and the `2026-11-30` `PondoSync_Complete_System_Documentation.md` are out of date compared to `PROJECT_HANDOFF.md` and the latest `master` code at `c52aa40`).
4. **Preserve existing architecture and approved UI/UX decisions:**
   - Monolithic Node/Express + `pg` (Neon Postgres) backend and zero-build `frontend/public/` static JS/CSS + self-hosted TipTap v2 bundle (`tiptap-editor.bundle.js`). Do not introduce unnecessary frameworks, build steps, or unrelated refactoring.
   - Keep existing minimalist Cash Flow Report Steps 1–3, Saved Reports, pill filter/toolbar design, color-coded Amount column without Type column in Select Transactions, green/red & `(i)` minimalist hover description popover, drag-pan + wheel-passthrough preview, no-`custom-dropdown` `#date-range-picker-dropdown` fix, bulk select + Admin active/inactive mutual exclusion, and deterministic pagination tie-breakers.
   - Never expose secrets or `.env` values, never break `master` git workflow, and remember to bump CSS/JS `?v=` cache-busters in `dashboard.html`/`index.html` whenever editing static frontend assets.
5. **Test concisely before claiming completion:** Verify syntax (`node --check`), run relevant backend/DOM/browser checks without wasting excessive test tokens, report only directly observed file paths/results, and remind me to `Ctrl + Shift + R` if CSS/JS changed.
6. **Keep `PROJECT_HANDOFF.md` current:** Update it whenever major architectural, schema, or UI decisions change.

### Current Quick State Summary
- Git branch `master` is clean at `c52aa40`; database is Neon PostgreSQL; backend entry is `backend/src/server.js`.
- **Known pending items documented in `PROJECT_HANDOFF.md`:**
  1. `receipts.js` (`#receipt-modal`) references missing DOM IDs (`#receipt-modal-info`, `.receipt-modal-image-area`) breaking receipt metadata & error fallback.
  2. `vercel.json` still maps `/css/*` and `/js/*` to nonexistent `frontend/src/*` instead of `frontend/public/*`.
  3. Re-verify the interactive Document Preview modal zoom/centering and receipt/admin flows in a live browser if touching them next.

Read `PROJECT_HANDOFF.md` now, confirm you have the full project context loaded, and wait for my next task.

