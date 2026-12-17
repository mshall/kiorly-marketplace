# Content hub and the CMS publishing lifecycle

> How a public content page moves from draft to published and back, with two people involved.

## Purpose {#purpose}

The Content hub is the one place for public marketplace and business content. It links to the SEO, Plans and landing-page tools and runs a single publishing workflow: draft, check, preview, review, approve, schedule, publish, verify, and restore an earlier version.

## Who this is for {#who}

Marketing, growth, legal and super admin seats. Each surface (Marketplace, Business, shared Governance) is limited to its own seats.

## Required permissions {#permissions}

Read: cc.content.read. Edit, validate, preview, submit, schedule and withdraw need a write seat. Approve, reject, publish, verify and restore need an approver seat (legal or a super admin of that surface). Marketplace editors cannot change Business content and the other way round; the shared Governance surface is for legal and break-glass seats.

## Prerequisites {#prerequisites}

The CMS publishing switch is on (CONTROL_CENTER_CMS_PUBLISH_ENABLED). Text is entered in English and Arabic.

## Where to find it {#where}

Sidebar: Content (Governance), Marketplace content or Business content, depending on your workspace.

## Navigation path {#navigation}

Workspace, Content entry, then the Page builder panel on the page.

## Screen overview {#screen}

Hub links (SEO, Plans, Landing pages, Growth SEO, each shown only if you may open it), the publishing panel with the pipeline of states and counts, a content operations summary, the page builder with the document list, and the media library panel.

## Field explanations {#fields}

Slug (document address), title in English and Arabic, locale tab (en or ar), blocks (constrained building blocks; no scripts or unsafe HTML), a reason, and a schedule time for scheduling. Content types are constrained templates such as marketplace page, business page, FAQ, banner, announcement and legal text.

## Step by step {#steps}

1. Open Content and select Create after entering a slug and both titles.
2. Build the page from blocks, in English and in Arabic.
3. Select validate, then preview, and read the preview.
4. Select submit for review.
5. A different approver selects approve (or reject with a note).
6. Optionally pick a time and select schedule; otherwise approver selects publish.
7. Select verify after publishing to confirm the staged output is live.

## Expected result {#result}

The document moves through DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED and VERIFIED. The counts in the panel follow. Earlier versions stay in history.

## Synthetic example {#example}

Synthetic: create document faq-synthetic-001 with the title Synthetic FAQ, add one text block in each language, validate, preview, submit. A second synthetic approver approves and publishes it; the panel count for PUBLISHED rises by one.

## States {#states}

DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED, VERIFIED, and the side states REJECTED, WITHDRAWN and SUPERSEDED (an older published version replaced by a newer one).

## Approvals {#approvals}

Maker-checker: the author submits, a different approver decides. Legal text and the shared surface are approved by legal or break-glass seats only.

## Common errors {#errors}

CMS publishing is off: switch false. FORBIDDEN_SURFACE or FORBIDDEN_SCOPE: the document is on a surface or market your seat does not cover. PUBLISH_AT_REQUIRED: pick a time before scheduling. A validation failure lists the block or field to fix.

## Troubleshooting {#troubleshooting}

Buttons you expect are missing: you hold a write seat but not an approver seat, or the opposite. A hub link is missing: you may not open that tool. Counts show unavailable: the summary source did not answer; reload once.

## Undo and recovery {#undo}

Withdraw a document that is not yet published. To go back after publishing, use restore on an earlier version: it creates a new draft with that content and keeps the whole history, then go through review again.

## Security {#security}

No clinical attachments are accepted as public media. Only constrained blocks are allowed. Administrative Help Center articles are never read by the public CMS and cannot be published to it. Every step is audited.

## Related articles {#related}

Approvals inbox, Glossary, Using the Help Center.

## Glossary {#glossary}

Surface: Marketplace, Business or shared Governance. Staging: the prepared public output of a published document. Restore: new draft from an old version.

## Last verified version {#verified}

Checked against build main@60bce35c on 2026-12-17 by reading the console page and its API; article version 1.0.0. If the console has changed since, trust the screen and report the difference with the feedback button.
