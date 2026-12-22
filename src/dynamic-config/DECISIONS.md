# Dynamic configuration in the frontend SDK: decisions

## 1. Refreshing is the default, fetching and applying the controlled path

`refresh(name)` fetches one configuration resolved for the current context
and applies it, so the common case is one call. `fetch(name)` only asks the
server and returns the result; the SDK remembers it as the pending value
for that name. `apply(name)` makes the pending value the one `getValue`
returns, so a configuration never changes under a running screen unless the
application says so, and the application can inspect the fetched value
before switching. `apply` takes a name, not a value, so only what the server
sent can be applied; a newer fetch of a name replaces the pending value and
aborts the request still in flight, as flag fetches do. An aborted fetch
fails quietly without an error event. A fetch is abandoned after 10 seconds
unless the call passes its own `timeoutMillis`, or 0 to wait as long as the
platform allows; a timeout is reported as a failure. A frontend on a flaky
connection must not hang on a request, and the call site knows how long its
screen can wait.

## 2. Nothing happens on its own

No interval, no fetch on context change, no throttle. The application
calls `refresh` or `fetch` when it is ready to spend a request, typically
at start or on resume. An unchanged value costs a 304 with no body: the SDK
sends the ETag of the applied value, which encodes the version and the
matched override, in `If-None-Match`.

## 3. Applied values survive a restart

Applied values with their version and ETag are kept in the storage
provider under one key. On the next start `getValue` serves them before
any request, and the first fetch already sends their ETags. Pending values
live in memory only.

## 4. The fallback is given at the call site

`getValue(name, fallback)` returns the applied value or the fallback. It
never throws and needs no declaration of names at construction, since
configurations are fetched one at a time by name.

## 5. Errors go to the client's error event, results to the caller

`fetch` and `refresh` resolve to a result whose `status` is `updated`,
`unchanged` or `failed`; only `updated` carries a value. A failed result
carries its `reason`: `http` with the status code, `network` with the
thrown error, `timeout`, or `aborted` when a newer fetch of the name
replaced it, so the application can decide what to do, such as stop asking
for a name that does not exist or wait after a 429. `apply` resolves to
whether there was a pending value to apply. A failed request other than an
aborted one is also reported on the client's `error` event with type
`dynamic-config`, as flag fetches are. No new events. `getStatus(name)` tells which version is
applied and when the last fetch of the name finished and how, for
debugging; `getValue` stays a plain typed read.
