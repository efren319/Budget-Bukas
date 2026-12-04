# PondoSync Identity Verification Module

The identity-verification feature is optional and separate from PondoSync financial records and user roles. Set `IDENTITY_VERIFICATION_ENABLED=false` to disable it.

## User flow

1. **Add ID image:** The signed-in user chooses a Philippine National ID (PhilSys) or Philippine Driver's License, gives consent, then takes a photo or selects the front image to upload.
2. **Scan ID:** The backend checks image readability and runs OCR. It requires a name, date of birth, address, and readable ID number. Driver's Licenses also require an expiration date. The extracted name must match the account name before the user can continue.
3. **Capture face:** The browser guides the user through five camera views: straight, closer, farther, and turns in both directions.
4. **Match face:** The server checks all five frames for one visible face, adequate lighting, the expected distance changes, and both turn directions. It then compares the straight-ahead frame with the ID portrait. The account is still unverified at this point.
5. **Review information:** The user sees the extracted personal information after the face match and can review it.
6. **Submit:** The authenticated user submits the reviewed information. The backend rechecks the saved scan and face-match result, then sets the status to `verified` and enables the badge.

If required OCR information is missing, the upload is rejected with a prompt to adjust the crop or image quality and scan again.

## Face matching and privacy

- YuNet and SFace compare the ID portrait to the straight-ahead camera frame. The profile avatar is never used as the comparison image.
- `@vladmandic/face-api` with TensorFlow.js WASM provides lightweight face and pose guidance. The server independently checks the five submitted views before matching.
- Uploaded ID images and extracted personal information are encrypted at rest. Live camera frames and face embeddings are not saved; request buffers are cleared after processing. The face-result table stores the comparison score, threshold, server-checked pose flags, and result.
- The account owner can view and remove their verification. Authorized admins can view the read-only verification summary. Other members only see a verified badge and its date.
- Removing verification deletes the stored ID image and face-result rows, clears encrypted personal information, and returns the status to `not_verified`.

## Main files

| File | Responsibility |
|---|---|
| `backend/src/modules/identityVerification/config/identityConfig.js` | Feature toggle, supported ID types, limits, and match thresholds |
| `backend/src/modules/identityVerification/adapters/sharedOcrParser.js` | Image checks, OCR, date parsing, and account-name comparison |
| `backend/src/modules/identityVerification/adapters/philsysIdAdapter.js` | PhilSys field extraction |
| `backend/src/modules/identityVerification/adapters/driversLicenseAdapter.js` | Driver's License field and expiry extraction |
| `backend/src/modules/identityVerification/services/faceMatchingService.js` | Face-frame inspection and YuNet/SFace comparison worker |
| `backend/src/modules/identityVerification/services/identityVerificationService.js` | OCR requirements, encrypted persistence, server-side capture checks, final submission, and removal |
| `backend/src/modules/identityVerification/controllers/identityVerificationController.js` | Authenticated request handling and upload validation |
| `backend/src/modules/identityVerification/routes/identityVerificationRoutes.js` | Routes mounted at `/api/identity-verification` |
| `frontend/public/js/identity-verification.js` | Profile settings, six-step wizard, camera guide, and badge details |
| `frontend/public/css/identity-verification.css` | Module styling and responsive layout |

The service creates or upgrades its isolated tables when the module starts. The feature does not change the financial ledger schema.

## Configuration

| Variable | Default | Purpose |
|---|---:|---|
| `IDENTITY_VERIFICATION_ENABLED` | `true` | Turns the optional feature on or off |
| `IDENTITY_VERIFICATION_ENCRYPTION_KEY` | Derived from `JWT_SECRET` for local/demo use | Encryption key for ID images and extracted personal information |
| `IDENTITY_FACE_MATCH_THRESHOLD` | `0.363` | Minimum SFace similarity score for a face match |
| `IDENTITY_NAME_MIN_SCORE` | `0.75` | Minimum name similarity for account-name matching |

## Disable the feature

Set this value in the backend environment and restart the server:

```env
IDENTITY_VERIFICATION_ENABLED=false
```

The config endpoint reports the feature as disabled, operational routes return `404`, and the dashboard hides verification controls and badges.
