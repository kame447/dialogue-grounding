import { pathToFileURL } from 'node:url';
import { openRemoteValidationProxy, ValidationTransportError } from './transport.ts';

export async function checkRemoteValidation(outDir: string) {
  const remote = await openRemoteValidationProxy(outDir);
  try { return { ready: true, model: remote.model, paidCalls: 0 }; }
  finally { await remote.dispose(); }
}

async function main() {
  if (process.argv.length !== 5 || process.argv[2] !== '--check' || process.argv[3] !== '--out') {
    throw new ValidationTransportError('explicit_mode');
  }
  console.log(JSON.stringify(await checkRemoteValidation(process.argv[4])));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(JSON.stringify({ ready: false, code: error instanceof ValidationTransportError ? error.code : 'remote_binding_unavailable', paidCalls: 0 }));
    process.exitCode = 1;
  });
}
