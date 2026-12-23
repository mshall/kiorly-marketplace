import { runService } from './service-bootstrap';

/**
 * Default entry point. Stage 4 of Docs/SERVICE_SEPARATION_DESIGN.md: this repository deploys ONE service, the marketplace, and the provider zone is a separate service
 * (kiorly-provider-services) reached over signed HTTP only, so `main.js` and `main-marketplace.js` are the same service. It fails closed at start-up without
 * SEPARATION_PEER_PROVIDER_URL and SEPARATION_PORT_SECRET (32+ characters) instead of booting half a monolith.
 */
runService('marketplace');
