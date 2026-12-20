// Loaded by int-legacy.ts in disposable Node test processes only. Both runs use the candidate's tests and fixtures.
// Redirect production imports to one physical tree, including dynamic Worker imports. No source text is patched.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const repo = new URL('../../../', import.meta.url).href;
const base = process.env.V41_INT_SOURCE;
const ports = new URL('./legacy-ports.ts', import.meta.url).href;
const service = new URL('./legacy-service.ts', import.meta.url).href;
if (base && /\.test\.(?:ts|mjs)$/u.test(process.argv[1] ?? '')) {
  const source = pathToFileURL(base + '/').href;
  registerHooks({ resolve(specifier, context, next) {
    const from = context.parentURL;
    if (!from?.startsWith(repo) || from.includes('/node_modules/') ||
        !specifier.startsWith('.') && !specifier.startsWith('file:')) return next(specifier, context);
    let url = new URL(specifier, from).href;
    if (url.startsWith(repo + 'dialogue-model/') || url.startsWith(repo + 'workers/')) url = source + url.slice(repo.length);
    if (from !== service && url.endsWith('/workers/tangram-experiment/src/participant-runtime.ts')) return next(service, context);
    // Observe only public builders at the fixture boundary. Leave their internal calls alone.
    if (from !== ports && (!from.includes('/jev-strategy-trial/') || from.endsWith('/trial-session-adapter.ts')) &&
      (/\/jev-strategy-trial\/(?:participant-runtime|turn|generation|visual-decision|plan|prestage|extraction-prompt|semantic-units|jev-input-modes|jev-limit-guard|extraction-runner|local-trial)\.ts$/u.test(url) ||
        from.endsWith('/workers/tangram-experiment/src/index.ts') && url.endsWith('/v2/reception.ts'))) {
      return next(ports, context);
    }
    return next(url, context);
  } });
}
