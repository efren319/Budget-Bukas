# PondoSync Paper–System Consistency Audit

**Audit date:** December 5, 2026
**System reviewed:** C:\Users\efren\Downloads\CODES\jpcs finance web  
**Paper reviewed:** C:\Users\efren\Downloads\IT-313-Midterm-Proposal-FINAL-Group 1.docx

## 1. Executive Summary

**Verdict: the paper is only partially aligned with the current system and needs substantive corrections before final submission or defense.** The core financial prototype is implemented, but several requirements and diagrams describe features or permissions that the source does not provide. Chapter 4 presents screenshots and narrative as results without enough test evidence to substantiate its claims.

Highest-priority findings:

1. Figure 04 is an unrelated school billing/inventory diagram, not a PondoSync DFD.
2. The IPO includes budgets, budget status/calculations, and forecasts, but no matching module, table, or route was found.
3. The application enforces account roles admin/viewer, not permissions based on President, Finance Officer, or organizational position.
4. Backend code retrieves and calculates financial values; Gemini explains retrieved results. The offline Verified Ledger Engine is deterministic code, not AI.
5. Receipt uploads link to expenses, not income, and receipt OCR is not called by the receipt flow. The report builder exports DOCX/PDF but is not a general catalog of reusable templates for arbitrary periods.
6. Chapter 4 says testing was performed while Chapter 5 recommends future testing. The supplied paper does not include test cases/results, performance measures, or a completed usability survey.
7. A default-enabled identity verification module exists in the current code, but the paper omits it. It handles government ID and face data and should not be silently included in the finance system’s evaluated scope.
8. README, API, and system-design documentation contain stale descriptions of MySQL, officer/member roles, local chatbot pattern matching, and receipt OCR.

This audit did not run the application, query the hosted database, test a deployed site, or execute test scripts. Source code presence is evidence of an implementation path, not proof that each feature works in the current deployment.

### Change labels

- **ADD:** Add missing implementation details, evidence, limitations, or diagrams to the paper.
- **MODIFY:** Correct inaccurate or incomplete statements.
- **REMOVE:** Remove unsupported/out-of-scope claims and diagrams.
- **RETAIN:** Keep claims that match the inspected source, with appropriate limits.

## 2. Files and Documents Inspected

### Paper and supporting material

- Attached IT-313-Midterm-Proposal-FINAL-Group 1.docx, containing Chapters 1–5, figures, requirements tables, references, a presentation section, and a course rubric. It is the latest supplied PondoSync paper reviewed here despite “Midterm Proposal” in its filename.
- Older IT-313-Midterm-Proposal-FINAL.docx, treated as a course template/example rather than the current PondoSync paper.
- Prior-year Pondo sync\PondoSync - ADMS project .docx, treated as background for the inherited system rather than authority for the current implementation.
- Pasted task instructions supplied with the audit.

Paper paragraph references below use zero-based paragraph indexes from DOCX text extraction (for example, P31). They are pointers into this supplied file, **not Word page numbers**.

### Source and project documentation

Relevant files under the PondoSync repository were inspected: frontend/public/index.html, frontend/public/dashboard.html, frontend/public/js/; backend/package.json, frontend/package.json, backend/src/server.js, backend/src/app.js, backend/src/config/db.js; authentication, user, transaction, receipt, chatbot and report routes/controllers/services; database/schema.sql and migrations; vercel.json; README.md; docs/API.md; docs/SYSTEM_DESIGN.md; PROJECT_HANDOFF.md; IDENTITY_VERIFICATION_MODULE.md; PondoSync_Complete_System_Documentation.md; and tests/backend/.

The existing backend test files were inspected but not executed. The current working tree already contained modified source and documentation files before this audit. The audit reflects that working tree and did not edit those files.

### Visual review limitation

The Word rendering workflow could not run because LibreOffice soffice.exe was unavailable. Embedded images were extracted and reviewed, including the IPO, context diagram, DFD, ERD, and Chapter 4 screenshots. Page layout, pagination, and figure placement could not be verified through a rendered Word/PDF copy.

## 3. Actual System Overview

The code implements a browser-based financial management prototype with a static HTML/CSS/JavaScript frontend, an Express API, and PostgreSQL persistence.

