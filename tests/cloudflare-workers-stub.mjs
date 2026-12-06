// Test-only stand-in for the Workers runtime module. The DO class stores its
// own ctx/env, so this base only needs to accept the constructor arguments.
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.baseInitialized = true;
  }
}
