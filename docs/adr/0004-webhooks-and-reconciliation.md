# ADR 0004: Webhooks are an optimization, reconciliation is the guarantee

- Status: accepted
- Date: 2026-12-11

## Context

The PSP notifies received PIX payments through webhooks. Delivery is at-least-once:
notifications can be duplicated, delayed, arrive out of order, or never arrive at all
(our deploy, their outage, a firewall change).

## Decision

1. **Authenticity**: webhooks carry `x-pix-signature: t=<unix>,v1=<HMAC-SHA256(t.body)>`.
   The signature covers the raw bytes and the timestamp; requests older than 5 minutes are rejected
   (replay protection); comparison is constant-time. In production with a real bank, the same endpoint
   sits behind mTLS at the edge (the BACEN standard), and the HMAC check stays as defense in depth.
2. **Deduplication**: payments are keyed by `endToEndId` (unique per PIX in the Brazilian system).
   The state machine is idempotent as well, so a duplicate that slips through is a no-op.
3. **Fast acknowledgement**: business problems (unknown txid, wrong amount) are logged and answered with
   `2xx`; returning an error would only make the PSP retry something that will never succeed.
4. **Reconciliation**: a periodic job asks the PSP about every `PENDING` charge not checked recently and
   applies what it finds (paid, removed, expired). Optimistic locking (`version` column) prevents the job
   and a webhook from overwriting each other.

## Consequences

- A lost webhook delays a status change by at most one reconciliation interval; it never loses a payment.
- An amount mismatch keeps the charge `PENDING` and logs an error for a human to handle (refund or accept).