- **Accounts:** admin and viewer roles. No backend authorization rule grants permissions by President, Treasurer, Finance Officer, adviser, or other position.
- **Transactions:** a parent transactions record stores type, amount, date, and user association. Income/expense details are in child tables. Admin-only endpoints create, update, and delete; authenticated viewers can read permitted financial data.
- **Receipts:** admins upload image receipts linked to an expense row. Uploaded bytes are stored as a base64 data URI in receipts.file_path. Authenticated users can list/view images. The inspected receipt flow does not call OCR.
- **Dashboard:** summaries, charts, filters, activity and transaction views. Chart.js is loaded in the dashboard.
- **Chatbot:** supported finance intents retrieve/calculate values through financialAnalysisService.js. When a Gemini key is configured, Gemini generates wording. When Gemini is unavailable or offline mode is selected, the Verified Ledger Engine formats a deterministic response from retrieved data. Chatbot routes are read-only.
- **Cash-flow reports:** admin-only preview, save/edit, saved report management, DOCX/PDF export, and browser print. The editor uses a Tiptap bundle. This is a structured report builder, not evidence of a general-purpose reusable template library.
- **Audit trail:** database triggers write transaction INSERT/UPDATE/DELETE events to audit_log. This is not a complete audit of user-management, report, or identity-verification actions.
- **Identity verification:** mounted unless IDENTITY_VERIFICATION_ENABLED is explicitly false. Supports PhilSys IDs and Philippine driver’s licenses, OCR, account-name comparison, live face capture, encrypted ID details/documents, face-match results, verified badge and user removal. The paper omits this module.
- **Deployment:** Vercel configuration and PostgreSQL DATABASE_URL configuration exist. Hosting provider, live schema, secrets, and successful deployed behavior were not independently verified.

## 4. Verified Technology Stack

| Area | What source supports | Evidence |
|---|---|---|
| Frontend | Static HTML/CSS/vanilla JavaScript; page scripts in frontend/public/js/ | frontend/public/dashboard.html; frontend/public/js/ |
| Charts/assets | Chart.js 4.4.4, Lucide CDN, Three.js 0.160.0 references | frontend/public/dashboard.html:59-76 |
| Backend | Node.js and Express 4 REST API; exact Node runtime version is not pinned | backend/package.json; backend/src/server.js; backend/src/app.js |
| Database | PostgreSQL using pg and DATABASE_URL. db.js wraps PostgreSQL calls with MySQL-style placeholders. | backend/src/config/db.js:3-5, 29-38 |
| Authentication | JWT with 24-hour expiry; bcryptjs password hashing/verification utility | backend/src/controllers/authController.js; backend/src/middleware/auth.js; backend/src/utils/password.js |
| AI | Google Gemini REST generateContent when GEMINI_API_KEY is configured; deterministic fallback | backend/src/controllers/chatbotController.js:827-914, 950-958 |
| Report export | DOCX via docx; PDF via pdfkit; browser print in report UI | backend/src/services/reportExportService.js:312-354, 463-476 |
| Image processing | Multer memory upload and Sharp for receipt thumbnails and identity-image preprocessing | backend/src/controllers/receiptController.js:5-27, 97-125 |
| ID OCR/face | Tesseract.js + Sharp in identity flow; YuNet/SFace face comparison using Python/OpenCV worker | backend/src/modules/identityVerification/adapters/sharedOcrParser.js; services/faceMatchingService.js |
| Hosting config | Vercel routing config exists; deployment success unverified | vercel.json; backend/src/server.js |

**Documentation correction:** mysql2 remains listed in backend/package.json, but the database connector uses pg. Do not document MySQL as the current database. A MySQL-style query wrapper does not change the underlying database.

## 5. Actual Features and Functionality

### Present in inspected source

