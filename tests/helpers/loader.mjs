// Redirects the workerd-only `cloudflare:workers` module to a local shim so
// the real Durable Object classes can run under node:sqlite in tests.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') {
    return { url: new URL('./cloudflare-workers.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
