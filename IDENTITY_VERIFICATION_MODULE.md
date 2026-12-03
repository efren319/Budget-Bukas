# PondoSync Optional Identity Verification & Verified Badge Module

> **Purpose:** Detachable optional ID OCR + live face verification module built for academic demonstration and defense.  
> **Core Rule:** Identity verification is strictly optional, never alters financial ledger data or RBAC permissions (`admin` / `viewer`), and can be disabled with one environment variable or removed cleanly after the defense.

---

## 1. Module Overview & User Workflow

1. Existing PondoSync login, admin user creation, dashboard analytics, ledger records, receipts, chatbot, and Cash Flow Report generation remain completely unchanged.
2. Any logged-in user (excluding the stateless `demo@test.com` `id: 0` bypass) opens **Profile Settings** (`#settings-panel`) and views the **Identity Verification** section.
3. Clicking **Verify My Identity** opens a 5-step modal workflow:
   - **Step 1 — ID Upload:** User reads the privacy/retention notice and non-authenticity disclaimer, checks explicit consent, chooses a supported ID (`Philippine National ID (PhilSys ID)` or `Philippine Driver's License`), and uploads a clear front image (JPG, PNG, or WebP, max 5 MB) with preview and replace options.
   - **Step 2 — ID Scanning:** Backend validates magic bytes, image readability/contrast, detects a face on the ID card, runs local **Tesseract OCR** (`tesseract.js` + `sharp`), checks for unsupported ID headers, extracts available fields (`Full Name`, `Date of Birth`, `Address`, and masked ID number), and compares the extracted name against the user's PondoSync account name (case-insensitive, spacing/comma normalized, middle name/initial tolerant, never modifying `users.name`). Mismatches block automatic progression and offer re-upload, retry, or an optional **Admin Name Review** request.
   - **Step 3 — Face Registration:** Browser opens the webcam via `navigator.mediaDevices.getUserMedia` and uses locally served `@vladmandic/face-api` (`TinyFaceDetector` + `FaceLandmark68TinyNet`) plus luminance checks to guide the user through:
     - *Look directly at the camera*
     - *Turn your face slightly to the left*
     - *Turn your face slightly to the right*
     - Framing/distance/lighting guidance (*Move closer*, *Move farther away*, *Keep your entire face visible*, *Ensure sufficient lighting*).
   - **Step 4 — Face Matching:** Live capture is compared strictly in memory against the photograph on the user's encrypted uploaded government ID (never the PondoSync profile avatar) using `@vladmandic/face-api` (TensorFlow.js WASM + `SsdMobilenetv1` + 68-point landmarks + 128-d `FaceRecognitionNet` Euclidean distance against configurable threshold `IDENTITY_FACE_MAX_DISTANCE`, default `0.60`). Raw captures and descriptors are discarded immediately.
   - **Step 5 — Verification Complete:** Status transitions to `verified`, and a clickable **Verified** badge renders beside the user's name in Topbar, Organization Members, and Admin User Manager.
4. Clicking the badge enforces strict backend RBAC:
   - **Account Owner:** Sees full extracted details, calculated age, match results, verification date, disclaimer, and **Remove Verification**.
   - **Authorized Administrator:** Sees verification details, optional decrypted ID document viewer, name-mismatch review controls, revocation control, and **audited access logging** (`identity_verification_logs`).
   - **Other Regular Users (`viewer`):** Sees only that the member is verified and the verification date—never private ID numbers, DOBs, addresses, or ID images.
5. **Remove Verification / Revocation:** Deletes rows in `identity_documents` and `face_verification_results`, scrubs encrypted PII fields on `identity_verifications`, sets status to `revoked`, removes the badge across interfaces, and allows future re-verification.

---

## 2. Architecture & File Inventory