- Login for provisioned accounts, forced temporary-password change, profile/password/avatar endpoints, admin account management, activation/deactivation and bulk user actions.
- Income/expense CRUD, validation, filtering, dashboard/analytics data, transaction audit triggers and transaction creator-name snapshots.
- Expense receipt image upload, listing, thumbnail generation and viewing.
- Dashboard summaries and charts.
- Finance chatbot with intent extraction, database-backed financial retrieval/calculation, Gemini explanation when configured, and deterministic offline engine.
- Admin-only cash-flow report preview, save/edit/list/delete, snapshots, DOCX/PDF export and browser print.
- Optional identity verification for PhilSys ID and Philippine driver’s license with consent capture, OCR/name match, face inspection/comparison, encrypted ID data, verified status/badge and user removal.

### Not found or not substantiated

- Budget-limit tracking, budget-comparison/status features, forecasting or overdue reminders.
- Receipt OCR called by receipt upload/view endpoints.
- Organizational-position authorization.
- A report-template catalog independent of selected records.
- Test or survey results substantiating Chapter 4’s claim that testing was performed.
- Proof that the deployed application uses the inspected code/schema.

## 6. Paper-to-System Traceability Matrix

Statuses use the requested terms: **MATCH**, **PARTIALLY MATCH**, **MISMATCH**, **MISSING FROM SYSTEM**, **MISSING FROM PAPER**, **PLANNED**, **UNVERIFIED**.

| ID | Paper requirement / feature | Paper location | Actual implementation and evidence | Status | Recommended action |
|---|---|---|---|---|---|
| FR-01 | Login and required temporary password change | Chapter 3 requirements | Login and force-change routes exist; accounts are admin-created. authRoutes.js; authController.js | MATCH | RETAIN; describe provisioned accounts rather than public sign-up. |
| FR-02 | Admin and viewer permissions | Chapter 3; P52; P187 | Backend gates writes/reports/user management by admin; reads allow authenticated viewers. Positions are not permission checks. transactionRoutes.js; reportRoutes.js; userRoutes.js | PARTIALLY MATCH | MODIFY to account-role-based access. |
| FR-03 | Admin account management | Chapter 3 requirements | Admin-only create/edit/password/status/bulk/delete routes. backend/src/routes/userRoutes.js | MATCH | RETAIN with admin terminology. |
| FR-04 | Profile and avatar management | Chapter 3 requirements | Profile, password and avatar endpoints exist. authRoutes.js; authController.js | MATCH | RETAIN; accurately describe privacy/access. |
| FR-05 | View/manage income and expenses | Chapter 3 requirements | Parent transaction plus income/expense child records; admin-only mutations; authenticated reads. transactionRoutes.js; transactionController.js | MATCH | RETAIN. |
| FR-06 | Income source, description, amount, date | Chapter 3 requirements | Income details and transaction fields stored separately and queried together. schema.sql; transactionController.js | MATCH | RETAIN. |
| FR-07 | Expense category, description, amount, date | Chapter 3 requirements | Expense details and transaction fields stored separately and queried together. schema.sql; transactionController.js | MATCH | RETAIN. |
| FR-08 | Dashboard summaries and analytics | Chapter 3; P88 | Dashboard data and chart/analytics routes exist. transactionRoutes.js; transactionController.js; dashboard.js | MATCH | RETAIN; support usability/performance claims with results. |
| FR-09 | Upload/view receipts for financial records | Chapter 3; P199 | Upload/list/thumbnail/view exist, but receipts link only to expenses. No receipt OCR call found. receiptRoutes.js; receiptController.js:31-70, 79-154 | PARTIALLY MATCH | MODIFY to expense-only support; REMOVE operational OCR claims unless implemented/tested. |
| FR-10 | Generate cash-flow reports from transactions | Chapter 3; P50 | Admin-only preview/save/edit of selected transaction set with saved snapshot/document. reportRoutes.js; reportController.js; reportFinancialService.js | MATCH | RETAIN; explain selected-record workflow. |
| FR-11 | Export reports as PDF and DOCX | Chapter 3 | Source exports DOCX and PDF; UI provides print. reportRoutes.js; reportExportService.js; cashflow-report.js | MATCH | RETAIN; do not claim Excel export. |
| FR-12 | AI-assisted financial analysis via Gemini | Chapter 3; P49; P202 | Code retrieves/calculates values, Gemini explains if configured. It is a chatbot, not a separate Gemini calculation engine. chatbotController.js; financialAnalysisService.js | PARTIALLY MATCH | MODIFY; distinguish calculations from generated text. |
| FR-13 | Verified Ledger Engine fallback | Chapter 3; P51 | Deterministic offline replies use database data; explicit offline mode exists. Timeout is 20 seconds per model attempt and sequential model candidates may be tried. chatbotController.js:827-914, 950-958 | PARTIALLY MATCH | MODIFY the promise of fallback “within 20 seconds”; measure total request behavior. |
| FR-14 | Transaction INSERT/UPDATE/DELETE audit logging | Chapter 3 | Database triggers log these operations on transactions. schema.sql:135-170 | MATCH (transaction scope only) | RETAIN and state it does not audit every system action. |
| IPO | Budget limits, budget status, forecasts, reminders | P88-P91; Figure 01 | No budget/forecast/reminder module, route or data model found. | MISSING FROM SYSTEM | REMOVE from current-system description or label future scope. |
| Objective 3 | Reports/templates for any selected month/date range | P50; P85 | Report builder uses chosen transactions and a document; no general template catalog found. | PARTIALLY MATCH | MODIFY to describe selection/editor workflow; call templates planned unless demonstrated. |
| Objective 5 | President/Finance Officer edit; other positions read-only | P52; P91; P187 | Only admin/viewer checks are enforced. Any admin account can use admin routes regardless of position. | MISMATCH | MODIFY paper/diagrams or implement and test position policy first. |
| Objective 6 / usability NFR | Functional/reliability tests, SUS or equivalent | P53; Chapter 4 P161 onward; P222 | Test files and documentation claims exist, but paper lacks executed results/survey data. This audit did not execute tests. | UNVERIFIED | ADD evidence or describe Chapter 4 as walkthrough and defer evaluation. |
| Security NFR | Authenticated access, permissions, password hashing | Chapter 3 NFR table | Some controls exist, but demo admin login, JWT fallback secret, wildcard CORS, disabled CSP, public avatar route and no per-request active-account check exist. | PARTIALLY MATCH | MODIFY security claims; prioritize correction and re-evaluation. |
| Compatibility/availability/performance NFRs | Desktop/laptop access, availability, response time | Chapter 3 NFR table | UI/server configuration exists; no browser matrix, uptime evidence or performance measurements supplied. | UNVERIFIED | ADD measured evidence and test conditions. |
| Identity verification | Not described | Omitted from paper | Current code exposes a separate identity flow and stores sensitive ID/face verification data. | MISSING FROM PAPER | Decide scope; if included, add requirements, data flow, privacy/security, limits and evaluation. |

