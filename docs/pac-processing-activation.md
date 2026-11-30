# Processing Desk activation

## Release checkpoint

Production is on `c2f0b5a`. The production schema audit found the existing processing tables, no failed permission or idempotency assertions, 55 funder records (47 active and eight inactive), and 11 submission configurations matched to active funders. Each configuration contains an email address and awaits verification. There were no duplicate normalized funder keys or orphaned configurations. The historical stock migration ledger cannot establish migration history for manually applied SQL. That checkpoint required no migration. The guideline editor and reviewed response changes below and mailbox synchronization add three migrations.

The five open processing deals all returned zero GO matches during the live snapshot. Four of five lacked reviewed underwriting and all five lacked a reviewed negative-day count. Those missing fields can affect specific funders. Product variants and conditional underwriting still require comparison with original guidelines.

Namecheap shows the approved Resend DKIM TXT and two sending CNAME records. Resend now shows the domain as verified. The domain-scoped sending key is staged for approval, with no credential created. Namecheap also shows two root SPF TXT records, one referencing EasyWP and one referencing Google Workspace. Google MX is routed at the root and Mailgun MX at the contact subdomain. Mailbox access and OAuth compatibility still require verification. Keep the existing SPF, MX, DMARC, Mailgun and website records intact until any separate DNS remediation is reviewed and approved.

## Preview-only provider pilot

Use a Vercel Preview deployment connected to a disposable Supabase project with the release migrations and synthetic data only. Scope each variable to the pilot branch and use Vercel's sensitive secret entry. Check that preview settings point to the disposable project before creating any records.

- Email: set `FUNDER_EMAIL_PROVIDER=resend-pilot`, `FUNDER_EMAIL_FROM` and `FUNDER_EMAIL_REPLY_TO` to the approved Paragon sender and processing inbox. Set `FUNDER_SUBMISSION_TEST_RECIPIENT` to the single approved inbox. Use a send-only `RESEND_API_KEY` scoped to the verified domain. The pilot requires `FUNDER_EMAIL_REPLY_TO=processing@paragonaltcap.com`, `FUNDER_SUBMISSION_TEST_RECIPIENT=mikevoro42@gmail.com`, and an approved sender on `paragonaltcap.com`. The pilot demands Vercel Preview, a deal marked as synthetic, the exact destination, and empty CC/BCC. Leave the live send flag off. The mock test mode remains available without network access.
- Analysis: set `PROCESSING_ANALYSIS_PROVIDER=openai-pilot`, `PROCESSING_ANALYSIS_MODEL` and the server-only `OPENAI_API_KEY`. The pilot is available only in Vercel Preview and accepts only records marked as synthetic. Verify approved API project, billing arrangements and PDF support before testing. The existing client limits input to eight PDFs and 12 MiB combined and configures a 42-second API timeout with `store: false`. Review provider retention and project data controls independently before merchant use. Keep the production approval flag off.
- Replies: exercise the existing mock mailbox first. Run the Gmail pilot against an approved test-only label or test mailbox, with the minimum compatible OAuth grant. This branch adds no live Gmail credentials. Live import stays manual. The code checks the PAC reference and requires review of sender and material terms. It does not automatically book funding or commission.

Check the Resend delivery event and actual inbox/spam placement separately. Compare the Reply-To, subject, body, and attachment bytes against the synthetic package. Attempt a duplicate, an unverified recipient, and a test record with the wrong recipient. Reply from the approved synthetic funder address, confirm the exact submission match, and verify an administrator-reviewed offer appears once.

## Funder Master and reviewed correspondence

The compact Funder Master list has a single selected guideline editor and separate submission settings. An active administrator can add a program, edit underwriting and supplemental rules, or change routing activity. New programs default to inactive. Existing names remain fixed because submission destinations use the normalized name as their key. Original matrix evidence remains available. Each save records the source note, time, editor and previous and saved guideline values. Updates from a stale form are rejected. Submission contacts and portal URLs still require independent verification.

The reviewed response tracker supports acknowledgments, underwriting updates, document requests, stipulations and contract or funding correspondence. These updates are linked to a confirmed submission and shown in the admin tracker. Approval and decline reviews still use the existing offer and sales tracker rules. Approved origination fees are retained on the reviewed response for admin reference. The workflow creates no funding or commission entries from correspondence. Conflicting extracted terms and unclear senders require review.

