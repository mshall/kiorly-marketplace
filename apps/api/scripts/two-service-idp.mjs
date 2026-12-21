#!/usr/bin/env node
// Identity stub for the two-service job: serves one RS256 public key at /jwks on port 4400 and writes the matching PRIVATE key (JWK) to $TWO_SERVICE_KEY_FILE
// so the jest harness signs tokens the provider service verifies against `${OIDC_ISSUER}/jwks`. Throwaway key, CI only, never a real credential.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';

const file = process.env.TWO_SERVICE_KEY_FILE;
if (!file) { console.error('two-service-idp: TWO_SERVICE_KEY_FILE is required'); process.exit(2); }
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pub = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
writeFileSync(file, JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256' }), { mode: 0o600 });
const server = createServer((req, res) => {
  if (req.url === '/jwks') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [pub] })); } else { res.statusCode = 404; res.end(); }
});
server.listen(Number(process.env.TWO_SERVICE_IDP_PORT ?? 4400), () => console.log('two-service-idp: listening'));
