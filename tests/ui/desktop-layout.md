# Desktop layout qualification

Run the matrix against an isolated loopback backend with the exact hosted Angular build and migrated PostgreSQL. Seed test-only data through the existing real-backend registration and Workspace Survey journeys. Prepare distinct Playwright storage states for an enrolled learner, a teacher, a Workspace administrator, and a Tenant administrator with Workspace creation authority. The respondent opens a published survey from a fresh browser context.

Point `COGLATAS_DESKTOP_LAYOUT_FIXTURE` at a local JSON document with the following fields. Keep this document and the storage states outside version control.

| Field | Synthetic fixture data |
| --- | --- |
| `origin` | Explicit `http://127.0.0.1:<port>` origin |
| `workspaceId` | Workspace shared by the synthetic actors |
| `managerFormId`, `managerFormTitle` | Writable Workspace Survey with at least one question and a long English title of at least 50 characters |
| `learnerFormId`, `learnerFormTitle` | Writable learner-owned Workspace Survey with a long Japanese title of at least 40 characters |
| `respondentCode`, `respondentTitle` | Open published public survey and its displayed title |
| `states` | Object with `learner`, `teacher`, `workspaceAdmin`, and `tenantAdmin` state paths relative to this JSON file |
| `resultsFormId` | Optional published survey with Workspace administrator Responses and Analytics access |
| `eventId`, `eventPresentationId`, `eventFormId` | Optional managed event with initialized reception, linked presentation, and common evaluation draft |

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

## Result snapshots

The comparison uses synthetic data in the same isolated real Kestrel and
PostgreSQL environment. The baseline is Main `f61cd41a8141fc6aedf001bef4dc542f8dda530e`.
The candidate is the Angular production build from this change.

| Workspace Forms | Baseline | Candidate |
| --- | ---: | ---: |
| 1366 × 768 | 800 / 1110 px (72.1%) | 1094 / 1094 px (100%) |
| 1920 × 1080 | 800 / 1664 px (48.1%) | 1648 / 1648 px (100%) |
| 2560 × 1440 | 800 / 2304 px (34.7%) | 2288 / 2288 px (100%) |

The measured percentage uses each version's own available Main Workspace.
The shell grid and gutters changed between versions. At 390 px, the Analytics Main
scroll excess dropped from 291 px to 0 px. At 1366 px, the candidate editor
allocated 176, 646, and 240 px to the outline, canvas, and inspector.
The desktop public respondent surface retained its 800 px reading width.

- [1920 Workspace Forms before](../../docs/verification/desktop-layout-evidence/before-1920-workspace-forms.png) and [after](../../docs/verification/desktop-layout-evidence/after-1920-workspace-forms.png)
- [1366 Workspace editor before](../../docs/verification/desktop-layout-evidence/before-1366-workspace-editor.png) and [after](../../docs/verification/desktop-layout-evidence/after-1366-workspace-editor.png)
- [390 Analytics before](../../docs/verification/desktop-layout-evidence/before-390-analytics.png) and [after](../../docs/verification/desktop-layout-evidence/after-390-analytics.png)
- [375 learner editor before](../../docs/verification/desktop-layout-evidence/before-375-learner-editor.png) and [after](../../docs/verification/desktop-layout-evidence/after-375-learner-editor.png)
