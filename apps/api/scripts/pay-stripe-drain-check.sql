-- Stripe drain check for the @kiorly/pay-contract 2.0.0 cutover (read-only; run on the target database BEFORE the new image takes traffic).
-- Payments created with pay-contract 1.x carry only the old payment-id metadata key on their Stripe objects. 2.0.0 reads `kiorly_payment_id` first and falls
-- back to `client_reference_id`; a Stripe object that carries only the old key and no client_reference_id (a PaymentIntent or Charge event, not a Checkout Session) is no
-- longer matched by id and resolves through the PSP reference instead (PayService.findPayment). These are the rows to drain (let them finish or poll them to a final state)
-- before the switch, so no webhook has to depend on the fallback.
SELECT id, "pspRef", status, "createdAt"
FROM "PaymentIntent"
WHERE psp = 'stripe'
  AND status IN ('CREATED', 'AUTHORIZED')
ORDER BY "createdAt";
-- A captured payment that may still be refunded or disputed from the Stripe dashboard (an event the platform did not start) is matched by PSP reference only:
SELECT count(*) AS captured_stripe_payments_with_legacy_metadata
FROM "PaymentIntent"
WHERE psp = 'stripe' AND status IN ('CAPTURED', 'PARTIALLY_REFUNDED');
