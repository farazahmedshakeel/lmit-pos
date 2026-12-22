// Minimal stand-in for the DurableObject base class from cloudflare:workers.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
