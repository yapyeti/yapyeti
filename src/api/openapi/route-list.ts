import { authGuard } from '@api/guards/auth.guard';
import { RequestHandler, Router } from 'express';

export type Access = 'global' | 'instance';
export type LiveRoute = { method: string; path: string; access?: Access; handlers: RequestHandler[] };

type Layer = {
  handle: RequestHandler & { stack?: Layer[] };
  route?: { path: string; methods: Record<string, boolean>; stack: { method: string; handle: RequestHandler }[] };
};

const UNKNOWN = '/(unknown)';
const mountPaths = new WeakMap<object, string>();

/**
 * Express does not keep the path a router is mounted on, so it is written down while the routers are built.
 * Returns the function that puts `use` back as it was.
 */
export function recordMounts(): () => void {
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf(Router()));
  const original = prototype.use;

  prototype.use = function use(this: { stack: Layer[] }, ...args: unknown[]) {
    const before = this.stack.length;
    const result = original.apply(this, args);
    // Several paths at once cannot be told apart later: the tests stop on this mark.
    const path = typeof args[0] === 'function' ? '' : typeof args[0] === 'string' ? args[0] : UNKNOWN;
    for (const layer of this.stack.slice(before)) mountPaths.set(layer, path);
    return result;
  };

  return () => {
    prototype.use = original;
  };
}

function accessOf(handlers: RequestHandler[]): Access | undefined {
  if (handlers.includes(authGuard.globalApikey)) return 'global';
  if (handlers.includes(authGuard.apikey)) return 'instance';
  return undefined;
}

/** Every route the router answers, read from the router itself: a new one appears here without touching a list. */
export function listRoutes(router: unknown, prefix = ''): LiveRoute[] {
  return (router as { stack: Layer[] }).stack.flatMap((layer) => {
    if (layer.route) {
      const { path, methods, stack } = layer.route;
      return Object.keys(methods).map((method) => {
        const handlers = stack.filter((step) => !step.method || step.method === method).map((step) => step.handle);
        return { method: method.toUpperCase(), path: joined(prefix, path), access: accessOf(handlers), handlers };
      });
    }

    if (!layer.handle.stack) return [];
    return listRoutes(layer.handle, joined(prefix, mountPaths.get(layer) ?? UNKNOWN));
  });
}

function joined(prefix: string, path: string): string {
  return `${prefix}/${path}`.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
}
