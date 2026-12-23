# Cancelled slot, first tap wins

A small demo of one flow: a dental clinic texts its waitlist about a cancelled appointment, and the first patient to use their link gets it. Everyone else sees that the slot is already booked.

**Live demo:** https://youdozi.github.io/sms-slot-claim-demo/
**Test runs:** [GitHub Actions](https://github.com/youdozi/sms-slot-claim-demo/actions/workflows/ci.yml)

## Please note

- This is a personal demo, not client work or a finished product.
- All patients are synthetic, and phone numbers come from the range reserved for fiction.
- SMS is simulated. Nothing is sent, and GatewayAPI or any other SMS provider is not connected.

## Try it

1. Press **Send SMS**. Only waiting patients in the chosen category get a message, each with their own link.
2. Press **Both patients tap at once**, or book from one phone.
3. Reception shows who got the slot, and that patient's waitlist entry is paused.
4. Press **Reset demo** to start again.

## How one booking is guaranteed

The slot is claimed by a single SQL statement that only matches while `claimed_by IS NULL`. If several patients tap together, PostgreSQL locks the row for the first. The others wait, check the condition again, and match nothing. See [`lib/sql.ts`](lib/sql.ts).

There are two separate pieces, and both import that same SQL:

| | Runs on | What it shows |
| --- | --- | --- |
| Demo page | PGlite (Postgres in one browser tab) | The flow. PGlite runs one query at a time, so this is not proof of concurrency. |
| [`tests/claim.test.ts`](tests/claim.test.ts) | A PostgreSQL server | 20 independent connections compete for one slot, 200 rounds, with exactly one winner each time. |

In half of those rounds the test waits until PostgreSQL reports all 20 connections blocked on the same row before letting them go. A control test removes the `claimed_by IS NULL` condition and confirms that the same race then overbooks.

## Run it locally

```sh
npm ci
npm run dev

docker run -d --rm --name slot-claim-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5432:5432 postgres:19-alpine
npm test
```

Needs Node 22.6 or later. Set `DATABASE_URL` to use another PostgreSQL server.

## Left out

Real SMS sending, a backend API, staff login, link expiry, opt-out handling, several open slots at once, and storage that survives a page reload.
