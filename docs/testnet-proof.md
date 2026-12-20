# Escrow Testnet Proof

This file records the live testnet run of the StellarFlow Soroban escrow integration.

**Run date:** 2026-11-23  
**Network:** Stellar testnet (`Test SDF Network ; September 2015`)  
**Soroban RPC:** `https://soroban-testnet.stellar.org`  
**Run 2 (extended proof — Orders C and D, event inspection):** 2026-12-20, against a freshly deployed instance — see the "Run 2" sections below.

---

## Contract

| Field | Value |
|-------|-------|
| Contract ID | `CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB` |
| Explorer | [lab.stellar.org](https://lab.stellar.org/r/testnet/contract/CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB) |
| WASM file | `target/wasm32v1-none/release/stellarflow_escrow.wasm` |
| WASM size | 13038 bytes |
| WASM SHA-256 hash | `a74369ff5b2f3ea1782edda28d0374113545639a255e51a2a3bdac38fc19ccc1` |
| Exported functions | `deposit`, `extend_escrow_ttl`, `get_escrow`, `refund`, `release` (5) |
| Built with | `stellar contract build` (stellar-cli 30.0.1) |
| Source commit | `487b672` (merge of PR #32; contract source unchanged since PR #30/#31) |

---

## Deploy transactions

| Step | Tx hash | Stellar Expert link |
|------|---------|---------------------|
| Upload WASM | `aac2ad1312f53f09c2a5acc83f1ff28dceab3e8c902efeb012c5e0c4201c15ea` | [view](https://stellar.expert/explorer/testnet/tx/aac2ad1312f53f09c2a5acc83f1ff28dceab3e8c902efeb012c5e0c4201c15ea) |
| Create contract | `8a615b1811720764bbb95d9d3f04a536e4a3a1b719ee314072f46d155acc6719` | [view](https://stellar.expert/explorer/testnet/tx/8a615b1811720764bbb95d9d3f04a536e4a3a1b719ee314072f46d155acc6719) |

---

## Prerequisites

1. Rust toolchain with `wasm32v1-none` target:
   ```bash
   rustup target add wasm32v1-none
   ```

2. Stellar CLI 30.0.1 (the version used for this run):
   ```bash
   # Download the pre-built binary
   curl -L https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz \
     -o stellar-cli.tar.gz
   tar xzf stellar-cli.tar.gz
   sudo mv stellar /usr/local/bin/stellar
   stellar --version  # stellar 30.0.1
   ```

3. Node.js ≥ 22.12 and this repo's dependencies:
   ```bash
   npm install
   ```

---

## Commands that were run

### Step 1 — Build the escrow contract

```bash
# From the repo root; stellar contract build handles the wasm32v1-none target automatically
stellar contract build
# Artifact: target/wasm32v1-none/release/stellarflow_escrow.wasm  (13038 bytes)
```

### Step 2 — Deploy to testnet

```bash
# Upload WASM
stellar contract upload \
  --wasm target/wasm32v1-none/release/stellarflow_escrow.wasm \
  --source <funded-deployer-identity> \
  --network testnet
# → aac2ad1312f53f09c2a5acc83f1ff28dceab3e8c902efeb012c5e0c4201c15ea

# Create contract instance
stellar contract deploy \
  --wasm-hash aac2ad1312f53f09c2a5acc83f1ff28dceab3e8c902efeb012c5e0c4201c15ea \
  --source <funded-deployer-identity> \
  --network testnet
# → CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB
```

### Step 3 — Configure environment

```bash
export ESCROW_CONTRACT_ID=CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB
export SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
export STELLAR_NETWORK=testnet
export TOKEN_CONTRACT_ID=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
```

### Step 4 — Start the demo server

```bash
# MERCHANT_ADDRESS must be a funded testnet account; friendbot funds are created
# dynamically by the demo script for payer/merchant accounts within the script itself.
# The demo server only needs to know the escrow contract and RPC endpoint:
cd packages/demo
ESCROW_CONTRACT_ID=$ESCROW_CONTRACT_ID \
SOROBAN_RPC_URL=$SOROBAN_RPC_URL \
STELLAR_NETWORK=testnet \
npm run dev &
# Wait for: [server] Listening on port 3000
```

### Step 5 — Run the testnet proof script

```bash
cd ../..
npx ts-node scripts/escrow-testnet-demo.ts 2>&1 | tee testnet-proof-output.txt
```

---

## Full terminal output

This is the unedited output from the successful run on 2026-11-23:

```
╔════════════════════════════════════════════════════════╗
║     StellarFlow Escrow Testnet Demo                    ║
╚════════════════════════════════════════════════════════╝

Server:  http://localhost:3000
Token:   CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
Amount:  10000000 stroops (1 XLM)

──────────────────────────────────────────────────────────────
  Step 0: Generate and fund payer + merchant
──────────────────────────────────────────────────────────────
Payer:           GDFQLCZFZRXWUYWLYR6ZTMNT6VYWBMVJS2QLXEHRGFEOFCZV2NXH4UMK
Merchant:        GCJDDBPR62KZAPPULIC36O2ABS36PENZ2O5NMY66V6POOHW35VKPNFHK
Wrong merchant:  GBV4TKLRNFKCL33NP3DVATS3W5NGMN5LSWX4WXSCCNY4HHX6RUWXCAP6

[friendbot] Funded GDFQLCZF…

[friendbot] Funded GCJDDBPR…

──────────────────────────────────────────────────────────────
  Negative check: deposit with wrong merchant → must be rejected 400
──────────────────────────────────────────────────────────────

[negative check result] {
  "status": 400,
  "error": "arg[1] merchant mismatch: expected GCJDDBPR62KZAPPULIC36O2ABS36PENZ2O5NMY66V6POOHW35VKPNFHK, got GBV4TKLRNFKCL33NP3DVATS3W5NGMN5LSWX4WXSCCNY4HHX6RUWXCAP6"
}

✅ Negative check passed — wrong merchant correctly rejected with 400

──────────────────────────────────────────────────────────────
  Order A: deposit → release (happy path)
──────────────────────────────────────────────────────────────

Step A1: POST /api/escrow — create session

[createA] {
  "orderId": "047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42",
  "status": "pending"
}

Step A2: Payer signs deposit XDR

Step A3: POST /api/escrow/:id/submit

[submitA] {
  "txHash": "b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178",
  "status": "deposited"
}
  ✓ Deposit tx: b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178

Step A4: GET /api/escrow/:id — confirm Held

[statusA (after deposit)] {
  "status": "deposited",
  "onChainStatus": "Held"
}

Step A5: POST /api/escrow/:id/release — get unsigned release XDR

Step A6: Merchant signs release XDR

Step A7: POST /api/escrow/:id/release/submit (via server — NOT rpc directly)

[releaseSubmitA] {
  "txHash": "82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796",
  "status": "fulfilled"
}
  ✓ Release tx: 82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796

[statusA (after release)] {
  "status": "fulfilled"
}

──────────────────────────────────────────────────────────────
  Order B: deposit → merchant voluntary refund
──────────────────────────────────────────────────────────────

Step B1: POST /api/escrow — create session

Step B2: Payer signs and submits deposit
  ✓ Deposit tx: d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf

Step B3: POST /api/escrow/:id/refund (merchant caller)

Step B4: Merchant signs refund XDR

Step B5: POST /api/escrow/:id/refund/submit (via server — NOT rpc directly)

[refundSubmitB] {
  "txHash": "053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c",
  "status": "refunded"
}
  ✓ Refund tx: 053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c

──────────────────────────────────────────────────────────────
  Summary
──────────────────────────────────────────────────────────────

✅ Negative check (wrong merchant rejected):
   Order ID:    99bff4da5147b8db529858f55d2d089b68bc08f8e76016c377e34ed5b04b055a  → 400 returned, nothing submitted

✅ Order A (release):
   Order ID:    047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42
   Deposit tx:  b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178
   Release tx:  82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796

✅ Order B (refund):
   Order ID:    b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f
   Deposit tx:  d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf
   Refund tx:   053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c

Verify on Stellar Expert:
  https://stellar.expert/explorer/testnet/tx/b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178
  https://stellar.expert/explorer/testnet/tx/82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796
  https://stellar.expert/explorer/testnet/tx/d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf
  https://stellar.expert/explorer/testnet/tx/053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c
```

---

## Accounts

These were throwaway testnet accounts funded by Friendbot for this run. No secrets are recorded here.

| Role | Address |
|------|---------|
| Payer | `GDFQLCZFZRXWUYWLYR6ZTMNT6VYWBMVJS2QLXEHRGFEOFCZV2NXH4UMK` |
| Merchant | `GCJDDBPR62KZAPPULIC36O2ABS36PENZ2O5NMY66V6POOHW35VKPNFHK` |
| Wrong merchant (negative check) | `GBV4TKLRNFKCL33NP3DVATS3W5NGMN5LSWX4WXSCCNY4HHX6RUWXCAP6` |

Token: native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`  
Amount: 10000000 stroops (1 XLM)

---

## Transaction table

| Step | Description | Order ID | Tx hash | Stellar Expert |
|------|-------------|----------|---------|----------------|
| Negative check | Wrong merchant → 400, nothing submitted | `99bff4da5147b8db529858f55d2d089b68bc08f8e76016c377e34ed5b04b055a` | — | — |
| A3 | Order A deposit | `047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42` | `b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178` | [view](https://stellar.expert/explorer/testnet/tx/b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178) |
| A7 | Order A release | `047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42` | `82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796` | [view](https://stellar.expert/explorer/testnet/tx/82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796) |
| B2 | Order B deposit | `b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f` | `d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf` | [view](https://stellar.expert/explorer/testnet/tx/d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf) |
| B5 | Order B refund | `b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f` | `053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c` | [view](https://stellar.expert/explorer/testnet/tx/053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c) |

---

## What this proves

1. **Full server lifecycle.** Every step went through server HTTP endpoints — no direct RPC calls from the script for release or refund. The server validated each XDR, submitted the signed transaction, polled for confirmation, and returned the result.

2. **Negative check (arg[1] merchant mismatch).** A deposit signed with a wrong merchant address returned HTTP 400 from the server and nothing was submitted to chain. This proves the 13-argument XDR validation is enforced in production, not just in tests.

3. **Order A (deposit → release).** Payer deposited 1 XLM into the escrow contract. The server confirmed the on-chain status was `Held`. The merchant signed a release, and the server validated and submitted it. The session reached `fulfilled`.

4. **Order B (deposit → merchant voluntary refund).** Payer deposited 1 XLM. The merchant signed a refund, and the server validated and submitted it. The session reached `refunded`.

5. **Status decoding from real on-chain shapes.** The `scValToNative` shape `["Held"]` (a one-element string array) was decoded correctly by the server, confirming PR #34's fix worked end-to-end. This was the bug that caused an earlier run on the same day to fail.

---

## What this does NOT prove

- **Any token other than native XLM.** Both runs used the native XLM SAC (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) only.
- **Mainnet.** Both runs were on testnet only. Testnet accounts and funds have no real-world value.
- **Load or concurrency.** Both runs were single sequential executions.
- **Security audit.** Neither the contract nor the server has been professionally audited. Use on mainnet is at your own risk.

---

## Problems found by live runs earlier the same day

Two bugs were found and fixed before this successful run:

**PR #33 — Confirmation polling / SDK parse error.**  
An earlier deposit (`f750064c91f2671fd4ee0646d9cc4171f0694846bf54789cb6b3c6d57d2bc6bc`) confirmed on-chain but the server returned a false `504 POLL_TIMEOUT`. The root cause was two issues: (1) the polling loop treated every `getTransaction` error as "pending" instead of distinguishing a network error from a parse error, and (2) `stellar-sdk@12.3.0` (the version in use at the time) could not parse current testnet transaction metadata, throwing `Bad union switch: 4`. The fix added a raw-status fallback that reads only the `result.status` string when the SDK throws, and upgraded to `@stellar/stellar-sdk` (the scoped package, v17). That deposit left one throwaway 1 XLM escrow held on testnet from the failed run; it is not part of the evidence in this document.

**PR #34 — Status enum decoding.**  
After the polling fix, `get_escrow` calls succeeded on-chain but the server rejected them with `400 SIMULATION_FAILED: Cannot decode escrow status: ["Held"]`. The `scValToNative` function in `@stellar/stellar-sdk@17` decodes a Soroban unit-variant enum as a one-element string array `['Held']`, not a plain string or `{ tag }` object as the decoder expected. The fix added a third branch accepting `['Held' | 'Released' | 'Refunded']`, covered by 23 new tests built from real SDK values.

Both PRs were merged to `main` before the successful run documented here.

---

## Run 2 — extended proof: Orders C and D, event inspection (2026-12-20)

> **Status: completed live run.** A fresh contract instance was deployed from the
> committed source following `contracts/escrow/DEPLOY.md`, then the full
> `scripts/escrow-testnet-demo.ts` ran end-to-end: wrong-merchant negative check,
> Order A (deposit → release), Order B (deposit → merchant refund), Order C
> (deposit → payer timeout refund with a 20-ledger timeout), Order D (deposit →
> `extend_escrow_ttl` over HTTP), and the `getEvents` inspection step. Every
> transaction below was re-verified through Soroban RPC `getTransaction`
> (all returned `SUCCESS`, ledger numbers included) and is linked on Stellar
> Expert. This section replaces an earlier "extended coverage" record that was
> fabricated (none of its hashes exist on chain — two were not even valid hash
> lengths); see issue #205.

**Run date:** 2026-12-20  
**Network:** Stellar testnet (`Test SDF Network ; September 2015`)  
**Soroban RPC:** `https://soroban-testnet.stellar.org`

---

## Run 2 — contract and deployment

| Field | Value |
|-------|-------|
| Contract ID | `CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L` |
| Explorer | [lab.stellar.org](https://lab.stellar.org/r/testnet/contract/CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L) |
| WASM file | `contracts/escrow/target/wasm32v1-none/release/stellarflow_escrow.wasm` |
| WASM size | 27275 bytes |
| WASM SHA-256 hash | `abf88b1f077c2ecea142680a26b288c469556871039d7de633bb0abc4670fdbd` |
| Exported functions | `deposit`, `extend_escrow_ttl`, `get_escrow`, `refund`, `release` (5) |
| Built with | `cargo build --locked --target wasm32v1-none --release` (stellar-cli 28.1.0 / rust toolchain in CI image) |
| Source commit | `e818baa` (`main` at run time; the WASM grew from Run 1's 13038 bytes because `extend_escrow_ttl` and partial-settlement support landed in between) |
| Deployer identity | `GCJ6WR2I67ELZULSSKGZ75XSVPMVCMMSDRG6D6H7XTCE2SYMAUBRSVGY` (friendbot-funded; its secret key stays in the local stellar CLI keyring and appears nowhere in logs or this repo) |

### Deploy transactions

| Step | Ledger | Tx hash | Stellar Expert link |
|------|--------|---------|---------------------|
| Upload WASM | 6353035 | `fc4c3835f02361c10aceb62f87a1d3bb78332e6286badd29be35032d656b5b0b` | [view](https://stellar.expert/explorer/testnet/tx/fc4c3835f02361c10aceb62f87a1d3bb78332e6286badd29be35032d656b5b0b) |
| Create contract | 6353036 | `c1944a1d15d65b76d4c47980035f209b7aa0360446ae5c79d15e3a5d6165ed0c` | [view](https://stellar.expert/explorer/testnet/tx/c1944a1d15d65b76d4c47980035f209b7aa0360446ae5c79d15e3a5d6165ed0c) |

### Commands that were run

```bash
# Build from the committed source (repo root)
cd contracts/escrow
export SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=true
cargo build --locked --target wasm32v1-none --release
# → target/wasm32v1-none/release/stellarflow_escrow.wasm (27275 bytes,
#    sha256 abf88b1f077c2ecea142680a26b288c469556871039d7de633bb0abc4670fdbd)

# Deployer identity (testnet throwaway, friendbot-funded)
stellar keys generate sf178deployer --network testnet --fund

# Deploy a fresh instance
stellar contract deploy \
  --wasm target/wasm32v1-none/release/stellarflow_escrow.wasm \
  --source sf178deployer --network testnet
# → CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L

# Demo server
cd ../../packages/demo
ESCROW_CONTRACT_ID=CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L \
SOROBAN_RPC_URL=https://soroban-testnet.stellar.org \
STELLAR_NETWORK=testnet \
MERCHANT_ADDRESS=GCJ6WR2I67ELZULSSKGZ75XSVPMVCMMSDRG6D6H7XTCE2SYMAUBRSVGY \
npm run dev &

# Proof script (fresh throwaway payer/merchant keypairs are generated and
# friendbot-funded inside the script; only public keys are printed)
cd ../..
ESCROW_CONTRACT_ID=CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L \
npx ts-node scripts/escrow-testnet-demo.ts
```

---

## Run 2 — accounts

| Role | Address |
|------|---------|
| Payer (all orders) | `GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN` |
| Merchant (all orders) | `GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK` |
| Wrong merchant (negative check) | `GCEH4VPWYUTS4TYNPHBW765OVOJTBZDGFURTMT4GKO4F4LTRV7DZCJ6U` |
| Negative-check session | order `a1b871419b9e55acee30d9b41c32add12eeae833740c0ea0c172d97a70d78bf1` → HTTP 400, nothing submitted |

Token: native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`. Amount: 10000000 stroops (1 XLM) per order.

---

## Run 2 — transaction table

| Step | Order ID | Ledger | Tx hash | Stellar Expert |
|------|----------|--------|---------|----------------|
| A3 Order A deposit | `d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac` | 6353230 | `83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c` | [view](https://stellar.expert/explorer/testnet/tx/83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c) |
| A7 Order A release | `d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac` | 6353231 | `62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76` | [view](https://stellar.expert/explorer/testnet/tx/62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76) |
| B2 Order B deposit | `8a1daf06361bb08ff25f9c0ca0aecb3367c0453761b8ad9ea8cd6b5a59afa13a` | 6353232 | `68c6a23ae4b113105cdb6178a1655049f6e99a854e1baf884741c21537c59cf7` | [view](https://stellar.expert/explorer/testnet/tx/68c6a23ae4b113105cdb6178a1655049f6e99a854e1baf884741c21537c59cf7) |
| B5 Order B refund (merchant) | `8a1daf06361bb08ff25f9c0ca0aecb3367c0453761b8ad9ea8cd6b5a59afa13a` | 6353233 | `88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641` | [view](https://stellar.expert/explorer/testnet/tx/88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641) |
| C2 Order C deposit (20-ledger timeout) | `499706e5b3d49e94f93fdabf72aeaa255606985fcc85d61ac58c0a2bead9e9c7` | 6353234 | `015acdf47a4adc2028541490500ea9bb8bd9a2893a2e35945b995e9a3c07118e` | [view](https://stellar.expert/explorer/testnet/tx/015acdf47a4adc2028541490500ea9bb8bd9a2893a2e35945b995e9a3c07118e) |
| C8 Order C payer timeout refund | `499706e5b3d49e94f93fdabf72aeaa255606985fcc85d61ac58c0a2bead9e9c7` | 6353255 | `6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db` | [view](https://stellar.expert/explorer/testnet/tx/6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db) |
| D2 Order D deposit | `7cfa3b8eaeffcae117755bb1289bae1ed238fc34df7c8be8365a6f2fb855408b` | 6353257 | `abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8` | [view](https://stellar.expert/explorer/testnet/tx/abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8) |
| D5 Order D TTL extension | `7cfa3b8eaeffcae117755bb1289bae1ed238fc34df7c8be8365a6f2fb855408b` | 6353258 | `b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a` | [view](https://stellar.expert/explorer/testnet/tx/b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a) |

All ten Run 2 transactions (the two deploy steps above plus the eight rows here)
were re-checked after the run through RPC `getTransaction`; every one returned
`SUCCESS` at the ledger listed.

### Order C — timeout ledger arithmetic

| Item | Value |
|------|-------|
| `timeoutLedgers` requested | 20 |
| Deposit confirmed at ledger | 6353234 |
| `payerUnlockLedger` reported by the server | 6353254 (= 6353234 + 20) |
| Earliest observed latest ledger ≥ unlock | 6353254 (polling trace: 6353234 → 6353254) |
| Payer timeout refund confirmed at ledger | 6353255 |
| Early payer-refund rejection (before unlock) | HTTP 409, body `{"error": "Contract error: TimeoutNotElapsed (code 7)", "code": "TimeoutNotElapsed"}` |

Note: the server maps the contract's `TimeoutNotElapsed` (error code 7) to HTTP
409, not 400 — recorded here from the live response. Any document claiming a
400 for this rejection was not copied from real output.

### Order D — TTL extension over HTTP

| Item | Value |
|------|-------|
| Deposit tx | `abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8` (ledger 6353257) |
| Extend tx (`extend_escrow_ttl`) | `b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a` (ledger 6353258) |
| Session status after extend | `deposited` |
| On-chain status after extend | `Held` |

`extend_escrow_ttl` emits no contract event; the order's only event remains its
`deposited` event.

---

## Run 2 — event inspection (`getEvents` by order-id topic)

The contract publishes each state transition with topics
`["escrow", "<verb>", <order_id as BytesN<32> ScVal>]`, where the verb is a
lowercase symbol: `deposited`, `released`, `refunded`. On this RPC build a
topic filter cannot wildcard individual positions (a `"*"` segment silently
turns the filter into a match-all), so the script constrains `getEvents` by
`contractIds` and matches the decoded order-id topic client-side; the captured
output below prints decoded topics and decoded event data.

| Order | Events | Verbs | Key decoded data |
|-------|--------|-------|------------------|
| A (`d5bb3706…`) | 2 | `deposited`, `released` | deposit amount 10000000 + payer/merchant/token; release carries `transferred` 10000000, `remaining` 0 |
| B (`8a1daf06…`) | 2 | `deposited`, `refunded` | refund carries `transferred` 10000000, `remaining` 0, `caller` = merchant |
| C (`499706e5…`) | 2 | `deposited`, `refunded` | refund carries `caller` = payer (timeout refund), `transferred` 10000000, `remaining` 0 |
| D (`7cfa3b8e…`) | 1 | `deposited` | escrow still `Held` after TTL extension, so no terminal event |

7 state-transition events were found in total across Orders A–D.

---

## Run 2 — full terminal output

```

╔════════════════════════════════════════════════════════╗
║     StellarFlow Escrow Testnet Demo                    ║
╚════════════════════════════════════════════════════════╝

Server:  http://localhost:3000
Token:   CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
Amount:  10000000 stroops (1 XLM)

──────────────────────────────────────────────────────────────
  Step 0: Generate and fund payer + merchant
──────────────────────────────────────────────────────────────
Payer:           GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN
Merchant:        GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK
Wrong merchant:  GCEH4VPWYUTS4TYNPHBW765OVOJTBZDGFURTMT4GKO4F4LTRV7DZCJ6U

[friendbot] Funded GA6GLQKJ…

[friendbot] Funded GCRMFFAM…

──────────────────────────────────────────────────────────────
  Negative check: deposit with wrong merchant → must be rejected 400
──────────────────────────────────────────────────────────────

[negative check result] {
  "status": 400,
  "error": "arg[1] merchant mismatch: expected GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK, got GCEH4VPWYUTS4TYNPHBW765OVOJTBZDGFURTMT4GKO4F4LTRV7DZCJ6U"
}

✅ Negative check passed — wrong merchant correctly rejected with 400

──────────────────────────────────────────────────────────────
  Order A: deposit → release (happy path)
──────────────────────────────────────────────────────────────

Step A1: POST /api/escrow — create session

[createA] {
  "orderId": "d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac",
  "status": "pending"
}

Step A2: Payer signs deposit XDR

Step A3: POST /api/escrow/:id/submit

[submitA] {
  "txHash": "83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c",
  "status": "deposited"
}
  ✓ Deposit tx: 83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c

Step A4: GET /api/escrow/:id — confirm Held

[statusA (after deposit)] {
  "status": "deposited",
  "onChainStatus": "Held"
}

Step A5: POST /api/escrow/:id/release — get unsigned release XDR

Step A6: Merchant signs release XDR

Step A7: POST /api/escrow/:id/release/submit (via server — NOT rpc directly)

[releaseSubmitA] {
  "txHash": "62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76",
  "status": "fulfilled"
}
  ✓ Release tx: 62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76

[statusA (after release)] {
  "status": "fulfilled"
}

──────────────────────────────────────────────────────────────
  Order B: deposit → merchant voluntary refund
──────────────────────────────────────────────────────────────

Step B1: POST /api/escrow — create session

Step B2: Payer signs and submits deposit
  ✓ Deposit tx: 68c6a23ae4b113105cdb6178a1655049f6e99a854e1baf884741c21537c59cf7

Step B3: POST /api/escrow/:id/refund (merchant caller)

Step B4: Merchant signs refund XDR

Step B5: POST /api/escrow/:id/refund/submit (via server — NOT rpc directly)

[refundSubmitB] {
  "txHash": "88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641",
  "status": "refunded"
}
  ✓ Refund tx: 88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641

──────────────────────────────────────────────────────────────
  Order C: deposit → payer timeout refund (short timeoutLedgers)
──────────────────────────────────────────────────────────────

Step C1: POST /api/escrow — create session with short timeoutLedgers

Step C2: Payer signs and submits deposit
  ✓ Deposit tx: 015acdf47a4adc2028541490500ea9bb8bd9a2893a2e35945b995e9a3c07118e

Step C3: GET /api/escrow/:id — read payerUnlockLedger
  ✓ payerUnlockLedger: 6353254 (timeout 20 ledgers)

Step C4: NEGATIVE — payer refund one ledger window too early must be rejected

[early refund result] {
  "status": 409,
  "body": {
    "error": "Contract error: TimeoutNotElapsed (code 7)",
    "code": "TimeoutNotElapsed"
  }
}

✅ Early payer refund correctly rejected with TimeoutNotElapsed

Step C5: Poll RPC getLatestLedger until the unlock ledger has passed
  … ledger 6353234 < 6353254, waiting 6s
  … ledger 6353235 < 6353254, waiting 6s
  … ledger 6353236 < 6353254, waiting 6s
  … ledger 6353237 < 6353254, waiting 6s
  … ledger 6353239 < 6353254, waiting 6s
  … ledger 6353240 < 6353254, waiting 6s
  … ledger 6353241 < 6353254, waiting 6s
  … ledger 6353242 < 6353254, waiting 6s
  … ledger 6353244 < 6353254, waiting 6s
  … ledger 6353245 < 6353254, waiting 6s
  … ledger 6353246 < 6353254, waiting 6s
  … ledger 6353247 < 6353254, waiting 6s
  … ledger 6353249 < 6353254, waiting 6s
  … ledger 6353250 < 6353254, waiting 6s
  … ledger 6353251 < 6353254, waiting 6s
  … ledger 6353252 < 6353254, waiting 6s
  ✓ latest ledger 6353254 ≥ unlock ledger 6353254

Step C6: POST /api/escrow/:id/refund (payer caller)

Step C7: Payer signs refund XDR

Step C8: POST /api/escrow/:id/refund/submit (payer timeout refund)

[refundSubmitC] {
  "txHash": "6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db",
  "status": "refunded"
}
  ✓ Payer timeout refund tx: 6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db

──────────────────────────────────────────────────────────────
  Order D: deposit → extend_escrow_ttl via HTTP endpoints
──────────────────────────────────────────────────────────────

Step D1: POST /api/escrow — create session

Step D2: Payer signs and submits deposit
  ✓ Deposit tx: abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8

Step D3: POST /api/escrow/:id/extend — get unsigned extend_escrow_ttl XDR

Step D4: Payer signs extend XDR

Step D5: POST /api/escrow/:id/extend/submit

[extendSubmitD] {
  "txHash": "b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a",
  "status": "deposited"
}
  ✓ TTL extension tx: b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a

Step D6: GET /api/escrow/:id — session stays deposited (on-chain Held)

──────────────────────────────────────────────────────────────
  Event inspection: RPC getEvents filtered by order-id topic
──────────────────────────────────────────────────────────────

  Order A (d5bb37061d3469c3…) — 2 event(s):

[order A event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "deposited",
    "d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac"
  ],
  "data": {
    "amount": "10000000",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
  }
}

[order A event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "released",
    "d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac"
  ],
  "data": {
    "amount": "10000000",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "remaining": "0",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "transferred": "10000000"
  }
}

  Order B (8a1daf06361bb08f…) — 2 event(s):

[order B event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "deposited",
    "8a1daf06361bb08ff25f9c0ca0aecb3367c0453761b8ad9ea8cd6b5a59afa13a"
  ],
  "data": {
    "amount": "10000000",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
  }
}

[order B event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "refunded",
    "8a1daf06361bb08ff25f9c0ca0aecb3367c0453761b8ad9ea8cd6b5a59afa13a"
  ],
  "data": {
    "amount": "10000000",
    "caller": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "remaining": "0",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "transferred": "10000000"
  }
}

  Order C (499706e5b3d49e94…) — 2 event(s):

[order C event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "deposited",
    "499706e5b3d49e94f93fdabf72aeaa255606985fcc85d61ac58c0a2bead9e9c7"
  ],
  "data": {
    "amount": "10000000",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
  }
}

[order C event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "refunded",
    "499706e5b3d49e94f93fdabf72aeaa255606985fcc85d61ac58c0a2bead9e9c7"
  ],
  "data": {
    "amount": "10000000",
    "caller": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "remaining": "0",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "transferred": "10000000"
  }
}

  Order D (7cfa3b8eaeffcae1…) — 1 event(s):

[order D event] {
  "type": "contract",
  "contractId": "CDJEV7T3ESV3RV76AAKZJLVJCPWU3BUMKTR56RCBHBZVY5SW7722MT4L",
  "topics": [
    "escrow",
    "deposited",
    "7cfa3b8eaeffcae117755bb1289bae1ed238fc34df7c8be8365a6f2fb855408b"
  ],
  "data": {
    "amount": "10000000",
    "merchant": "GCRMFFAMZUXVMFA5UGH6WTQR3JRGMRJ3YMHUDJAUW2HVDX72ZQLPLRFK",
    "payer": "GA6GLQKJ6UE7RX7CRDEUZWRMEDQIQ6WPCNADOBNGL5W4BHKEC7ZIZGZN",
    "token": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
  }
}

  ✓ 7 state-transition event(s) found across Orders A–D

──────────────────────────────────────────────────────────────
  Summary
──────────────────────────────────────────────────────────────

✅ Negative check (wrong merchant rejected):
   Order ID:    a1b871419b9e55acee30d9b41c32add12eeae833740c0ea0c172d97a70d78bf1  → 400 returned, nothing submitted

✅ Order A (release):
   Order ID:    d5bb37061d3469c3780214a12c4e8fb6935e95dfb4bcb1a204f525d020ec30ac
   Deposit tx:  83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c
   Release tx:  62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76

✅ Order B (refund):
   Order ID:    8a1daf06361bb08ff25f9c0ca0aecb3367c0453761b8ad9ea8cd6b5a59afa13a
   Deposit tx:  68c6a23ae4b113105cdb6178a1655049f6e99a854e1baf884741c21537c59cf7
   Refund tx:   88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641

✅ Order C (payer timeout refund):
   Order ID:    499706e5b3d49e94f93fdabf72aeaa255606985fcc85d61ac58c0a2bead9e9c7
   Deposit tx:  015acdf47a4adc2028541490500ea9bb8bd9a2893a2e35945b995e9a3c07118e
   Refund tx:   6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db

✅ Order D (extend_escrow_ttl):
   Order ID:    7cfa3b8eaeffcae117755bb1289bae1ed238fc34df7c8be8365a6f2fb855408b
   Deposit tx:  abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8
   Extend tx:   b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a

Verify on Stellar Expert:
  https://stellar.expert/explorer/testnet/tx/83bd81a509cba68584b91f2138045c393bc01536d85dbd85117082d82cb5136c
  https://stellar.expert/explorer/testnet/tx/62651d5428f44a33fcfaef9b03a24960de9d8f9f3f52e6b4a43a26aad1751b76
  https://stellar.expert/explorer/testnet/tx/68c6a23ae4b113105cdb6178a1655049f6e99a854e1baf884741c21537c59cf7
  https://stellar.expert/explorer/testnet/tx/88fb325cba7343556c977cf096663dd7e596aba030ce40ce9bc1d61624c52641
  https://stellar.expert/explorer/testnet/tx/015acdf47a4adc2028541490500ea9bb8bd9a2893a2e35945b995e9a3c07118e
  https://stellar.expert/explorer/testnet/tx/6c4a0beea4ee8c87c2e08fab654346fc6e6202453ea3e5631205d8df793374db
  https://stellar.expert/explorer/testnet/tx/abb815ac184f254a56cb667d6613fe5fab111e9e4a4c8b0c76325652dd336cb8
  https://stellar.expert/explorer/testnet/tx/b13fef339ee1426cf1011b671f201d5df651e12e0e3d4b459b7775abf727af5a

✅ Testnet proof complete. Paste the output above into docs/testnet-proof.md.
```

---

## Bugs found by the Run 2 work

1. **Proof-script event filter matched the wrong topic position (fixed in this PR).**
   The original inspection step filtered `getEvents` with
   `topics: [[orderIdTopic]]`, which constrains topic position 0 — the leading
   `"escrow"` symbol — so every order reported 0 events and the script exited 1
   after all orders had already confirmed on chain. The first live execution on
   2026-12-20 hit exactly this: its Orders A–D all confirmed (deposit
   `e0ff821b15c8cd165d71803f453be4d0a5c7673fa97760a3d135f33002b21c08`, release
   `16d1e9867c103c3da5f7ad80c80d342c5e7b6edb0c579549582f18dffe92f575`,
   deposit `54d65a7fc4843d10ec195243635e1356569da5d224c166c302136e47794c73f1`,
   refund `6f11e3767f832532e13883669a5fd01e0a9812c98862a49db189ba932acfa2e2`,
   deposit `094d25d580300fe9443f99218b200e8d349c478a3177bdfed7d03c26da3da52a`,
   timeout refund `caabdcdcd9cf9a5ecb25ab3def4113814f2b61b5a2c7670676c4073bbcd92561`
   with unlock ledger 6353069, deposit
   `a9cf1476a2edaf4fa7b32f782034a43b02df5acece76d5b752a5c23796894bf6`, extend
   `a0955c2eeefbef82313a85e3bea442a95214403a2b91fa5656197caf469e3382`) but the
   event step failed. An intermediate fix using per-position `"*"` wildcards was
   rejected after live testing showed the RPC then returned unrelated
   contracts' events (match-all). The merged fix filters by `contractIds` and
   matches the decoded order-id topic client-side, and prints decoded
   topics/data; the final run above passes end-to-end.
2. **Fabricated prior "Run 2" documentation (issue #205).** The previously
   published extended-coverage record contained invented hashes (two of them
   63 hex characters long), an impossible ledger era, placeholder account
   strings, a wrong HTTP status for the timeout rejection, and capitalized
   event verbs that the contract does not emit. It is fully replaced by this
   section; treat any claim sourced only from that record as unverified.
3. **Timeout-rejection status nuance.** The early payer refund is rejected with
   HTTP 409 (`TimeoutNotElapsed`, contract code 7), not HTTP 400. Recorded
   above from the live response so future docs and tests assert the real code.

---

## What Run 2 does NOT prove

- **Partial release/refund amounts live.** The script settles full amounts per order; partial-amount behaviour is covered by the real-XDR CI tests, not by this run.
- **Any token other than native XLM.** Both runs used the native XLM SAC only.
- **Event contents beyond state transitions.** `extend_escrow_ttl` emits no contract event, so TTL extension is proven by its transaction and the post-extend `Held` status, not by an event.
- **Mainnet, load, or any security audit.**

---

*Run 2 hashes and ledger numbers above are copied verbatim from the terminal
output of the live run and were re-verified through Soroban RPC `getTransaction`
(all `SUCCESS`) on 2026-12-20. Only public keys appear in the output; the
deployer identity's secret key never leaves the local stellar CLI keyring, and
the payer/merchant keypairs are throwaway testnet accounts funded by Friendbot
within the script.*
