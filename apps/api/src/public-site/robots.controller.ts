import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { etagMatches, etagOf, textSecurityHeaders } from './headers';
import { buildRobots } from './robots';
import { siteCfg } from './site.config';
import { SeoSettingsService } from '../seo-settings/seo-settings-public';

@Injectable()
export class RobotsController {
  constructor(private readonly settings: SeoSettingsService) {}
  handle = async (req: Request, res: Response): Promise<void> => {
    const c = siteCfg();
    const extraDisallow = c.indexable ? (await this.settings.effective('kiorex-marketplace')).robots.disallow : [];
    const body = buildRobots({ indexable: c.indexable, canonicalHost: c.canonicalHost, locales: c.servedLocales, extraDisallow });
    const etag = etagOf(body);
    res.set({ ...textSecurityHeaders(), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300, s-maxage=3600', ETag: etag, ...(c.indexable ? {} : { 'X-Robots-Tag': 'noindex' }) });
    if (etagMatches(req.headers['if-none-match'], etag)) { res.status(304).end(); return; }
    res.status(200).send(body);
  };
}
