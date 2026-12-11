# ADR 0003: Idempotency-Key on charge creation

- Status: accepted
- Date: 2026-12-11

## Context

Partners call `POST /v1/charges` from unreliable networks. If a response is lost, the partner
does not know whether the charge exists. Without protection, a retry creates a second charge.

## Decision

Follow the IETF draft *The Idempotency-Key HTTP Header Field*:

| Situation                                   | Response                                      |
|---------------------------------------------|-----------------------------------------------|
| New key                                     | Process, store the response                   |
| Same key, same body, finished               | Replay stored response, `Idempotent-Replayed: true` |
| Same key, same body, still running          | `409 Conflict`                                |
| Same key, different body                    | `422 Unprocessable Entity`                    |
| First attempt failed with 5xx               | Key released, so the retry runs again         |

- Keys are scoped per API client and route, and expire after 24 h.
- The claim is `INSERT ... ON CONFLICT DO NOTHING` on the `(scope, key)` primary key,
  so concurrent requests cannot both win, without relying on exceptions.

## Consequences

- Safe retries for partners with no coordination.
- 4xx answers are stored too: replaying a validation error is correct, re-validating would be wasteful.