## 7. Chapter-by-Chapter Audit

### Chapter 1 – Introduction

- **P28–29, background:** JPCS history is supported by the official Philippine Computer Society JPCS page. Keep the source and ensure the university mission statement points to an official BatStateU source.
- **P30, organization size:** The paper states 26 officers but leaves [number of members] as a placeholder. Replace it with a sourced count or remove it. Date the roster because officer membership changes.
- **P31, current bookkeeping:** The Google Docs/Sheets/Drive description is an interview finding. Retain it only with date, participant role and available interview/consent or notes record. The paragraph says PondoSync has not been adopted; preserve this limitation everywhere.
- **P35–43, problem statement:** P43 correctly says concerns need validation. Do not later present these as confirmed JPCS findings without summarized interviews, observation or document analysis.
- **P46–53, objectives:** Objectives 3, 5 and 6 overstate implemented scope/evidence. Align them with the report builder, roles and actual testing records.
- **Significance/scope:** Describe access as limited to provisioned, authorized accounts. Do not imply all JPCS/CICS members automatically have accounts or access without evidence of that account policy.

### Chapter 2 – Review of Related Literature and Studies

The RRL includes ten sources related to transparency, digital finance, chatbot grounding and financial literacy. It is directionally relevant, but preserve source limitations and do not transfer other authors’ results to PondoSync.

