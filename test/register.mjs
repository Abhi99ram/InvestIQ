// Lets `node --test` load the app's ESM source the way Next.js does:
// extensionless relative imports ("./market") and package subpaths ("next/server").
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (err?.code !== 'ERR_MODULE_NOT_FOUND' && err?.code !== 'ERR_UNSUPPORTED_DIR_IMPORT') throw err;
      for (const suffix of ['.js', '/index.js', '.mjs']) {
        try {
          return nextResolve(specifier + suffix, context);
        } catch { /* try next */ }
      }
      throw err;
    }
  },
});
