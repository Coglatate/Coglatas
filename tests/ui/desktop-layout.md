# Desktop layout qualification

Run the matrix against an isolated loopback backend with the exact hosted Angular build and migrated PostgreSQL. Seed test-only data through the existing real-backend registration and Workspace Survey journeys. Prepare distinct Playwright storage states for an enrolled learner, a teacher, a Workspace administrator, and a Tenant administrator with Workspace creation authority. The respondent opens a published survey from a fresh browser context.

Point `COGLATAS_DESKTOP_LAYOUT_FIXTURE` at a local JSON document with the following fields. Keep this document and the storage states outside version control.

| Field | Synthetic fixture data |
| --- | --- |
| `origin` | Explicit `http://127.0.0.1:<port>` origin |
| `workspaceId` | Workspace shared by the synthetic actors |
| `managerFormId`, `managerFormTitle` | Writable Workspace Survey with a long English title of at least 50 characters |
| `learnerFormId`, `learnerFormTitle` | Writable learner-owned Workspace Survey with a long Japanese title of at least 40 characters |
| `respondentCode`, `respondentTitle` | Open published public survey and its displayed title |
| `states` | Object with `learner`, `teacher`, `workspaceAdmin`, and `tenantAdmin` state paths relative to this JSON file |
| `resultsFormId` | Optional published survey with Workspace administrator Responses and Analytics access |
| `eventId`, `eventPresentationId`, `eventFormId` | Optional managed event, linked presentation, and common evaluation draft |

After installing the root dependencies and Chromium, run the same tests against the two exact builds. The baseline still requires successful authentication and route readiness, and records its layout measurements for comparison.

```powershell
$env:COGLATAS_DESKTOP_LAYOUT_FIXTURE = 'C:/local/qualification/before.json'
$env:COGLATAS_DESKTOP_LAYOUT_BASELINE = '1'
npx playwright test --config tests/ui/desktop-layout.config.ts --output C:/local/qualification/before

$env:COGLATAS_DESKTOP_LAYOUT_FIXTURE = 'C:/local/qualification/after.json'
Remove-Item Env:COGLATAS_DESKTOP_LAYOUT_BASELINE
$env:COGLATAS_DESKTOP_LAYOUT_SCREENSHOTS = '1'
npx playwright test --config tests/ui/desktop-layout.config.ts --output C:/local/qualification/after
```

Compare matching JSON and PNG files by viewport, role, and page. The content utilization denominator is the main region's client width less its horizontal padding. Vertical scrolling is allowed on smaller screens, where the editor command must scroll into view. Record the source revision of each run and review the projected content and controls in the screenshots before sharing them. Only use synthetic data in this matrix.
