# PIX Gateway (NestJS)

[![CI](https://github.com/Murilo517/pix-gateway-nestjs/actions/workflows/ci.yml/badge.svg)](https://github.com/Murilo517/pix-gateway-nestjs/actions/workflows/ci.yml)
![Node.js 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A production-style service that creates **PIX** charges (Brazil's instant payment system) on a bank's
API and tracks them until they are paid. It is a small codebase built around the problems that
make payment integrations hard in real life:

- **mTLS** to the bank, with **OAuth2** tokens cached, refreshed early and fetched once under load
- **Idempotency-Key** on the public API, so partners can retry without creating duplicate charges
- **Retries with backoff and jitter** only where retrying is safe
- **Signed webhooks** with replay protection and deduplication (at-least-once delivery)
- **Reconciliation** job that recovers payments whose webhook never arrived
- **Audit trail** of every bank call, with secrets and personal data (CPF/CNPJ) redacted
- **RFC 9457 problem details** for every error

It runs end to end on a laptop: a bundled **mock PSP** speaks the BACEN "API Pix" over mTLS,
and an embedded Postgres (PGlite) removes the need for Docker.

```bash
git clone https://github.com/Murilo517/pix-gateway-nestjs.git
cd pix-gateway-nestjs
npm install
npm run demo        # Postgres + mock bank + gateway, then a full payment, in one command
```

Requirements: Node.js 22+ and OpenSSL (used once to generate throwaway mTLS certificates).

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant C as Partner system
    participant G as PIX Gateway
    participant DB as Postgres
    participant B as Bank (PSP)

    C->>G: POST /v1/charges (x-api-key, Idempotency-Key)
    G->>DB: claim Idempotency-Key (INSERT ... ON CONFLICT DO NOTHING)
    G->>DB: insert charge PENDING (txid derived from the key)
    G->>B: OAuth2 token (mTLS, cached)
    G->>B: PUT /v2/cob/{txid} (mTLS, retried with backoff)
    B-->>G: charge + BR Code ("PIX copia e cola")
    G->>DB: store QR payload, store response for replays
    G-->>C: 201 Created { pixCopyPaste, status: PENDING }

    Note over B: payer pays with their bank app
    B->>G: POST /v1/webhooks/pix (HMAC signed)
    G->>DB: PENDING → PAID (dedup by endToEndId, optimistic lock)

    loop every minute
        G->>B: GET /v2/cob/{txid} for stale PENDING charges
        G->>DB: fix status (paid / expired / cancelled)
    end
```

## Design decisions

| Problem | Decision | Where |
|---|---|---|
| A timeout on "create charge" is ambiguous; a blind retry can create a second charge | Use `PUT /cob/{txid}` with a txid **derived from the Idempotency-Key**, and persist before calling the bank | [ADR 0002](docs/adr/0002-client-generated-txid.md) |
| Partners retry on flaky networks | Idempotency-Key with replay, 409 while running, 422 on body mismatch | [ADR 0003](docs/adr/0003-idempotency-keys.md) |
| Webhooks get duplicated, delayed or lost | HMAC + timestamp, dedup by `endToEndId`, idempotent state machine, reconciliation job | [ADR 0004](docs/adr/0004-webhooks-and-reconciliation.md) |
| Webhook and reconciliation may update the same charge at once | Optimistic concurrency (`version` column, compare-and-set) | `PrismaChargeRepository.save` |
| Bank tokens expire or get revoked mid-flight | Token cache with early refresh, single-flight, invalidate on 401 and retry once | `TokenManager` |
| Retrying everything amplifies outages | Retry only network errors, 401 (once), 429 and 5xx; full-jitter backoff | `withRetry`, `BcbPixProvider` |
| Bank responses are external input | Validated with zod before use | `BcbPixProvider` |
| Money and floats do not mix | Integer cents internally, decimal strings only at the bank boundary | `common/money.ts` |
| Payment rules must be testable without I/O | Pure state machine + ports and adapters | [ADR 0001](docs/adr/0001-ports-and-adapters.md) |

## API

Interactive docs at `/docs` (OpenAPI). Main endpoints:

```bash
# Create a charge
curl -X POST http://localhost:3000/v1/charges \
  -H 'x-api-key: demo-key' \
  -H 'Idempotency-Key: 6f1c2b0e-order-1234' \
  -H 'content-type: application/json' \
  -d '{"amountCents": 1050, "description": "Membership - June", "expiresInSeconds": 3600}'
```

```json
{
  "id": "f065a83e-4e68-47bf-867c-7b204abe2bb3",
  "txid": "6503c823acb4a21020554acad954473d",
  "status": "PENDING",
  "amountCents": 1050,
  "pixCopyPaste": "00020101021226750014br.gov.bcb.pix2553mock-psp.local/qr/v2/...6304DBD9",
  "expiresAt": "2026-12-11T12:54:08.980Z",
  "paidAt": null,
  "endToEndId": null
}
```

```bash
# Read it
curl http://localhost:3000/v1/charges/f065a83e-4e68-47bf-867c-7b204abe2bb3 -H 'x-api-key: demo-key'
```

Errors always use `application/problem+json`:

```json
{
  "type": "https://pix-gateway.dev/problems/payment-provider",
  "title": "payment provider error",
  "status": 503,
  "detail": "The payment provider is temporarily unavailable. Retry with the same Idempotency-Key.",
  "instance": "/v1/charges"
}
```

## Tests

```bash
npm test            # unit: state machine, BR Code CRC, retry, token cache, signatures, redaction
npm run test:e2e    # real HTTP + real Postgres (PGlite) + mock bank over real mTLS
npm run check       # lint + typecheck + all tests
```

The end-to-end suite covers the failure modes, not only the happy path:

- bank returns 503 three times → API answers 503 with `Retry-After` → retry with the same key completes **the same** charge
- same Idempotency-Key replayed → identical response; different body → 422
- bank revokes the OAuth token → one new token, request succeeds
- webhook delivered twice → no change; bad signature → 401; wrong amount → charge stays `PENDING`
- webhook lost → reconciliation marks the charge `PAID`; unpaid charge past expiry → `EXPIRED`
- connection without a client certificate → refused by the bank (mTLS)

CI runs everything on every push, plus the migrations against a real Postgres 17.

## Running with Docker

```bash
npm run certs                 # throwaway CA + client/server certificates for mTLS
docker compose up --build     # Postgres 17 + mock PSP + gateway on :3000
```

## Project layout

```
src/
  charges/          domain (state machine, repository port), service, controller, DTOs
  pix-provider/     PixProvider port, BACEN API client (mTLS, OAuth2, retries), token cache
  webhooks/         signed webhook receiver
  reconciliation/   periodic job that heals missed webhooks
  idempotency/      Idempotency-Key interceptor and store port
  persistence/      Prisma adapters (Postgres)
  audit/            PSP call log port and redaction
  pix/              BR Code (EMV) builder and CRC16
mock-provider/      fake bank: BACEN API Pix subset over mTLS, fault injection, signed webhooks
prisma/             schema and migrations
docs/adr/           architecture decision records
```

## Stack

TypeScript · Node.js 24 · NestJS · Prisma 7 · PostgreSQL · undici · zod · Jest · Docker · GitHub Actions

## Scope

This is a portfolio project. It implements the subset of the BACEN API Pix needed for immediate charges
(`cob`). Refunds (`devolução`), due-date charges (`cobv`) and multi-bank routing are natural next steps
and would plug into the same ports. No code or data from any employer or client is included.

## Author

**Murilo Sena Rocha**, software engineer working on payment and banking integrations
(PIX, TEF, bank APIs, ERP) with Node.js, TypeScript and NestJS.

[LinkedIn](https://www.linkedin.com/in/murilosena517) · [GitHub](https://github.com/Murilo517) · [Portfolio](https://portfolio-murilo517.vercel.app)
