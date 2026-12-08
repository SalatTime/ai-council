# Payments blocker

## Current state

`PAYMENT_ENABLED` is `false`.

- No payment provider is connected.
- No checkout page, card field, wallet, invoice or payout flow is live.
- No subscription is created automatically.
- No automatic renewal, auto-recharge or dunning exists.
- No commission, escrow or success fee is charged.
- Buyers do not pay MatchBrief in this pilot.
- The Growth and Scale prices on `pricing.html` are **hypotheses**, not a live offer.

The payment module in `marketplace/js/payments.js` always returns a disabled result unless a provider is explicitly configured. Even if the flag were changed, the service returns `PAYMENT_PROVIDER_NOT_CONFIGURED` because no provider integration exists. This is intentional.

## Paid plans never buy matching priority

This is a product rule, not a pricing tactic:

- Every provider must match the buyer's stated criteria.
- Every opportunity uses the same rules-based score.
- No plan changes the order, the score, eligibility or which buyer sees a provider.
- Every introduction still requires the buyer's explicit approval.
- Paid plans may only unlock higher limits, extra opportunities, analytics, saved presets and workflow tools.

The pricing page states this in public. The database has no plan-dependent matching branch.

## Published competitor benchmarks

These are third-party prices, not MatchBrief prices. They are recorded to keep
the pilot's hypotheses honest and must be re-checked before any public claim.

| Service | Published benchmark | Source |
| --- | --- | --- |
| Sortlist | Free provider profile; Sortlist+ from €129/month; opportunity fees from 20 credits. | <https://www.sortlist.fr/providers/pricing> |
| Clutch | Free Basic profile; Verified at $499/year; advertising packages require a 12-month initial commitment. | <https://clutch.co/get-listed> |

MatchBrief is not affiliated with either service. Its Growth and Scale prices
remain pilot hypotheses and are not a live offer.

## Why billing is blocked

### 1. Payment-provider acceptance is not confirmed

Marketplaces, lead-generation products and human-services brokerage can fall inside restricted-business or acceptable-use policies. A provider may classify MatchBrief as a marketplace or a services intermediary even though MatchBrief only sells software access. Written acceptance from the payment provider is required before any charge.

### 2. Legal and tax structure is not confirmed

Before charging providers, the operator needs:

- a legal entity and contracting name
- provider terms, cancellation and refund policy
- tax treatment (VAT/GST/sales tax, place of supply, invoices)
- records and accounting
- sanctions and restricted-party checks
- dispute and chargeback handling
- consumer-law review where applicable
- data-processing terms

### 3. Payout support is not verified

MatchBrief does not currently need to pay providers because buyers pay providers directly. Do not invent payout, escrow, split-payment or stored-value support. If a future model requires payouts, it needs a separate legal and provider review.

### 4. No production billing infrastructure

There is no billing database, webhook endpoint, idempotency layer, reconciliation job, invoice archive or tax report. Activating a price before these exist would create unfunded operational and legal risk.

## Manual pilot workflow (not active)

A manual pilot may be considered only after all of the following are true:

1. The operator has a legal entity and a written provider agreement.
2. The payment provider has accepted the business in writing.
3. Tax and invoicing treatment is documented.
4. A refund/cancellation policy is published.
5. A human can activate a plan in the database without a card charge.
6. A human can reverse the activation.
7. The provider understands that payment buys software access, not leads, exclusivity, ranking or a guaranteed outcome.
8. The activation is recorded in the audit log.
9. No buyer contact data is sold.

Even then, the manual workflow must not create a subscription, auto-renew, payout or commission. It is a time-boxed pilot activation, not a live billing system.

## What must not be built or claimed

- Do not add Stripe, Paddle, Gumroad, PayPal or any other live checkout without written approval and a new security review.
- Do not add a card form to the static site.
- Do not add auto-renewal or auto-recharge.
- Do not claim that providers can "buy leads".
- Do not claim that payment guarantees ranking, exclusivity or results.
- Do not claim payout support that does not exist.
- Do not add a buyer checkout.
- Do not enable a paid plan in the UI while the flag is false.

## Acceptance criteria before activation

- [ ] Payment provider written acceptance
- [ ] Legal entity and provider terms
- [ ] Tax and invoice treatment
- [ ] Refund and cancellation policy
- [ ] Chargeback and dispute process
- [ ] Sanctions/restricted-party screening
- [ ] Billing webhook idempotency and signature verification
- [ ] Reconciliation and audit trail
- [ ] Customer support process
- [ ] Security review
- [ ] Explicit owner approval

Until then: **billing stays disabled**.