| Source | Audit note |
|---|---|
| Rahma (2026) | Literature review, not a deployed student-finance system evaluation. The paper acknowledges this limit. |
| Wan Shamshol et al. (2025) | KMUKM fund-application system and student perceptions; not evidence that PondoSync improves JPCS outcomes. |
| Mohammad Yusri et al. (2026) | Official UKM publication listing confirms title, authors, year and pages 321–333. Retain the paper’s limit: Malaysian student-union funding model, not evidence for PondoSync AI. |
| Dzulfaqar (2024) | Repository supports the web-based youth-organization financial-reporting topic; not evidence of PondoSync functionality. |
| Bell et al. (2026) | Santa Clara senior thesis is a useful comparison, not a peer-reviewed or production-deployment result. |
| Kang & Liu (2023); Roychowdhury et al. (2023) | arXiv records support discussion of financial-answer hallucination and data-to-answer workflows. Do not imply PondoSync implements their full mitigation/scoring frameworks. |
| Pattnayak et al. (2025) | ACL record supports the citation and the reported 95%/180 ms result for that paper’s framework. State these are not PondoSync accuracy/latency results. |
| Aparna (2026) | Zoho Books Academy vendor article, not peer-reviewed research. Retain that distinction. |
| Maicle (2025) | Publisher record supports bibliographic details. The topic is Filipino student financial knowledge, not organizational fund management. |

Bibliography checking links:

