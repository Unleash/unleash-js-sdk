# Dynamic configuration in the frontend SDK: decisions

## 1. Refreshing is the default, fetching and applying the controlled path

`refresh(name)` fetches one configuration resolved for the current context
and applies it, so the common case is one call. `fetch(name)` only asks the
server and returns the result; the SDK remembers it as the pending value
for that name. `apply(name)` makes the pending value the one `getValue`
returns, so a new version published on the server never changes a running
screen unless the application says so, and the application can inspect the
fetched value before switching. `apply` takes a name, not a value, so only
what the server sent can be applied; a newer fetch of a name replaces the
pending value and aborts the request still in flight, as flag fetches do.
An aborted fetch fails quietly without an error event. A fetch is abandoned
after 10 seconds unless the call passes its own `timeoutMillis`, or 0 to
wait as long as the platform allows; a timeout is reported as a failure. A
frontend on a flaky connection must not hang on a request, and the call
site knows how long its screen can wait.

## 2. Nothing happens on a timer, a context change refreshes

No interval, no throttle, no fetch on focus or visibility. The application
calls `refresh` or `fetch` when it is ready to spend a request, typically
at start or on resume. A context change is different: values are resolved
for a context, so after `updateContext` the applied values belong to
someone else. As it refetches flags, `updateContext` refreshes every
applied configuration before it resolves, drops pending values fetched
for the old context, and discards a response that was requested for it
and arrives later. This is the moment the screen is expected to change,
so it does not undermine the split in decision 1. The ETag of the applied
value encodes the version and the matched override, so when the new
context lands on the same override the server answers 304 with no body.

## 3. Applied values survive a restart, for the same context

Applied values with their version, ETag and a hash of the context they
were resolved for are kept in the storage provider under one key. On the
next start `getValue` serves those whose context matches the current one
before any request, and the first fetch already sends their ETags. A value
applied under another context, such as another user on a shared device, is
not served; the fallback applies until the first refresh. The hash leaves
out the session id, which the SDK assigns per device, so a value fetched
before the client is ready stays valid once the session id is known.
Pending values live in memory only.

## 4. The fallback is given at the call site

`getValue(name, fallback)` returns the applied value or the fallback. It
never throws and needs no declaration of names at construction, since
configurations are fetched one at a time by name.

## 5. Results to the caller, errors to the error event, one event on apply

`fetch` and `refresh` resolve to a result whose `status` is `updated`,
`unchanged` or `failed`; only `updated` carries a value. A failed result
carries its `reason`: `http` with the status code, `network` with the
thrown error, `timeout`, or `aborted` when a newer fetch of the name
replaced it, so the application can decide what to do, such as stop asking
for a name that does not exist or wait after a 429. `apply` resolves to
whether there was a pending value to apply. A failed request other than an
aborted one is also reported on the client's `error` event with type
`dynamic-config`, as flag fetches are. `apply` emits `dynamicConfigApplied`
with the name and version, so framework bindings can re-render components
that read a value another part of the application refreshed; fetching
emits nothing, since nothing observable changed yet. `getStatus(name)`
tells which version is applied, whether it was resolved for another
context than the current one, and when the last fetch of the name finished
and how, for debugging; `getValue` stays a plain typed read.
