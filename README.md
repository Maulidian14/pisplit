# PiSplit — Split bills, settle in Pi

Pi Next Hackathon entry. Create a split bill, share one link, and everyone pays
their exact share in Pi through the Pi SDK. PiSplit only records who owes what;
it never custodies funds (no escrow, no savings circle/arisan).

## Features
- Pi-only authentication (`Pi.authenticate(["username","payments"], onIncompletePaymentFound)`)
  with server-side access-token verification (`GET https://api.minepi.com/v2/me`).
- User-to-App Pi payments (`Pi.createPayment`) with server-side approve/complete
  via the Pi Platform API (`/v2/payments/{id}/approve`, `/complete`), status
  re-verified before a share is marked **Paid** with `paymentId` + `txid`.
- Incomplete-payment cleanup handler (complete if a txid exists, else cancel).
- Dashboard (you owe / settled / active bills), equal or custom splits,
  shareable `/bill/:id` links, Unpaid/Paid status per participant.
- Preview Mode outside Pi Browser: full UI with demo bills and clear
  instructions to open in Pi Browser. No blank screen, no JS errors.
- Public `/validation.txt`, `/privacy`, `/terms`, `/health`.

## Run
```bash
cp .env.example .env   # fill PI_API_KEY, PI_VALIDATION_KEY; PI_SANDBOX=true for Sandbox
npm start              # http://localhost:3000
npm test               # endpoint smoke tests
```
Zero dependencies, Node >= 18. Bills persist to `data/db.json`
(set `DB_FILE` to a persistent volume path on your host).

## Environment variables
| Variable | Purpose |
|---|---|
| `PI_API_KEY` | Pi Platform API key from Developer Console (server-side only) |
| `PI_SANDBOX` | `true` = Sandbox/Test-Pi, `false` = Mainnet after listing approval |
| `PI_VALIDATION_KEY` | Served verbatim at `/validation.txt` for domain verification |
| `ALLOW_PREVIEW_API` | Local tests only. Keep `false` in production |
| `PORT`, `DB_FILE` | Host port and database file path |

## Deploy
Any public HTTPS Node host works (Render, Railway, Fly.io, a VPS, Cloudflare
Workers port). Set the env vars above, start command `npm start`.
`docs/` is a static GitHub Pages preview (Preview Mode only; the payment
backend needs the Node server).
