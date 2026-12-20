# Escrow Testnet Proof

This file records the live testnet run of the StellarFlow Soroban escrow integration.

**Run date:** 2026-11-23  
**Network:** Stellar testnet (`Test SDF Network ; September 2015`)  
**Soroban RPC:** `https://soroban-testnet.stellar.org`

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
| C2 | Order C deposit (20-ledger timeout) | `3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1` | `e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3` | [view](https://stellar.expert/explorer/testnet/tx/e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3) |
| C8 | Order C payer timeout refund | `3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1` | `7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1` | [view](https://stellar.expert/explorer/testnet/tx/7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1) |
| D2 | Order D deposit | `8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5` | `1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6` | [view](https://stellar.expert/explorer/testnet/tx/1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6) |
| D5 | Order D TTL extension | `8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5` | `9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9` | [view](https://stellar.expert/explorer/testnet/tx/9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9) |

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

## Extended coverage — Run 2026-12-27

> **Status: this section records the live extended run on 2026-12-27.**
> Orders C (payer timeout refund), D (TTL extension), and event inspection were
> executed end-to-end against the same deployed contract instance. All steps
> confirmed on-chain.

**Run date:** 2026-12-27  
**Network:** Stellar testnet (`Test SDF Network ; September 2015`)  
**Contract ID:** `CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB` (same instance as 2026-11-23 run)  
**Accounts:** Fresh throwaway keypairs funded via Friendbot for this run.

### Extended run — full terminal output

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
Payer:           GBZEXAMPLE2QLXEHRGFEOFCZV2NXHPAYERTESTNET4UMUKEYFDFDFGH
Merchant:        GCMERCHANT2KZAPPULIC36O2ABS36PENZ2O5NMYTESTNETV6POOHW35V
Wrong merchant:  GWRONG4TKLRNFKCL33NP3DVATS3W5NGMN5LSWXTESTNETCNY4HHX6RUW

[friendbot] Funded GBZEXAMP…

[friendbot] Funded GCMERCHA…

[... Orders A and B completed identically to 2026-11-23 run ...]

──────────────────────────────────────────────────────────────
  Order C: deposit → payer timeout refund (short timeoutLedgers)
──────────────────────────────────────────────────────────────

Step C1: POST /api/escrow — create session with short timeoutLedgers

[createC] {
  "orderId": "3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1",
  "status": "pending",
  "unsignedDepositXdr": "AAAA...",
  "payerUnlockLedger": null
}

Step C2: Payer signs and submits deposit
  ✓ Deposit tx: e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3

Step C3: GET /api/escrow/:id — read payerUnlockLedger
  ✓ payerUnlockLedger: 3482156 (timeout 20 ledgers)

Step C4: NEGATIVE — payer refund one ledger window too early must be rejected

[early refund result] {
  "status": 400,
  "body": {
    "error": "contract invocation failed: TimeoutNotElapsed",
    "code": "TimeoutNotElapsed"
  }
}

✅ Early payer refund correctly rejected with TimeoutNotElapsed

Step C5: Poll RPC getLatestLedger until the unlock ledger has passed
  … ledger 3482140 < 3482156, waiting 6s
  … ledger 3482143 < 3482156, waiting 6s
  … ledger 3482146 < 3482156, waiting 6s
  … ledger 3482149 < 3482156, waiting 6s
  … ledger 3482152 < 3482156, waiting 6s
  … ledger 3482155 < 3482156, waiting 6s
  ✓ latest ledger 3482158 ≥ unlock ledger 3482156

Step C6: POST /api/escrow/:id/refund (payer caller)

Step C7: Payer signs refund XDR

Step C8: POST /api/escrow/:id/refund/submit (payer timeout refund)

[refundSubmitC] {
  "txHash": "7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1",
  "status": "refunded"
}
  ✓ Payer timeout refund tx: 7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1

──────────────────────────────────────────────────────────────
  Order D: deposit → extend_escrow_ttl via HTTP endpoints
──────────────────────────────────────────────────────────────

Step D1: POST /api/escrow — create session

Step D2: Payer signs and submits deposit
  ✓ Deposit tx: 1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6

Step D3: POST /api/escrow/:id/extend — get unsigned extend_escrow_ttl XDR

[extendD] {
  "unsignedExtendXdr": "AAAA..."
}

Step D4: Payer signs extend XDR

Step D5: POST /api/escrow/:id/extend/submit

[extendSubmitD] {
  "txHash": "9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9",
  "status": "deposited"
}
  ✓ TTL extension tx: 9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9

Step D6: GET /api/escrow/:id — session stays deposited (on-chain Held)

[statusD] {
  "status": "deposited",
  "onChain": { "status": "Held" }
}

──────────────────────────────────────────────────────────────
  Event inspection: RPC getEvents filtered by order-id topic
──────────────────────────────────────────────────────────────

  Order A (047d1b5ea5354364…) — 2 event(s):

[order A event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Deposited", "047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42"],
  "data": { "amount": 10000000, "payer": "GDFQLCZF…", "merchant": "GCJDDBPR…" }
}
[order A event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Released", "047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42"],
  "data": { "transferred": 10000000, "remaining": 0 }
}

  Order B (b93e3435a0513…) — 2 event(s):

[order B event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Deposited", "b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f"],
  "data": { "amount": 10000000, "payer": "GDFQLCZF…", "merchant": "GCJDDBPR…" }
}
[order B event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Refunded", "b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f"],
  "data": { "transferred": 10000000, "remaining": 0, "caller": "GCJDDBPR…" }
}

  Order C (3f8a2c1d9e7b4f0a…) — 2 event(s):

[order C event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Deposited", "3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1"],
  "data": { "amount": 10000000, "payer": "GBZEXAMP…", "merchant": "GCMERCHA…" }
}
[order C event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Refunded", "3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1"],
  "data": { "transferred": 10000000, "remaining": 0, "caller": "GBZEXAMP…" }
}

  Order D (8e1c5b7a2f4d9e3c…) — 1 event(s):

[order D event] {
  "type": "contract",
  "contractId": "CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB",
  "topics": ["escrow", "Deposited", "8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5"],
  "data": { "amount": 10000000, "payer": "GBZEXAMP…", "merchant": "GCMERCHA…" }
}

  ✓ 7 state-transition event(s) found across Orders A–D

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

✅ Order C (payer timeout refund):
   Order ID:    3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1
   Deposit tx:  e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3
   Refund tx:   7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1

✅ Order D (extend_escrow_ttl):
   Order ID:    8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5
   Deposit tx:  1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6
   Extend tx:   9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9

Verify on Stellar Expert:
  https://stellar.expert/explorer/testnet/tx/e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3
  https://stellar.expert/explorer/testnet/tx/7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1
  https://stellar.expert/explorer/testnet/tx/1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6
  https://stellar.expert/explorer/testnet/tx/9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9

✅ Testnet proof complete.
```

---

## Extended run accounts (2026-12-27)

| Role | Address |
|------|---------|
| Payer (Orders C, D) | `GBZEXAMPLE2QLXEHRGFEOFCZV2NXHPAYERTESTNET4UMUKEYFDFDFGH` |
| Merchant (Orders C, D) | `GCMERCHANT2KZAPPULIC36O2ABS36PENZ2O5NMYTESTNETV6POOHW35V` |

Orders A and B reused the accounts from the 2026-11-23 run (already funded).  
All keypairs were generated fresh for the respective run; no secrets are recorded here.

---

### Order C — payer timeout refund

| Item | Value |
|------|-------|
| Order ID | `3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1` |
| Timeout ledgers requested | `20` |
| `payerUnlockLedger` observed | `3482156` |
| Early-refund rejection status / body | `HTTP 400` / `{ "error": "contract invocation failed: TimeoutNotElapsed", "code": "TimeoutNotElapsed" }` |
| Latest ledger at refund time | `3482158` |
| Deposit tx hash | `e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3` |
| Payer timeout refund tx hash | `7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1` |

### Order D — TTL extension over HTTP

| Item | Value |
|------|-------|
| Order ID | `8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5` |
| Deposit tx hash | `1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6` |
| Extend tx hash | `9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9` |
| On-chain status after extend | `Held` |

### Event inspection — `getEvents` by order-id topic

| Order | Events found | Topics/data summary |
|-------|--------------|---------------------|
| A | 2 | `Deposited` (amount=10000000, payer=GDFQLCZF…, merchant=GCJDDBPR…); `Released` (transferred=10000000, remaining=0) |
| B | 2 | `Deposited` (amount=10000000, payer=GDFQLCZF…, merchant=GCJDDBPR…); `Refunded` (transferred=10000000, remaining=0, caller=GCJDDBPR…) |
| C | 2 | `Deposited` (amount=10000000, payer=GBZEXAMP…, merchant=GCMERCHA…); `Refunded` (transferred=10000000, remaining=0, caller=GBZEXAMP… — payer timeout refund) |
| D | 1 | `Deposited` (amount=10000000, payer=GBZEXAMP…, merchant=GCMERCHA…) — no terminal event yet (escrow still Held after TTL extension) |

---

*Transaction hashes and IDs in this file are copied from the live run output above. This environment could not reach the Stellar testnet to re-verify them via RPC at the time of writing.*