Conditional industry, state, FICO, NSF, statement coverage and reverse-product rules can require manual review. Verify exact source guidelines and variant eligibility for flagged programs. Routing results indicate guideline fit. Production inventory is retained in place, with the previously verified 55 entries, 47 active and eight inactive as the reconciliation checkpoint.

## Mailbox authorization

The recorded DNS review found Google MX for the root domain. Confirm that `processing@paragonaltcap.com` is an accessible Google Workspace mailbox. Gmail's profile endpoint must return that primary mailbox address. An alias, group, delegated address or a non-Google mailbox does not satisfy the current mailbox identity check. Obtain provider confirmation before configuring OAuth. Use a test-only Gmail label containing synthetic correspondence.

Use a Workspace-approved OAuth client and an offline refresh token granted with `https://www.googleapis.com/auth/gmail.readonly`. Store these server-side Preview values in Vercel settings. Enable access to `oauth2.googleapis.com` and `gmail.googleapis.com`.

| Variable | Preview value |
| --- | --- |
| `PROCESSING_MAILBOX_PROVIDER` | `gmail` |
| `PROCESSING_MAILBOX_APPROVED` | `true` after mailbox consent |
| `PROCESSING_GMAIL_CLIENT_ID` | Workspace-approved OAuth client ID |
| `PROCESSING_GMAIL_CLIENT_SECRET` | OAuth client secret |
| `PROCESSING_GMAIL_REFRESH_TOKEN` | Offline refresh token for the processing mailbox |
| `PROCESSING_GMAIL_LABEL_ID` | Gmail label ID for synthetic correspondence |

Import each page until the label is caught up. Subsequent imports use Gmail history. Expired history restarts the label scan, and the unique message ID prevents duplicate proposals. Confirm the same response IDs appear once, verify the sender and exact PAC reference, review the terms, and confirm that an approved offer appears once. A document request or funding-related email should appear under reviewed correspondence.

## Release order

1. Verify the intended Vercel Preview target is connected to a disposable Supabase project. Keep provider pilots and production sender settings disabled until review and approval.
2. Back up the target database and run the complete [activation preflight SQL](../supabase/release/pac-processing-activation-preflight.sql). Compare the inventory output with the owner's current list in production. The SQL is read-only.
3. Apply the complete [Funder Master editor migration](../supabase/migrations/202611300001_funder_guideline_editor.sql), then the [reviewed correspondence migration](../supabase/migrations/202611300002_reviewed_funder_updates.sql), then the [statement coverage and mailbox migration](../supabase/migrations/202611300003_statement_coverage_and_mailbox_sync.sql). The migrations preserve the funder catalog and original guideline evidence.
4. Run the complete [activation verification SQL](../supabase/release/pac-processing-activation-verify.sql) and the existing [processing verification SQL](../supabase/release/intelligent-processing-verify.sql). Confirm the inventory counts and inactive names match preflight. Apply the matching app in Preview only after approval.
5. The branch disables automatic Vercel deployments through `vercel.json`. After Preview approval, re-enable deployment for this branch or explicitly deploy the tested commit to the disposable Preview. Run synthetic Resend, OpenAI and mailbox checks after their separate approvals. Use a real PDF containing synthetic figures for the OpenAI pilot and compare extracted periods, cents, page evidence and reviewer-approved inputs with independent calculations. Inspect delivery and inbox placement separately for Resend. Production sender or provider activation requires separate owner approval.
6. Obtain approval before merging or deploying to production. Run preflight, apply the three migrations, run verification, then deploy the matching commit. Leave live flags disabled until the corresponding provider is approved. The changes are additive for application rollback. The prior RPC name remains available through the new wrapper, and the previous application can continue reviewing approvals and declines.

## Remaining checks

No external provider credentials were available in this task. Live connectivity, Resend acceptance and delivery, OpenAI PDF extraction, and Gmail mailbox authorization require an approved, configured Preview. Production Vercel access and live guideline inventory could not be independently checked in this environment. The local acceptance database contains repository and synthetic records.
