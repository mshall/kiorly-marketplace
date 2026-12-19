import { runService } from './service-bootstrap';

/** PROVIDER service entry point (stage 4 of Docs/SERVICE_SEPARATION_DESIGN.md): provider zone + SHARED platform. The monolith entry point is main.ts. */
runService('provider');
