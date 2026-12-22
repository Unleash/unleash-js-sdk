# Dynamic configuration in the frontend SDK: decisions

## 1. Fetching and activating are separate steps

`fetch(name)` asks the server for one configuration resolved for the
current context and returns the result to the caller. `activate(fetched)`
makes a fetched value the one `getValue` returns. The application chooses
the moment a change becomes visible, so a configuration never changes
under a running screen, and can inspect the value before switching. The
SDK keeps nothing aside between the two calls: each fetch owns its result.
A newer fetch of a name aborts the one still in flight, as flag fetches do,
and an aborted fetch fails quietly without an error event. A fetch is abandoned
after 10 seconds unless the call passes its own `timeoutMillis`, or 0 to
wait as long as the platform allows; a timeout is reported as a failure.
A frontend on a flaky connection must not hang on a request, and the
call site knows how long its screen can wait.
`fetchAndActivate(name)` does both for applications that do not care.

## 2. Nothing happens on its own

No interval, no fetch on context change, no throttle. The application
calls `fetch` when it is ready to spend a request, typically at start or
on resume. An unchanged value costs a 304 with no body: the SDK sends the
ETag of the activated value, which encodes the version and the matched
override, in `If-None-Match`.

## 3. Activated values survive a restart

Activated values with their version and ETag are kept in the storage
provider under one key. On the next start `getValue` serves them before
any request, and the first `fetch` already sends their ETags. Fetched but
not activated values live in memory only.

## 4. The fallback is given at the call site

`getValue(name, fallback)` returns the activated value or the fallback. It
never throws and needs no declaration of names at construction, since
configurations are fetched one at a time by name.

## 5. Errors go to the client's error event, results to the caller

`fetch` resolves to a result whose `status` is `updated`, `unchanged` or
`failed`; only `updated` carries a value. `fetchAndActivate` resolves to
whether a new value was activated. A failed request is also reported on the
client's `error` event with type `dynamic-config`, as flag fetches are. No
new events. `getStatus(name)` tells which version is active and when the
last fetch of the name finished and how, for debugging; `getValue` stays
a plain typed read.