### Backend Files Added
| File | Responsibility |
|---|---|
| `backend/src/modules/identityVerification/config/identityConfig.js` | Feature toggle (`IDENTITY_VERIFICATION_ENABLED`), thresholds, supported IDs, limits, disclaimer |
| `backend/src/modules/identityVerification/utils/cryptoVault.js` | AES-256-GCM encryption/decryption at rest, ID masking, age calculation |
| `backend/src/modules/identityVerification/adapters/sharedOcrParser.js` | Image readability assessment, `sharp` preprocessing, `tesseract.js` OCR, unsupported ID detection, flexible date parsing, account name matching |
| `backend/src/modules/identityVerification/adapters/philsysIdAdapter.js` | Modular parser for Philippine National ID (PhilSys / PhilID) |
| `backend/src/modules/identityVerification/adapters/driversLicenseAdapter.js` | Modular parser for Philippine Driver's License (LTO) |
| `backend/src/modules/identityVerification/adapters/idAdapterRegistry.js` | Adapter factory registry (add new ID types without modifying workflow code) |
| `backend/src/modules/identityVerification/services/faceMatchingService.js` | TensorFlow.js WASM + `@vladmandic/face-api` ID portrait detection & live capture distance matching |
| `backend/src/modules/identityVerification/services/identityVerificationService.js` | Idempotent table guard, verification state machine, encrypted DB persistence, revocation cleanup, admin inspection & audit logs |
| `backend/src/modules/identityVerification/controllers/identityVerificationController.js` | Upload validation, RBAC enforcement, demo-user guard, JSON/image handlers |
| `backend/src/modules/identityVerification/routes/identityVerificationRoutes.js` | Isolated Express router mounted at `/api/identity-verification` (including self-hosted browser `face-api.js`, local TensorFlow WASM binaries, and detection model assets) |

### Frontend Files Added
| File | Responsibility |
|---|---|
| `frontend/public/js/identity-verification.js` | Self-contained SPA module: Profile Settings card, 5-step verification wizard, camera guidance, clickable badges, details & removal modals, admin review modal |
| `frontend/public/css/identity-verification.css` | Dark brown/black & gold theme styles for badges, stepper, camera oval overlay, details summary, and responsive modals |

### Database Migrations & Tests Added
| File | Purpose |
|---|---|
| `database/migrations/003_create_identity_verification_tables.sql` | Creates isolated tables `identity_verifications`, `identity_documents`, `face_verification_results`, `identity_verification_logs` |
| `database/migrations/rollback_003_identity_verification_tables.sql` | Cleanly drops all 4 verification tables and trigger |
| `tests/backend/identityVerification.test.js` | Integration & unit test suite covering OCR adapters, encryption, face matching, RBAC, removal, and toggle disable |

### Minimal Touchpoints in Existing Files (Easy Detach Hooks)
1. `backend/src/app.js`: Single guarded `app.use('/api/identity-verification', ...)` mount block (~7 lines).
2. `frontend/public/dashboard.html`: CSS link (`identity-verification.css`), `#topbar-iv-badge` span, `#identity-verification-settings-slot` div, and `<script src="js/identity-verification.js">`.
3. `frontend/public/js/app.js`: Updates `#topbar-iv-badge` user ID, refreshes status when Settings opens, and keeps verification modals from closing the Settings drawer on click.
4. `frontend/public/js/dashboard.js`: Renders `.iv-badge-slot` next to member names and calls `window.PondoSyncIdentityVerification?.hydrateBadges?.(container)`.
5. `frontend/public/js/admin.js`: Renders `.iv-badge-slot` next to user names in desktop table/mobile cards and calls `window.PondoSyncIdentityVerification?.hydrateBadges?.()`.
6. `frontend/public/css/components.css`: Added vertical scrolling (`overflow-y: auto; min-height: 0;`) on `.settings-panel-content` so longer Settings drawers remain scrollable.

---

## 3. Dependencies & Environment Variables

