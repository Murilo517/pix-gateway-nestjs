# ADR 0001: Ports and adapters around the domain

- Status: accepted
- Date: 2026-12-11

## Context

The gateway talks to three things that change for reasons unrelated to the payment rules:
a bank API (each bank exposes the BACEN "API Pix" with its own quirks), a database, and HTTP clients.
Payment rules (when a charge can become paid, what happens on a duplicate notification)
must be testable without any of them.

## Decision

- The charge state machine is a pure function (`applyEvent`) over plain data. No framework, no I/O.
- Application code depends on abstract classes used as ports: `ChargeRepository`, `PixProvider`,
  `IdempotencyStore`, `WebhookEventStore`, `ProviderCallLog`.
- Adapters live at the edges: Prisma/Postgres for storage, `BcbPixProvider` (undici + mTLS) for the bank.
- `AppModule` is the only place that knows which adapter implements which port.

## Consequences

- Unit tests of the domain run in milliseconds. Integration tests swap nothing:
  they run the real adapters against PGlite and the mock PSP.
- Supporting a second bank means writing one adapter, not touching the domain.
- More files than a "service calls Prisma directly" design. Worth it for money-moving code.
