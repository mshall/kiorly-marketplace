# Event contracts (generated)

## SDK webhook events (schema version 1, signed, ids and codes only)

| Type | Summary | Payload fields |
|---|---|---|
| patient.registered | A local registration was confirmed | subjectRef, orgRef, localRef |
| patient.link.confirmed | A local record was linked to a Passport subject | subjectRef, orgRef, linkId |
| patient.invited | An activation invitation was queued | subjectRef, orgRef, invitationId |
| consent.requested | Access was requested from the patient | subjectRef, orgRef, requestId, purpose |
| document.requested | A document was requested through consent | subjectRef, orgRef, requestId, documentKind |
| document.released | A document was released (id only, no content) | subjectRef, orgRef, documentId, recipient |
| verification.completed | An identity verification finished | subjectRef, orgRef, verificationId, outcome |
| arrival.recorded | Arrival was recorded | subjectRef, orgRef, reference |
| payment.requested | A payment request exists (amount in the payment system, not here) | subjectRef, orgRef, paymentRequestId |
| portal.launched | A portal launch was issued | subjectRef, orgRef, launchId |
| identity.conflict.resolved | An identity conflict was resolved | subjectRef, orgRef, conflictId, decision |

## Messaging Hub canonical events (V2 s21)

| Type | Aliases | Producers | Class | Consent class | Purpose | Dedupe fields | Failure policy |
|---|---|---|---|---|---|---|---|
| patient.invited | PatientInvited | CLINIC, PHARMACY, LAB, DENTAL, RADIOLOGY, NURSING, PASSPORT | TRANSACTIONAL | SERVICE | Invite a person to activate their own Passport (transactional, never promotional) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| passport.activated | PassportActivated | PASSPORT | TRANSACTIONAL | SERVICE | Confirm the person activated their Passport | recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| patient.link.requested | PatientLinkRequested | PASSPORT, CLINIC, PHARMACY, LAB, DENTAL, RADIOLOGY, NURSING | SECURITY (urgent) | SERVICE | Ask the person to confirm a link between a local record and their Passport | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| patient.link.confirmed | PatientRecordLinked | PASSPORT | TRANSACTIONAL | SERVICE | Tell the person a link now exists | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| consent.requested | ConsentRequested | PASSPORT, CLINIC, LAB, DENTAL, RADIOLOGY, NURSING, PHARMACY | TRANSACTIONAL | SERVICE | Ask the person to decide on an access request | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| consent.revoked | PatientConsentRevoked | PASSPORT | SECURITY (urgent) | SERVICE | Confirm the person withdrew access | recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| document.available | DocumentAvailable | CLINIC, LAB, DENTAL, RADIOLOGY, PHARMACY | TRANSACTIONAL | SERVICE | Tell the person a document is ready in their Passport (no title, no content) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| appointment.confirmed | APPOINTMENT_CONFIRMED, AppointmentConfirmed | CLINIC, DENTAL, LAB, RADIOLOGY, NURSING, MARKETPLACE | TRANSACTIONAL | SERVICE | Confirm a booking (time and place come from the booking, not from the event) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| payment.received | PaymentReceived, DentalPaymentRecorded, LabPaymentRecorded | CLINIC, PHARMACY, LAB, DENTAL, RADIOLOGY, NURSING, KIORLY_PAY | TRANSACTIONAL | SERVICE | Acknowledge a payment (no amount line items, no service names) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| referral.completed | ReferralCompleted | CLINIC, LAB, DENTAL, RADIOLOGY, NURSING | TRANSACTIONAL | SERVICE | Tell the person a referred service was completed | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| result.released | LabResultReleased, ResultReleased | LAB, RADIOLOGY, CLINIC | TRANSACTIONAL | SERVICE | Tell the person a result was released (never what it says) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| followup.due | FollowupDue | CLINIC, DENTAL, NURSING, LAB, RADIOLOGY | TRANSACTIONAL | SERVICE | Remind the person a follow-up is due (no reason) | orgRef, recipientRef, entityRef | 5 attempts, backoff 30s/120s/600s/3600s, then DEAD_LETTER |
| marketplace.invitation.available | MarketplaceInvitationAvailable | MARKETPLACE | PROMOTIONAL | MARKETING | Offer, never impose, voluntary Marketplace enrolment; optional and promotional | recipientRef, entityRef | 2 attempts, backoff 3600s, then DEAD_LETTER |

Webhook signature: `Kiorly-Signature: t=<unix ms>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>`; tolerance 5 minutes; up to two secrets active during rotation; retry schedule 0s, 30s, 2m, 10m, 1h, 6h then dead letter; consumers must be idempotent on the envelope id.
