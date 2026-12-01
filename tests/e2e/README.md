# End-to-end tests

`e2e.mjs` drives a real stack (nginx → API → PostgreSQL) through its public URL, the way a
browser does. It needs Node 20+ and Docker, nothing else (no npm install).

What it covers:

- **Regression** (always): admin sign-in, invitations (create, edit, publish, drafts by token),
  the couple's account and first password change, their invitation edits, the guest list
  (add, duplicates, caps, Excel-style import, rename), personal links and RSVPs (re-replies,
  allowances, anonymous replies, dashboard totals), media uploads, seating (tables, parties,
  per-seat, the venue map, the public lookup), landing-page settings, demo requests, password
  changes and resets.
- **Security** (`--security`): browser sessions in HttpOnly cookies and the X-CSRF rule, the
  Content-Security-Policy header, email changes confirmed from the new inbox, sign-in rate limits, `javascript:` links scrubbed, the attendee cap
  the couple cannot raise, RSVP and demo-request abuse, guessing of guest links, sessions ended by
  password resets, overlapping edits (409), a venue-sized burst of seating lookups from one
  address, a decompression-bomb image, and files removed with their invitation.

Every run creates its own invitation and deletes it at the end.

## Running it locally

```sh
# from the repository root; needs a .env (see .env.example) for POSTGRES_PASSWORD
docker compose -p invitation-e2e -f docker-compose.yml -f tests/e2e/docker-compose.e2e.yml up -d --build --wait
node tests/e2e/e2e.mjs http://localhost:8180 --security
docker compose -p invitation-e2e -f docker-compose.yml -f tests/e2e/docker-compose.e2e.yml down -v
```

The stack uses its own containers (`e2e-*`), ports (8180, 5135, 8025 on 127.0.0.1) and volumes. Email
goes to **Mailpit**, a local mail catcher (web view on http://localhost:8025), so the confirmation-link
tests read real messages and nothing is ever sent out. It does not touch your normal local stack.

The rate-limit checks give each group of requests its own client address through
`X-Forwarded-For`, which the local stack (no Caddy in front) passes on. Production's Caddy
replaces that header, so this only works against a local or CI stack, which is what it is for.

## In CI

The *Build images* workflow runs this suite (and the PostgreSQL integration tests in
`backend/tests/InvitationPlatform.IntegrationTests`) before it builds and pushes any image.
