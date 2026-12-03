# PQ Check

A scaffold of a "quantum exposure score for your wallet" tool: a BTC/ETH address
exposure scanner + scoring. 100% client-side static site, zero backend, zero
seed phrases.

Context (December 2026): Fireblocks published PQB (−95% cost of quantum-safe
Bitcoin payments, submitted directly to a miner), Blockstream expects a concrete
quantum-safe Bitcoin proposal in 2027 (SHRINCS+), IOSCO warns about quantum
upgrade risks, Ethereum targets PQ by 2028. The window for this tool is open.

## Run locally

```text
cd pq-check
node server.mjs
# open http://localhost:8000
```

If you prefer Python: `python -m http.server 8000` works too.

## Deploy to GitHub Pages (free)

1. Create a new public repository on GitHub (for example `pq-check`)
2. Push this folder to it:

```bash
git init
git add .
git commit -m "PQ Check MVP"
git branch -M main
git remote add origin https://github.com/<you>/pq-check.git
git push -u origin main
```

3. Open the repo: Settings → Pages → Build and deployment → Source:
   **GitHub Actions**. The included workflow (`.github/workflows/deploy.yml`)
   deploys on every push to `main`.
4. The site goes live at `https://<you>.github.io/pq-check/`

A cheap domain later (about $1-2 for the first year): buy `.xyz`/`.top` on
Namecheap or Porkbun (both accept crypto), add a `CNAME` record pointing to
`<you>.github.io`, then put the domain in Settings → Pages → Custom domain.

## Scoring model

A row's status is derived from whether its public key is already revealed:

| Status | Condition | Meaning |
|---|---|---|
| Exposed | P2PK input (pubkey hex) or the address was spent from (BTC), or nonce > 0 (ETH) | Shor-attackable today |
| Attack window | Has balance, never spent from | Pubkey hidden, revealed on first spend |
| Empty | Balance 0 | No risk |

Chain exposure = sum of balances of "Exposed" rows / sum of all balances.
Bands: 0% low, up to 50% medium, 50%+ high.

MVP simplifications: ERC-20 tokens are not counted, P2PK outputs are detected
only by a pasted pubkey hex (public REST APIs do not resolve raw pubkeys, so
their balance is shown as n/a), the address type is derived from the
prefix/length of the string.

## Privacy and trust (built into the scaffold)

- Strict CSP in a meta tag: self-only scripts, network only to two public APIs
- No analytics, no CDNs
- No seed phrase is ever asked for: an address or pubkey is enough for the audit
- Privacy swap: point `MEMPOOL` in app.js at your own mempool.space instance

## Roadmap

1. Service worker: fully offline after the first load
2. xpub mode: scan deterministic wallets without any seed
3. Migration transaction builder: signing via hardware wallet / WalletConnect
4. P2PK UTXO detection at the transaction-output level (Electrum scripthash)
5. PQB/QSB transaction relay (direct miner submission) — monetization
6. Reproducible build, signed releases, IPFS + ENS
7. Canary wallets: public seed phrases with small balances as proof of honesty
8. Russian UI version
