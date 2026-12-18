# Flight deadline: a hung computation does not hold its entry

> As built, the messages differ from the ones below; the README has the shipped wording. A deadline is at most 2,147,483,647 ms, ages are measured on a monotonic clock, and a reader waiting on a fill ages from when the fill began.

## Intent

A cached method shares one computation among concurrent callers of an entry, and a persistent key refreshes on a timer but skips a tick while a refresh runs. If the original method never settles (an HTTP call without a timeout, a dropped socket), the cache turns one hung call into a hung key:

- temporal: every later caller of the entry joins the hung computation and waits until the process restarts;
- persistent: the hung fill counts as running forever, so every later refresh is skipped and the old value is served without a log; readers that miss wait on it too;
- a required key whose fill hangs at startup hangs the application's boot without a word.

Without the cache only the one request would hang. The goal is that the cache never makes a hang worse than it would be without it, and says when it happens.

## Goals

- A computation older than its deadline is no longer joined; the next caller computes again, and callers after it join that new computation.
- A persistent fill older than the deadline no longer blocks refreshes or readers.
- Every detach is logged with the key.
- On by default, 30 seconds.

## Non-goals and anti-goals

- No rejection of callers already waiting: they wait for the computation they joined, as they would without the cache (decided: option A). Timeouts belong to the application (server timeout, `AbortSignal`).
- No cancelling of the original method: a promise cannot be cancelled.
- No deadline on storage calls: bounding them stays the storage client's job, as the README says.

## Approaches

- **A. Stop sharing after the deadline (chosen).** Callers see what they would see without the cache; the library only stops spreading the hang.
- **B. Reject waiters after the deadline.** More protection, but a cache decorator would change the method's result, and the method keeps running anyway.

## Design

- **Option `deadline`** (milliseconds) on `@Temporal` and `@Persistent`, and in the defaults of `cache.temporal({ ... })` and `cache.persistent({ ... })`. Library default 30 000. `Infinity` turns it off. Anything else that is not a positive number throws when the class is defined, like `ttl`. The deprecated `cache({ kind })` form gets the default.
- **Temporal.** A flight records when it started. A caller that finds a flight older than its deadline removes it from the flights and starts a new one. The detached flight no longer stores its result when it ends (the existing rule: only the flight in the map stores), and its waiters get its result as before. Checked when a caller arrives; no timers.
- **Persistent.** A fill records when it started. A refresh tick starts a new fill when the running one is older than the deadline, and a reader that misses does not wait on such a fill. A fill that is no longer the current one when it ends does not store, so a late, older value cannot overwrite a newer one.
- **Startup.** A required key whose fill is not done within the deadline fails the application's start with `Key "<key>" was not filled within <deadline>ms at startup.` A non-required startup fill is not awaited and needs nothing new.
- **Log.** New failure kind `deadline`: `Key "<key>" has been computing for over <deadline>ms. New callers compute again; callers already waiting keep waiting.` It goes through the existing `FailureLog`, so repeats on one key are counted, not logged each time.

## My calls (marked for review)

- The deadline lives on the builders' defaults and the decorators, not on `Cache()`: that is where `ttl` and `required` live, and methods differ more than storages do.
- Detaching is lazy (on the next caller or tick), not on a timer: a hung call nobody else waits for harms no one, and there is nothing to clean up.
- A required fill that misses the deadline fails startup instead of hanging it. A legitimately slower warmup raises `deadline` on that decorator.

## Compatibility

2.x minor. Behavior changes only for a computation that runs longer than 30 seconds: one extra computation per deadline and a log line. A required fill longer than 30 seconds now fails startup until its `deadline` is raised. Both go in the CHANGELOG under Changed.

## Tests

- temporal: a caller after the deadline computes again; a caller before it joins; callers after the new flight join it; the detached flight's late result is returned to its waiters but not stored; `Infinity` keeps sharing; an unusable `deadline` throws.
- persistent: a hung refresh does not stop later refreshes after the deadline; a reader that misses does not wait on a fill past its deadline; a late older fill does not overwrite a newer one.
- startup: a required fill past its deadline fails `app.init()` with the message; a non-required one does not.
- the `deadline` log is written once per detach and rate-limited per key.
