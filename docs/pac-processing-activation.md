# Processing Desk activation

## Manual underwriting at launch

Leave `PROCESSING_ANALYSIS_PROVIDER=disabled` and `PROCESSING_ANALYSIS_EXTERNAL_APPROVED=false`. The manual workflow requires no API key, model or billing setup.

1. Attach the application and statements to a synthetic deal in the disposable acceptance environment. Confirm the number of distinct statement months reviewed. Use the existing documented exception workflow for short coverage.
2. As the processor with admin access, open the deal’s Financial review. Enter the verified revenue, deposit count, NSF and negative days, requested amount, state, positions, time in business and other known inputs. For monthly caps and minimums, use the highest NSF/negative-day count and the lowest deposit count across reviewed months. Leave unknown inputs blank. Choose **Save reviewed underwriting**.
3. Where a program requires a background finding, record the verified result and its source. Check GO, MAYBE and NO outcomes against the program’s actual guidelines in the processing queue and on the deal. Refresh the page to confirm persistence. An eligible program still requires a verified destination before delivery.
4. For launch smoke testing, verify that the assigned rep can view the permitted deal updates, that only authorized users can edit underwriting, and that the manual review creates no document-analysis job. AI can be evaluated independently after launch.

## Database release

Use a restored disposable database for rehearsal. Compare the total, active and inactive program counts before and after migration, including inactive program identities. The activation SQL preserves the imported catalog.

1. Run the [preflight queries](../supabase/release/pac-processing-activation-preflight.sql) on the release baseline. If a target already has some migrations, reconcile the installed definitions before applying the remaining files.
2. Apply the five files below in order. Each file owns its transaction.
3. Run the [activation verification](../supabase/release/pac-processing-activation-verify.sql) and [processing verification](../supabase/release/intelligent-processing-verify.sql).
4. In the disposable database, run the SQL regressions listed below and the authenticated browser suite. Use synthetic application and statement PDFs.
5. Before production, verify a recoverable backup by restoring it in isolation. Obtain approval for the exact application revision, migrations and deployment. Keep external modes disabled during the release. For an application rollback, restore the prior application revision and leave the additive data in place.

| Order | Migration | Purpose |
|---|---|---|
| 1 | [202611300001](../supabase/migrations/202611300001_funder_guideline_editor.sql) | Versioned admin guideline edits and audit history |
| 2 | [202611300002](../supabase/migrations/202611300002_reviewed_funder_updates.sql) | Human-reviewed correspondence and DIP updates |
| 3 | [202611300003](../supabase/migrations/202611300003_statement_coverage_and_mailbox_sync.sql) | Verified statement months and atomic Gmail cursor |
| 4 | [202611300004](../supabase/migrations/202611300004_reviewed_background_evidence.sql) | Admin-reviewed findings bound to an underwriting revision |
| 5 | [202611300005](../supabase/migrations/202611300005_funder_editable_rule_limits.sql) | Editable scalar and product-specific rules with original-source inheritance |

## Local acceptance

Run `node --test scripts/*.test.mjs`, `npm run lint`, `npm run typecheck` and `npm run build`. The database tests use rollback-only synthetic fixtures. Run [CRM permissions](../scripts/qa-crm-rls.sql), [mailbox replay](../scripts/qa-mailbox-cursor.sql), [background review](../scripts/qa-reviewed-history.sql) and [guideline edits](../scripts/qa-funder-rule-edits.sql). The [browser runner](../scripts/qa-sales-browser.mjs) requires a disposable loopback Supabase instance, test-only accounts and isolated provider modes. Use server-side secrets through the runtime secret store.

Verify that the queue, deal review and package builder agree on recommendations. Changing verified financial inputs or missing evidence can change a match. Unverified destinations remain unavailable for sending, including when a program fits. Recheck past background findings after a new underwriting review. The destination settings and master activity each have their own controls.

Verify email proposals at import and at review time. Expired, withdrawn, hypothetical and conflicting terms require manual interpretation. An administrator must select the correct confirmed submission and verify terms before creating an offer. Repeat imports, duplicate reviews and funding correspondence must preserve the original milestones and commission records.

## Provider configuration

Use `PROCESSING_LOCAL_PILOT=true` with the application and Supabase on loopback for local restricted provider tests. Isolated Vercel Preview is also supported. The public environment variables contain only public client settings. Store keys and refresh tokens server-side. Provider modes remain disabled until their credentials and separate activation requirements are satisfied.

| Provider | Configuration | Acceptance evidence |
|---|---|---|
| Resend | Set `FUNDER_EMAIL_PROVIDER=resend-pilot`, domain-scoped send-only `RESEND_API_KEY`, approved sender, fixed pilot recipient and processing Reply-To. Use synthetic records only. | Inspect the delivery event, then the received message. Verify the only recipient, From, Reply-To, both attachment names, sizes and SHA-256 digests. Repeat the submission and check one confirmed send. |
| OpenAI | Use `PROCESSING_ANALYSIS_PROVIDER=openai-pilot`, a project-specific server key and an approved model supporting PDF input. Confirm project billing, model access, and a spending ceiling before a provider call. | Compare each extracted period, source page, deposit category and reconciled balance with an independent ledger. Verify the processor saves reviewed inputs and the routing display refreshes. |
| Gmail | Use a Workspace-approved Desktop OAuth client and a synthetic-only user-created label. Run `node scripts/authorize-processing-gmail.mjs PATH_TO_DESKTOP_CLIENT_JSON "LABEL NAME"` locally. The helper verifies the processing address and exact `gmail.readonly` grant, and writes protected credentials outside the repository. Load the resulting variables into the server secret store, then set `PROCESSING_MAILBOX_PROVIDER=gmail` and `PROCESSING_MAILBOX_APPROVED=true` after consent. | Import the test label through all pages, repeat the import, and receive a new labeled synthetic reply. Confirm one review proposal per Gmail message, ambiguous matches stay manual and applied offers appear once for the assigned rep. |

Gmail grants read access to the mailbox. The CRM limits message retrieval to the configured label and performs a membership check before reading the body. The application does not modify mailbox messages. For OpenAI, the server sends PDF inputs through the Responses API with `store: false`; evaluate the provider project's data controls before any merchant use.