### Dependencies Added (`backend/package.json`)
- `tesseract.js` (`^7.0.0`) — Local open-source OCR (uses `backend/eng.traineddata` when present).
- `@vladmandic/face-api` (`^1.7.15`) — Open-source face detection, 68-point facial landmarks, and 128-d facial recognition weights.
- `@tensorflow/tfjs` (`^4.22.0`) & `@tensorflow/tfjs-backend-wasm` (`^4.22.0`) — Pure-WASM TensorFlow inference in Node.js with zero native C++ build requirements.
- `sharp` (`^0.35.6`) — Image resizing, rotation normalization, contrast enhancement, and raw pixel extraction.

### Environment Variables
| Variable | Default | Purpose |
|---|---|---|
| `IDENTITY_VERIFICATION_ENABLED` | `true` | Set to `false` to disable routes, hide Settings controls, and hide all badges |
| `IDENTITY_VERIFICATION_ENCRYPTION_KEY` | Derived fallback from `JWT_SECRET` | Recommended 64-char hex or secret string for AES-256-GCM encryption of extracted PII & ID images |
| `IDENTITY_FACE_MAX_DISTANCE` | `0.60` | Maximum Euclidean distance allowed for face match (`<= 0.60` passes) |
| `IDENTITY_NAME_MIN_SCORE` | `0.75` | Minimum normalized token similarity score for account name match |

---

## 4. How to Disable Immediately (Without Deleting Files)

Set in `.env` (or hosting environment variables) and restart the server:

```env
IDENTITY_VERIFICATION_ENABLED=false
```

When disabled:
- `GET /api/identity-verification/config` returns `{ "success": true, "enabled": false }`.
- All operational endpoints under `/api/identity-verification/*` return `404`.
- Profile Settings renders no Identity Verification card, no badges appear across the UI, and core PondoSync runs identically.

---

## 5. Complete Removal Guide (After Academic Defense)

1. **Rollback Database Tables:**  
   Execute `database/migrations/rollback_003_identity_verification_tables.sql` against PostgreSQL (Neon).
2. **Remove Backend Module & Route Mount:**  
   - Delete folder `backend/src/modules/identityVerification/`.
   - Remove the `// [OPTIONAL MODULE: Identity Verification]` block in `backend/src/app.js`.
3. **Uninstall Added Backend Dependencies:**  
   ```bash
   cd backend
   npm uninstall tesseract.js @vladmandic/face-api @tensorflow/tfjs @tensorflow/tfjs-backend-wasm sharp
   ```
4. **Remove Frontend Module & Integration Hooks:**  
   - Delete `frontend/public/js/identity-verification.js` and `frontend/public/css/identity-verification.css`.
   - In `frontend/public/dashboard.html`, remove the CSS link, `#topbar-iv-badge` span, `#identity-verification-settings-slot` div, and `<script src="js/identity-verification.js?v=1.0"></script>`.
   - In `frontend/public/js/app.js`, `dashboard.js`, and `admin.js`, remove the optional `iv-badge-slot` / `PondoSyncIdentityVerification` lines (note: even before removing those JS checks, optional chaining `?.` keeps them harmless).
5. **Remove Module Test & Docs (Optional):**  
   - Delete `tests/backend/identityVerification.test.js`, `database/migrations/003_create_identity_verification_tables.sql`, `database/migrations/rollback_003_identity_verification_tables.sql`, and `IDENTITY_VERIFICATION_MODULE.md`.
   - Remove `IDENTITY_VERIFICATION_*` keys from `.env` if set.
6. **Verify Original System Post-Removal:**  
   - Run `node --check backend/src/app.js` and `node --check frontend/public/js/app.js` `dashboard.js` `admin.js`.
   - Run `node tests/backend/cashFlowReport.test.js` and `node tests/backend/financialChatbot.test.js`.
   - Log in to PondoSync, hard-refresh (`Ctrl + Shift + R`), and verify Dashboard, Records, Receipts, Chatbot, Cash Flow Report, Profile Settings, and Admin Panel work normally.

