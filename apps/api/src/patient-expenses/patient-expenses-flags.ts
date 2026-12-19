/**
 * V7-E (Kiorly Patient First 07, section 07): environment switches for the private expense ledger.
 * Same mechanism as the passport lanes: code default OFF unless explicitly "true"; the kx-test env template sets them for TEST. No registry flag is created or flipped here.
 * BASIC (P0): manual expenses, optional receipt, duplicate review. ADVANCED (P1): reimbursements, refunds, insurance, installments, summaries, family breakdown, export.
 */
export const EXPENSES_VAR = 'PATIENT_EXPENSES_ENABLED';
export const EXPENSES_ADV_VAR = 'PATIENT_EXPENSES_ADVANCED_ENABLED';
export const expensesOn = (): boolean => process.env[EXPENSES_VAR] === 'true';
export const expensesAdvancedOn = (): boolean => expensesOn() && process.env[EXPENSES_ADV_VAR] === 'true';
