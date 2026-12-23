#!/usr/bin/env node
// Prints `export` lines for the partner client keys/secrets the marketplace harness pins (env-setup.ts) from the published contract defaults, so the provider process uses the same
// throwaway test values as the fakes (never real credentials). Used by the two-service job and the local runbook.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
const { PARTNER_DEV_DEFAULTS: d } = require('@kiorly/contracts');
const map = { KIORLY_PHARMACY: d.pharmacy, KIORLY_LAB: d.lab, KIORLY_LAB_NURSE: d.labNurse };
for (const [p, v] of Object.entries(map)) if (v) for (const [k, key] of [['CLIENT_KEY', 'clientKey'], ['CLIENT_SECRET', 'clientSecret'], ['WEBHOOK_SECRET', 'webhookSecret']]) if (v[key]) console.log(`export ${p}_${k}='${v[key]}'`);
