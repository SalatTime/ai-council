/**
 * Payment boundary. The pilot never calls a billing provider, never opens a
 * checkout and never automatic renewals. The flag is false by default and a future
 * integration must be reviewed for legal/tax eligibility before it is enabled.
 */
import { PLANS } from "./schemas.js";

export function createPaymentService({ flags = {}, audit = () => {} } = {}) {
  const enabled = flags.PAYMENT_ENABLED === true;

  return {
    enabled,
    plans: PLANS,
    async requestUpgrade(planId) {
      audit("billing.request_blocked", { planId, enabled });
      if (!enabled) {
        return {
          ok: false,
          code: "PAYMENTS_DISABLED",
          message: "Payments are disabled in this pilot. No card was requested, no charge was made and no subscription started.",
        };
      }
      return {
        ok: false,
        code: "PAYMENT_PROVIDER_NOT_CONFIGURED",
        message: "No billing provider is configured. A manual pilot activation requires legal and payout eligibility review.",
      };
    },
  };
}
