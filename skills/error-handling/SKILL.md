---
name: error-handling
description: Language-agnostic error handling concepts and techniques, covering error classification, typed errors, propagation, boundaries, retries, circuit breakers, logging, and user-facing messages. Use when designing error types or failure responses, adding retries or timeouts for unreliable dependencies, reviewing code for swallowed errors, or debugging cascading failures.
---

# Error Handling

Concepts and techniques that apply in any language. Express them with the idioms of the codebase at hand (exceptions, result types, error values) and follow its existing conventions.

## Core Principles

1. **Fail fast.** Detect invalid state where it first appears, not several layers later.
2. **Errors are structured data.** Callers must not parse message strings to decide what to do.
3. **Never swallow silently.** Every handler recovers, propagates, or records the error.
4. **Separate audiences.** Users get a safe, actionable message. Operators get full context.
5. **Errors are part of the contract.** Document what each public operation can fail with.

## Classify the Failure First

The category decides the response.

| Category | Examples | Response |
|---|---|---|
| Expected domain outcome | Not found, conflict, invalid input | Return it to the caller as a normal, typed result |
| Transient | Timeout, rate limit, service unavailable | Retry within limits, then degrade or fail |
| Permanent external | Bad credentials, rejected request | Fail without retrying and report |
| Programmer bug | Broken invariant, null where impossible | Fail loudly and fix the code. Do not recover locally |

## Model Errors as Types

Give each error:

- A **stable code** that machines can match (`NOT_FOUND`, `RATE_LIMITED`)
- A **message** for developers
- **Context**: the operation and relevant identifiers
- The **original cause**
- Where useful, whether it is **retryable**

Keep the set of types small. Add one only when a caller would handle it differently.

**Signalling style.** Use explicit results or error values when failure is routine and the caller must deal with it. Use exceptions for failures that the immediate caller cannot handle, if the language supports them. Do not mix both styles for the same kind of failure in one module.

## Propagate with Context

- Add what you were trying to do at each meaningful layer, and keep the cause chain.
- Translate errors at layer boundaries. A storage "no rows" error becomes a domain "user not found". Do not leak driver or vendor errors upward.
- Catch narrowly. A catch-all belongs only at a boundary.
- Log **once**, where the error is handled. Logging and re-raising at every layer produces duplicate noise.
- Release resources on every path with the language's scoped cleanup construct.
- Make background and concurrent work report failures to an owner. No fire-and-forget.

## Handle at Boundaries

A boundary is where an error stops propagating: a request handler, job consumer, CLI entry point, event loop, or UI component tree.

At each boundary:

1. Map known errors to the protocol's response (status code, exit code, fallback view).
2. Treat everything else as unexpected: record full details and return a generic message.
3. Contain the blast radius. One failed request, job, or widget must not take down the rest.

Validate external input at the entry boundary and report all field problems together.

## Resilience Techniques

### Timeouts

Put a timeout on every network call and lock wait. Pass a remaining deadline or cancellation signal downstream so that abandoned work stops.

### Retry with Exponential Backoff

Retry only when the failure is transient **and** the operation is idempotent (or carries an idempotency key).

```text
for attempt in 1..max_attempts:
    result = call(timeout)
    if result succeeded: return result
    if not retryable(result) or attempt == max_attempts: return result
    delay = random(0, min(max_delay, base_delay * 2^(attempt - 1)))
    if delay exceeds remaining_deadline: return result
    sleep(delay)
```

- Randomize the delay (jitter) so that clients do not retry in step.
- Honor server hints such as `Retry-After`.
- Do not retry client errors, except those that mean "try later" (timeout, rate limit).
- Retry at one layer only. Nested retries multiply load.

### Circuit Breaker

Stop calling a dependency that keeps failing.

- **Closed:** calls pass. Failures are counted.
- **Open:** after a threshold, calls fail immediately for a cool-down period.
- **Half-open:** a few trial calls pass. Success closes the circuit, failure reopens it.

### Isolation and Degradation

- Bound concurrency and queues per dependency (bulkhead) so that one slow service cannot exhaust shared resources.
- Where a safe fallback exists (cached data, reduced feature), use it and record that you did. A fallback must not disguise a failure as success.
- For multi-step writes, use a transaction. Across services, make steps idempotent and define compensating actions.

## User-Facing Messages

- Map error codes to messages in one place, with a generic default.
- Say what happened and what the user can do next.
- Never expose stack traces, queries, file paths, or internal identifiers. A correlation ID is fine.

For APIs, use one error envelope everywhere:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [] } }
```

## Observability

- Record the code, cause chain, operation, and correlation ID as structured fields.
- Never log secrets or personal data.
- Alert on rates and user impact, not on each expected domain outcome.

## Review Checklist

- [ ] No empty or silent handlers
- [ ] Original cause preserved when wrapping or translating
- [ ] Each boundary maps known errors and masks unknown ones
- [ ] External calls have timeouts
- [ ] Retries are bounded, jittered, and limited to transient failures on idempotent operations
- [ ] Partial failure leaves data consistent
- [ ] Background tasks report failures
- [ ] User messages reveal no internals
- [ ] Failure paths are tested, not only the success path