- JPCS history: [Philippine Computer Society – JPCS](https://philippinecomputersociety.org/jpcs/)
- Rahma: [Maliki Interdisciplinary Journal article](https://urj.uin-malang.ac.id/index.php/mij/article/view/26993)
- Wan Shamshol et al.: [Jurnal Personalia Pelajar article PDF](https://www.ukm.my/personalia/wp-content/uploads/2025/07/30.-MARIAM-MASUAN-UKM.pdf)
- Mohammad Yusri et al.: [UKM Personalia publication listing](https://www.ukm.my/personalia/publication/)
- Dzulfaqar: [Universitas Bakrie repository](https://repository.bakrie.ac.id/9933/)
- Bell et al.: [Santa Clara University Scholar Commons](https://scholarcommons.scu.edu/cseng_senior/353/)
- Kang & Liu: [arXiv:2311.15548](https://arxiv.org/abs/2311.15548)
- Roychowdhury et al.: [arXiv:2311.07592](https://arxiv.org/abs/2311.07592)
- Pattnayak et al.: [ACL Anthology](https://aclanthology.org/2025.knowledgenlp-1.20/)
- Aparna: [Zoho Books Academy](https://www.zoho.com/books/academy/accounting-trends-and-insights/ai-hallucination.html)
- Maicle: [International Journal of Academe and Industry Research](https://iiari.org/journal/article/ijair/assessment-of-financial-knowledge-among-graduating-university-students/)

### Chapter 3 – Methodology and System Design

- **P104–109, Agile:** Source code cannot prove Agile iterations, feedback or timeline. Add dated iteration records, meeting notes or development logs. Without those, describe the actual process cautiously and do not claim undocumented cycles/feedback.
- **P108, “launch”:** Source and paper context do not prove production launch/adoption. Replace with the actual stage or demonstration milestone.
- **P88–91, IPO:** Remove budget/status/forecast features unless implemented. Update Figure 01 to show ledger, dashboard, receipts, chatbot and report flows.
- **Requirements:** Label unimplemented objectives as planned. Do not present general performance, availability or usability requirements as measured outcomes.
- **Architecture:** Show browser UI → Express API → PostgreSQL. Gemini is an optional outbound explanation service, not the source of financial values. Show backend report export and expense receipt storage. If identity verification stays in scope, show it separately with its data stores and controls.

### Chapter 4 – Results and Discussion

- **P161:** Says actual testing was performed. The inspected chapter is primarily a feature walkthrough with screenshots and captions, not a reproducible test-results section.
- **P165–206:** Screenshots demonstrate UI presence, not backend behavior, authorization, reliability, calculation correctness or usability.
- **P187:** President/finance-officer editing rights do not match backend role checks.
- **P193/P196/P199:** Receipt narrative says income or expense; inspected receipt API accepts expense-linked receipts only.
- **P202–206:** Describe verified database retrieval/calculation plus Gemini wording when available, with deterministic fallback. Do not claim Gemini computes figures or a separate analysis workflow without a separate implementation.
- **P206 figure placement:** Admin and transaction screenshots are embedded in the chatbot paragraph; check figure order/captions after Word rendering.
- Add a results table with test ID, setup, steps, expected/actual result, pass/fail, date, environment and evidence. If claiming SUS, report the actual method, participants, calculation and results. Do not invent results.

### Chapter 5 – Conclusion and Recommendations

- **P209/P214:** Acknowledge non-adoption and future implementation. Avoid conclusions implying proven organizational benefit.
- **P214/P222:** The paper says PondoSync may support improved processes but recommends future user testing. State conclusions as demonstrated capabilities, not measured effectiveness or actual JPCS impact.
- **P218–223:** Recommendations are generally future work. Keep them distinct from implemented features.

### References and appended material

- **P228–241:** Retain the ten RRL sources and separate Chapter 1 background sources after checking each in-text citation and reference entry.
- **P243 onward:** Presentation instructions and a course rubric follow the references. These appear to be assignment material, not research content. **REMOVE from the final paper** or submit separately if required.

## 8. Diagram and Database Audit

### Figure 01 – IPO

P88–91 includes budget limits, beginning balances, budget calculations, budget status and forecasts. No budget/forecast module was found.

**Change:** Keep account data, income/expense transactions, dates/categories/descriptions, expense receipts, report selections, and report beginning/ending cash inputs. Show authentication/role checks, transaction CRUD, database summaries, chatbot retrieval/explanation, and cash-flow report generation. Remove budget/forecast/reminder items unless labeled future scope.

### Figure 03 – Context diagram

Admin/viewer and Gemini are broadly relevant. Add PostgreSQL and distinguish conditional Gemini wording from deterministic financial computation. If identity verification is in scope, show it separately and identify sensitive ID/face data flows.

### Figure 04 – DFD

The embedded Figure 04 image, word/media/image4.jpg, is a school billing/inventory diagram involving students, secretary, chief warden, meals, stores, inventory and vendors. It does not describe PondoSync.

**Change:** Replace with a DFD derived from actual routes/data stores: login/roles; transaction read/write; expense receipt upload/view; dashboard analytics; chatbot intent → database retrieval/calculation → optional Gemini explanation or offline response; admin report preview/save/export. Show users, transactions, income, expenses, receipts, audit_log, cash_flow_reports, and identity tables only if in scope. Label admin-only vs viewer-readable flows.

### Figure 05 – ERD

The paper ERD has seven core entities, close to the financial schema, but incomplete and out of sync:

- database/schema.sql defines users, transactions, income, expenses, receipts, audit_log, and cash_flow_reports; it also defines total_balance view and stored functions. Views/functions are not ERD entities.
- Identity migrations/runtime service add identity_verifications, identity_documents and face_verification_results, absent from the ERD.
- Base users schema has avatar_url; runtime auth setup adds avatar_data and avatar_mime.
- Base report schema and runtime report initializer differ, including file_name.
- Runtime transactionCreatorSnapshot.js adds transactions.created_by_name, absent from the base schema/ERD.
- receipts.file_path is VARCHAR(500) in base schema, while the controller stores a base64 data URI that can exceed 500 characters. The live column was not inspected, so this is a **bootstrap-schema/runtime-contract risk**, not a verified production failure.

**Change:** Redraw from one authoritative schema. Include identity tables only if in scope. Decide whether runtime-added fields become explicit base schema/migrations. Align receipt storage with base64 size before relying on a clean install. Show FK/cardinality, including transaction-to-income/expense and expense-to-receipt.

### System architecture

Use PostgreSQL, not MySQL. Show Gemini as conditional and SQL/code as the financial-value source. Show receipts stored in the database as currently implemented, noting storage limitations. Include Vercel only as configuration unless a deployment is evidenced.

## 9. Contradictions and Inaccuracies

| Conflict | Evidence | Correction |
|---|---|---|
| Enhancement of an existing prototype vs language implying a finished organizational system | P35/P46 say existing PondoSync; P31/P209 say it is not adopted | Call it an enhancement/prototype; separate demonstration from JPCS operations. |
| Access by office/position vs backend account-role checks | P52/P91/P187; adminOnly.js, roleCheck.js | Replace with admin/viewer permissions or implement position-based policy before claiming it. |
| Budget/forecast outputs vs no budget module | P88–91; schema/routes | Remove or mark planned. |
| AI “financial analysis” vs code calculates/retrieves before Gemini wording | chatbotController.js; financialAnalysisService.js | State that database/code calculates and Gemini explains. |
| Overall 20-second fallback vs timeout per model attempt | chatbotController.js:861-914 | Call it per-attempt unless total deadline is enforced/measured. |
| Receipts for income and expense vs expense-only upload | P193/P196/P199; receiptController.js | State expense-only support. |
| Testing performed vs future testing recommendation | P161–206 vs P222 | Provide test results or accurately call Chapter 4 a feature demonstration. |
| Financial-only paper vs default-enabled identity module in current app | backend/src/app.js:63; identity routes | Define its scope or explicitly exclude it. |
| Figure 04 is billing/inventory, not PondoSync | word/media/image4.jpg | Replace it with an actual DFD. |
| “Final”/proposal identity vs midterm wording and appended rubric | filename; P243 onward | Confirm submission version and remove assignment-only pages. |

## 10. Missing Documentation

If the feature remains in scope, add/update:

- **Role/permission matrix:** map routes/actions to admin/viewer; say position is descriptive metadata.
- **Report workflow:** selected transactions, beginning cash and hand/bank split, snapshots, editing, saved reports, DOCX/PDF/print.
- **AI flow/limits:** supported intents, SQL/code calculations, context sent to Gemini, optional key, fallback, retries/timeouts and read-only scope.
- **Receipt behavior:** expense-only links and database image storage; distinguish upload/view from OCR.
- **Audit boundary:** triggers log transaction changes, not every user/admin action.
- **Identity module:** supported IDs, OCR/name match, live SFace comparison, consent, encrypted data/key configuration, administrator visibility, user deletion, limitations and testing.
- **Test protocol/results:** cases, expected/actual outcomes, response-time conditions, device/browser matrix, survey method/participants/date/evidence.
- **Development evidence:** actual iteration dates, requirements source, reviews and timeline.
- **Data model/migrations:** synchronized ERD and clean-install process for runtime columns.
- **Deployment evidence:** host, deployed commit, redacted environment setup, DB/schema state and smoke-test date.

## 11. Features Documented but Not Implemented

Remove or mark as planned:

- Budget limits, budget comparisons/status, forecasting and overdue reminders in IPO or later descriptions.
- Position-specific authorization for President/Finance Officers.
- Receipt OCR or field auto-extraction. backend/src/utils/ocrParser.js is not imported by receipt routes/controller; identity OCR is a separate workflow.
- General reusable report-template library for any month/date range unless separately demonstrated.
- Actual JPCS adoption, realized organizational impact, improved trust claims.
- Measured performance, reliability, usability or system-wide security without results.

## 12. Features Implemented but Not Documented

Add these or explicitly exclude them from the study:

- Admin/viewer account roles and actual route enforcement.
- Cash-flow snapshots, saved draft/final reports, editable document content, selected transaction IDs, and DOCX/PDF/print exports.
- Deterministic Verified Ledger Engine and separation of database-calculated values from optional Gemini wording.
- Transaction audit triggers and creator-name snapshots.
- Optional identity verification: OCR, account-name check, live face comparison, consent, encrypted ID/document storage, badge, removal and feature flag.
- Receipt thumbnail generation.
- Runtime schema initialization/migration behavior if used for deployment.

## 13. Recommended Changes

### Research paper

1. **MODIFY** title/context/scope to identify an enhancement of an existing prototype not adopted by JPCS.
2. **MODIFY** roles to admin/viewer; do not bind permissions to officer titles.
3. **REMOVE or label planned** budgets, forecasts, reminders, receipt OCR and unsupported reusable-template statements.
4. **MODIFY** AI description to separate deterministic retrieval/calculation from generated explanations.
5. **MODIFY** receipts to expense-only upload/view and distinguish it from identity OCR.
6. **REPLACE** Figure 04 and correct IPO, ERD, architecture and use-case diagrams from source.
7. **ADD** test methodology/results or **MODIFY** Chapter 4 as a feature demonstration and move evaluation to future work.
8. **ADD** identity module to scope/diagrams only if it is part of this study; otherwise explicitly exclude it.
9. **REMOVE** placeholder member count and assignment/rubric pages.
10. **RETAIN** related studies with limitations; do not transfer external accuracy/latency to PondoSync.

### Source/documentation follow-up (outside this audit)

- Fix demo/admin authentication and JWT fallback before public deployment; require configured strong secret and remove demo admin access from production.
- Recheck account active state on authenticated requests or revoke/shorten sessions when accounts are disabled.
- Restrict avatar access as appropriate; review CORS and CSP.
- Align clean-install schema, runtime DDL and receipt storage.
- Fix Vercel CSS/JS route targets: vercel.json points to frontend/src/css and frontend/src/js, but those folders do not exist; files are under frontend/public/css and frontend/public/js. Verify via deployment smoke test.
- If a total chatbot 20-second cap is required, enforce one deadline across model retries and verify fallback behavior.
- Update README/API/system design for the current database, roles, APIs, chatbot and receipt behavior.
- Run and capture tests in a controlled environment after changes; documentation claims are not test evidence.

## 14. Prioritized Action Plan

### CRITICAL — before final paper or defense

1. Replace unrelated DFD; correct IPO/ERD/architecture.
2. Reconcile position-based permission claims with admin/viewer implementation.
3. Remove or mark unimplemented budget/forecast/reminder features and receipt OCR.
4. Resolve Chapter 4 test claim vs Chapter 5 future-testing contradiction.
5. Correct AI, report and receipt scope.
6. Remove course rubric/presentation instructions from the paper.

### HIGH — before declaring the system ready for real users

1. Resolve demo admin login and fallback JWT secret.
2. Verify/fix Vercel CSS/JS asset routing.
3. Align base schema, runtime DDL and receipt image storage.
4. Decide identity-verification scope; if included, document and evaluate sensitive-data controls/retention.
5. Verify role and deactivation behavior through endpoint tests.

### MEDIUM — completeness and reproducibility

1. Add dated Agile/iteration, requirements and timeline evidence.
2. Add functional cases, failure handling, response-time measurements and usability results.
3. Synchronize README/API/system-design docs.
4. Add schema migration/deployment instructions from a clean installation.

### LOW — editorial cleanup

1. Replace placeholder membership count with a sourced figure or remove it.
2. Standardize admin/viewer, cash-flow report, Gemini and Verified Ledger Engine terms.
3. Review figure/table/reference layout after rendering is available.

## 15. Unverified Items and Limitations

- No tests were executed. Test scripts were inspected. PondoSync_Complete_System_Documentation.md claims 57 passing tests, and PROJECT_HANDOFF.md records earlier test runs, but no raw result artifact was independently verified against the current working tree.
- No live/production database was queried; schema analysis uses repository SQL and runtime code only.
- No deployed URL/build was checked. vercel.json has a likely asset-path mismatch, but deployment behavior is unverified.
- No live Gemini call was made; configured key, quota and model responses are unknown.
- No interview, JPCS observation, SUS survey or adoption evidence was supplied.
- No participant data, benchmark, accessibility audit or mobile-browser test results were supplied.
- Word pagination/layout could not be reviewed because the renderer was unavailable; embedded diagrams/screenshots were inspected.
- Repository already had modified files. This audit reflects that working tree, not a clean commit or a particular deployed release.
- Code presence is not proof that provider settings or production dependencies are healthy.

## 16. Final Readiness Assessment

**Paper readiness: not ready for final submission without substantial correction.** The inaccurate DFD, position-based permissions, unimplemented IPO features, testing contradiction and scope omissions are material issues.

**Prototype readiness: core financial workflows are present in source, but this audit does not establish production readiness.** Demo admin/JWT fallback configuration, deployment asset paths, schema/runtime drift and the unscoped identity-verification data path require attention or clear limitations before making strong security/deployment claims.

**Minimum defensible next step:** correct Chapters 1, 3, 4 and 5 plus the diagrams to match the exact build to be demonstrated; then produce a dated, reproducible test record for that build. Keep planned features separate from implemented features.

