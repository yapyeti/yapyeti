// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { RouterBroker } from '@api/abstract/abstract.router';
import express, { Router } from 'express';
import { existsSync } from 'fs';
import path from 'path';

const panelFolder = () => path.join(process.cwd(), 'manager', 'dist');

/** The web panel is optional: without its files, the API runs the same and does not announce it. */
export const hasPanel = () => existsSync(path.join(panelFolder(), 'index.html'));

export class ViewsRouter extends RouterBroker {
  public readonly router: Router;

  constructor() {
    super();
    this.router = Router();

    const basePath = panelFolder();
    const indexPath = path.join(basePath, 'index.html');

    this.router.use(express.static(basePath));

    this.router.get('/{*splat}', (req, res) => {
      res.sendFile(indexPath);
    });
  }
}
