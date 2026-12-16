# Revenue assurance advisor: evaluation

Flag `kiorly.revenue_advisor_ai` (launch-locked, OFF). Evidence: FIXTURE_TESTED. No model vendor has been called.

- The advisor's findings, ordering and steps come from rules. A model may only reword them.
- Sent to a model: rule codes, severities, counts, minor-unit amounts and currency. No names, references or free text.
- A reply is discarded when it introduces a number not in the facts, uses accusation wording, is empty or is too long.
- Evaluation: `apps/api/src/revenue-assurance/ra-advisor-eval.unit.spec.ts` (mock provider over every rule in English and Arabic, plus guard cases).

Limits: the guard does not judge whether wording is accurate or helpful, and its accusation word list is not exhaustive. Before the flag is
turned on with a real model: a provider agreement, and a human review of real-model output on synthetic cases.
