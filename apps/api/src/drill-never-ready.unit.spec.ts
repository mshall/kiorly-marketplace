import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { setupApp } from './app.setup';

@Controller('health')
class FakeHealthController {
  @Get('ready') ready() { return { status: 'ready' }; }
  @Get('live') live() { return { status: 'live' }; }
}

describe('DRILL (W287, G13 case H): readiness never 200', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const m = await Test.createTestingModule({ controllers: [FakeHealthController] }).compile();
    app = m.createNestApplication();
    setupApp(app);
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  it('GET /api/v1/health/ready answers 503, with and without a query or trailing slash', async () => {
    for (const u of ['/api/v1/health/ready', '/api/v1/health/ready/', '/api/v1/health/ready?probe=1']) {
      const r = await request(app.getHttpServer()).get(u);
      expect(r.status).toBe(503);
      expect(r.body.status).toBe('DRILL_NEVER_READY');
    }
  });
  it('liveness is untouched (the container stays up; only readiness fails)', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health/live');
    expect(r.status).toBe(200);
  });
});
