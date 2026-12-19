import { runService } from './service-bootstrap';

/** MARKETPLACE service entry point (stage 4 of Docs/SERVICE_SEPARATION_DESIGN.md): marketplace zone + SHARED platform. The monolith entry point is main.ts. */
runService('marketplace');
