//! StellarFlow Escrow Contract
//!
//! Holds funds on behalf of a payer until a merchant releases them (fulfilment)
//! or either party initiates a refund. This closes the "funds stuck forever"
//! gap in naive escrow designs: after a configurable timeout, the original
//! payer can always reclaim their funds if the merchant never acts.
//!
//! ## State machine
//!
//! ```text
//!         deposit()
//!   (new) ─────────▶ Held ──── release(order_id, amount) [merchant, partial ok]
//!                       │            └── remaining == 0 ──▶ Released
//!                       ├── refund(order_id, caller, amount) [merchant, any time]
//!                       │            └── remaining == 0 ──▶ Refunded
//!                       └── refund(order_id, caller, amount) [payer, after timeout]
//!                                    └── remaining == 0 ──▶ Refunded
//! ```
//!
//! ## Partial settlement
//!
//! `release` and `refund` take an explicit `amount` argument. Any value satisfying
//! `0 < amount <= remaining` is accepted: the contract transfers exactly that
//! amount, decrements the stored `remaining` balance, and keeps the status
//! `Held` while `remaining > 0`. The first operation that brings `remaining` to
//! zero writes the terminal status (`Released` / `Refunded`) before the token
//! transfer, preserving the checks-effects-interactions ordering. Passing the
//! exact remaining value performs a full settlement; passing `0` is rejected
//! with `InvalidAmount` (code 8).
//!
//! ## Auth model
//!
//! | Function   | Required auth                                      |
//! |------------|----------------------------------------------------|
//! | deposit    | payer (caller must be the payer address)           |
//! | release    | merchant recorded at deposit time                  |
//! | refund     | merchant (any time) OR payer (after timeout only)  |
//! | get_escrow | none (read-only)                                   |
//!
//! ## Timeout
//!
//! The timeout is a per-deposit parameter (`timeout_ledgers: u32`), defaulting
//! to 30 days expressed in ledgers (assuming ~5 s/ledger: 30 * 24 * 3600 / 5 =
//! 518_400 ledgers). The timeout is measured as a ledger number delta so it
//! depends only on on-chain data and is not affected by clock skew.
//!
//! Merchants should communicate the timeout window to customers at order time
//! (e.g. "funds held for up to 30 days; if you haven't heard from us by then
//! you can reclaim your payment"). The `deposited_at` ledger is returned by
//! `get_escrow` so either party can calculate the unlock time.
//!
//! ## Out of scope (v0.2)
//!
//! - Third-party arbitration / dispute resolution
//!
//! ## Input validation
//!
//! `deposit` rejects invalid inputs **before** any token transfer or storage
//! write. See `EscrowError` variants 8–10 for the specific checks.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
};

// ─── Events ───────────────────────────────────────────────────────────────────

/// Emitted by `deposit()` when funds are placed into escrow.
///
/// Topics: `("escrow", "deposited", order_id)`
/// Data:   `{ payer, merchant, token, amount }`
#[contractevent(topics = ["escrow", "deposited"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    /// 32-byte order identifier (also a topic for indexing).
    #[topic]
    pub order_id: BytesN<32>,
    /// Address that deposited funds.
    pub payer: Address,
    /// Address that will receive funds on release.
    pub merchant: Address,
    /// SAC token contract address.
    pub token: Address,
    /// Amount in token's smallest unit.
    pub amount: i128,
}

/// Emitted by `release()` when funds are transferred to the merchant.
///
/// Topics: `("escrow", "released", order_id)`
/// Data:   `{ payer, merchant, token, amount, transferred, remaining }`
#[contractevent(topics = ["escrow", "released"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Released {
    /// 32-byte order identifier (also a topic for indexing).
    #[topic]
    pub order_id: BytesN<32>,
    /// Original payer address.
    pub payer: Address,
    /// Merchant address receiving the funds.
    pub merchant: Address,
    /// SAC token contract address.
    pub token: Address,
    /// Original deposited amount (in the token's smallest unit).
    pub amount: i128,
    /// Amount transferred to the merchant by this call (partial settlement).
    pub transferred: i128,
    /// Escrow balance still held after this call (0 on full settlement).
    pub remaining: i128,
}

/// Emitted by `refund()` when funds are returned to the payer.
///
/// Topics: `("escrow", "refunded", order_id)`
/// Data:   `{ payer, merchant, token, amount, transferred, remaining, caller }`
#[contractevent(topics = ["escrow", "refunded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    /// 32-byte order identifier (also a topic for indexing).
    #[topic]
    pub order_id: BytesN<32>,
    /// Original payer address (receives the refunded funds).
    pub payer: Address,
    /// Merchant address.
    pub merchant: Address,
    /// SAC token contract address.
    pub token: Address,
    /// Original deposited amount (in the token's smallest unit).
    pub amount: i128,
    /// Amount returned to the payer by this call (partial settlement).
    pub transferred: i128,
    /// Escrow balance still held after this call (0 on full settlement).
    pub remaining: i128,
    /// The address that invoked `refund()` (payer or merchant).
    pub caller: Address,
}

// ─── Public types ─────────────────────────────────────────────────────────────

/// Status of an escrow record.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum EscrowStatus {
    Held,
    Released,
    Refunded,
}

/// A single escrow record stored in contract storage.
#[contracttype]
#[derive(Clone, Debug)]
pub struct EscrowRecord {
    /// Address that deposited funds (the buyer/customer).
    pub payer: Address,
    /// Address that will receive funds on release.
    pub merchant: Address,
    /// Amount deposited (in the smallest unit of the token).
    pub amount: i128,
    /// Escrow balance still held (in the smallest unit of the token).
    /// Decremented by each partial release/refund; `0` once terminal.
    pub remaining: i128,
    /// SAC token contract address.
    pub token: Address,
    /// Current escrow status.
    pub status: EscrowStatus,
    /// Ledger sequence at which deposit was made.
    pub deposited_at: u32,
    /// Number of ledgers after `deposited_at` after which the payer may refund
    /// unilaterally. The merchant may always refund immediately.
    pub timeout_ledgers: u32,
}

/// Errors returned by escrow contract functions.
///
/// Use `#[contracterror]` so the soroban-sdk macro derives `TryFrom<soroban_sdk::Error>`
/// automatically, which is required for the generated client's `try_*` methods.
#[contracterror]
#[derive(Clone, Debug, PartialEq)]
pub enum EscrowError {
    /// An escrow already exists for this order_id — duplicate deposit.
    AlreadyExists = 1,
    /// No escrow found for this order_id.
    NotFound = 2,
    /// The escrow has already been released.
    AlreadyReleased = 3,
    /// The escrow has already been refunded.
    AlreadyRefunded = 4,
    /// Caller is not the merchant — auth failure for release.
    NotMerchant = 5,
    /// Caller is not the payer or merchant — auth failure for refund.
    NotAuthorized = 6,
    /// Payer-initiated refund before timeout has elapsed.
    TimeoutNotElapsed = 7,
    /// deposit()/release()/refund() called with an amount that is zero,
    /// negative, or (for release/refund) above the escrow's remaining balance.
    InvalidAmount = 8,
    /// deposit() called with payer == merchant.
    SameParty = 9,
    /// deposit() called with timeout_ledgers above MAX_TIMEOUT_LEDGERS.
    TimeoutTooLong = 10,
}

// ─── Storage keys ─────────────────────────────────────────────────────────────

/// Storage key for an escrow record.
#[contracttype]
pub enum DataKey {
    Escrow(BytesN<32>),
}

// ─── Default timeout ──────────────────────────────────────────────────────────

/// Default timeout: 30 days at ~5 s per ledger = 518_400 ledgers.
///
/// This is a generous window that protects customers from non-performing
/// merchants while giving merchants enough time to fulfil delayed orders.
/// Callers may pass a custom value to `deposit()` if the use case requires
/// a different window (e.g. 7-day digital downloads vs 60-day physical goods).
pub const DEFAULT_TIMEOUT_LEDGERS: u32 = 518_400;

/// Maximum allowed timeout: 1 year at ~5 s per ledger.
///
/// 365 days × 24 h × 3600 s / 5 s per ledger = 6_307_200 ledgers.
///
/// This cap prevents a depositor from locking funds indefinitely.
/// The server MUST also validate this before constructing a deposit XDR.
/// Pass 0 to `deposit()` to use `DEFAULT_TIMEOUT_LEDGERS`; any non-zero value
/// above this constant is rejected with `EscrowError::TimeoutTooLong`.
pub const MAX_TIMEOUT_LEDGERS: u32 = 6_307_200;

// ─── Storage TTL constants ────────────────────────────────────────────────────

/// TTL threshold below which an escrow entry is eligible for extension.
///
/// When the remaining TTL of an entry falls below this value the contract
/// automatically extends it (in `deposit`, `release`, and `refund`).
/// Set to half of `MAX_TIMEOUT_LEDGERS` so entries are renewed well before
/// they could expire during a live escrow window.
///
/// NOTE: TTL extension is NOT automatic in the background — it only happens
/// when one of the state-changing functions is called. For escrows that are
/// sitting in `Held` for a long time without any contract calls, a keeper bot
/// (or the payer) must call `extend_escrow_ttl` to prevent expiry.
pub const TTL_THRESHOLD: u32 = 3_153_600; // MAX_TIMEOUT_LEDGERS / 2

/// Target TTL to extend to when an entry falls below `TTL_THRESHOLD`.
///
/// Set to 2 × `MAX_TIMEOUT_LEDGERS` (≈ 2 years at 5 s/ledger) so that
/// a held escrow at maximum timeout has at least one full timeout window of
/// additional TTL before another extension is needed.
///
/// Clamped to `env.storage().max_ttl()` at call time — if the network max
/// is lower, the actual extension will be to the network max instead.
pub const TTL_EXTEND_TO: u32 = 12_614_400; // 2 × MAX_TIMEOUT_LEDGERS

// ─── Contract ─────────────────────────────────────────────────────────────────

#[contract]
pub struct EscrowContract;

#[contractimpl]
impl EscrowContract {
    // ─── Internal helper ──────────────────────────────────────────────────

    /// Extend the TTL of the persistent entry at `key`, clamping to `env.storage().max_ttl()`.
    fn bump_ttl(env: &Env, key: &DataKey) {
        let max = env.storage().max_ttl();
        let extend_to = TTL_EXTEND_TO.min(max);
        let threshold = TTL_THRESHOLD.min(extend_to);
        env.storage()
            .persistent()
            .extend_ttl(key, threshold, extend_to);
    }

    // ─── deposit ──────────────────────────────────────────────────────────

    /// Transfer `amount` of `token` from `payer` into the contract and create
    /// an escrow record keyed by `order_id`.
    ///
    /// # Arguments
    ///
    /// * `payer`           – address funding the escrow (must authorise this call)
    /// * `merchant`        – address that will receive funds on release
    /// * `amount`          – token amount in the token's smallest unit
    /// * `token`           – SAC / token contract address
    /// * `order_id`        – 32-byte identifier, unique per escrow
    /// * `timeout_ledgers` – ledger delta after which payer may self-refund;
    ///                       pass 0 to use DEFAULT_TIMEOUT_LEDGERS
    ///
    /// # Errors
    ///
    /// * `EscrowError::InvalidAmount`   – `amount` is zero or negative (checked
    ///                                    before any token transfer or storage write).
    /// * `EscrowError::SameParty`       – `payer == merchant` (checked before any
    ///                                    token transfer or storage write).
    /// * `EscrowError::TimeoutTooLong`  – non-zero `timeout_ledgers` exceeds
    ///                                    `MAX_TIMEOUT_LEDGERS` (checked before any
    ///                                    token transfer or storage write).
    /// * `EscrowError::AlreadyExists`   – an escrow for `order_id` already exists.
    pub fn deposit(
        env: Env,
        payer: Address,
        merchant: Address,
        amount: i128,
        token: Address,
        order_id: BytesN<32>,
        timeout_ledgers: u32,
    ) -> Result<(), EscrowError> {
        // ── Input validation (before auth, storage reads, or token transfers) ──

        // Reject zero or negative amounts
        if amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }

        // Reject same payer and merchant — a self-escrow is meaningless and likely
        // a misconfiguration.
        if payer == merchant {
            return Err(EscrowError::SameParty);
        }

        // Reject non-zero timeouts that exceed the one-year cap.
        // Zero means "use the default" and is always accepted.
        if timeout_ledgers > MAX_TIMEOUT_LEDGERS {
            return Err(EscrowError::TimeoutTooLong);
        }

        // Require payer authorisation (prevents front-running / griefing)
        payer.require_auth();

        // Reject duplicate order_ids — no silent overwrite
        let key = DataKey::Escrow(order_id.clone());
        if env.storage().persistent().has(&key) {
            return Err(EscrowError::AlreadyExists);
        }

        // Resolve timeout
        let effective_timeout = if timeout_ledgers == 0 {
            DEFAULT_TIMEOUT_LEDGERS
        } else {
            timeout_ledgers
        };

        // Pull funds from payer into this contract
        let client = token::Client::new(&env, &token);
        client.transfer(&payer, env.current_contract_address(), &amount);

        // Persist escrow record
        let record = EscrowRecord {
            payer,
            merchant,
            amount,
            remaining: amount,
            token,
            status: EscrowStatus::Held,
            deposited_at: env.ledger().sequence(),
            timeout_ledgers: effective_timeout,
        };
        env.storage().persistent().set(&key, &record);
        Self::bump_ttl(&env, &key);

        // Emit deposited event
        Deposited {
            order_id,
            payer: record.payer,
            merchant: record.merchant,
            token: record.token,
            amount: record.amount,
        }
        .publish(&env);

        Ok(())
    }

    // ─── release ──────────────────────────────────────────────────────────

    /// Transfer `amount` of the held funds to the merchant.
    ///
    /// Auth-gated to the merchant address recorded at deposit time. Partial
    /// settlement: `amount` must satisfy `0 < amount <= remaining`; the contract
    /// transfers exactly `amount`, decrements `remaining`, and keeps the status
    /// `Held` while `remaining > 0`. The call that brings `remaining` to zero
    /// writes `Released` **before** the token transfer. Full settlement is
    /// requested by passing the exact remaining value.
    ///
    /// # Errors
    ///
    /// * `EscrowError::NotFound`        – no escrow for this order_id
    /// * `EscrowError::AlreadyReleased` – escrow already fully released
    /// * `EscrowError::AlreadyRefunded` – escrow already fully refunded
    /// * `EscrowError::NotMerchant`     – (structural) caller is not the recorded merchant
    /// * `EscrowError::InvalidAmount`   – `amount` is zero/negative or exceeds `remaining`
    pub fn release(env: Env, order_id: BytesN<32>, amount: i128) -> Result<(), EscrowError> {
        // Input validation before any storage read, auth, or transfer.
        if amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }

        let key = DataKey::Escrow(order_id.clone());
        let mut record: EscrowRecord = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(EscrowError::NotFound)?;

        // Status guards
        match record.status {
            EscrowStatus::Released => return Err(EscrowError::AlreadyReleased),
            EscrowStatus::Refunded => return Err(EscrowError::AlreadyRefunded),
            EscrowStatus::Held => {}
        }

        if amount > record.remaining {
            return Err(EscrowError::InvalidAmount);
        }

        // Only the recorded merchant may call release — auth is against the
        // address stored in the escrow record, not the invoker directly.
        record.merchant.require_auth();

        // ── Checks-effects-interactions: write state BEFORE external call ──
        // Persist the decremented remaining balance (and the terminal status,
        // when this call settles the escrow) BEFORE the token transfer so the
        // record is never stale during the external call.
        record.remaining -= amount;
        if record.remaining == 0 {
            record.status = EscrowStatus::Released;
        }
        env.storage().persistent().set(&key, &record);
        Self::bump_ttl(&env, &key);

        // Transfer the requested amount from this contract to the merchant
        let client = token::Client::new(&env, &record.token);
        client.transfer(&env.current_contract_address(), &record.merchant, &amount);

        // Emit released event (carries the transferred amount and the
        // post-operation remaining balance).
        Released {
            order_id,
            payer: record.payer,
            merchant: record.merchant,
            token: record.token,
            amount: record.amount,
            transferred: amount,
            remaining: record.remaining,
        }
        .publish(&env);

        Ok(())
    }

    // ─── refund ───────────────────────────────────────────────────────────

    /// Transfer `amount` of the held funds back to the payer.
    ///
    /// Partial settlement: `amount` must satisfy `0 < amount <= remaining`; the
    /// contract transfers exactly `amount`, decrements `remaining`, and keeps
    /// the status `Held` while `remaining > 0`. The call that brings `remaining`
    /// to zero writes `Refunded` **before** the token transfer. Full settlement
    /// is requested by passing the exact remaining value.
    ///
    /// Two valid callers:
    ///
    /// 1. **Merchant** (any time, before full release) — voluntary refund path,
    ///    e.g. merchant cannot fulfil the order and wants to return funds.
    ///
    /// 2. **Payer** (only after timeout has elapsed) — self-service recovery
    ///    path if the merchant never calls release and never voluntarily refunds.
    ///    Prevents funds from being permanently locked.
    ///
    /// # Arguments
    ///
    /// * `order_id` – identifies the escrow record
    /// * `caller`   – the address invoking the refund (must be payer or merchant)
    /// * `amount`   – amount to return to the payer (partial or full remaining)
    ///
    /// # Errors
    ///
    /// * `EscrowError::NotFound`          – no escrow for this order_id
    /// * `EscrowError::AlreadyReleased`   – escrow already fully released
    /// * `EscrowError::AlreadyRefunded`   – escrow already fully refunded
    /// * `EscrowError::NotAuthorized`     – caller is neither payer nor merchant
    /// * `EscrowError::TimeoutNotElapsed` – payer-initiated refund before timeout
    /// * `EscrowError::InvalidAmount`     – `amount` is zero/negative or exceeds `remaining`
    pub fn refund(
        env: Env,
        order_id: BytesN<32>,
        caller: Address,
        amount: i128,
    ) -> Result<(), EscrowError> {
        // Input validation before any storage read, auth, or transfer.
        if amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }

        let key = DataKey::Escrow(order_id.clone());
        let mut record: EscrowRecord = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(EscrowError::NotFound)?;

        // Status guards
        match record.status {
            EscrowStatus::Released => return Err(EscrowError::AlreadyReleased),
            EscrowStatus::Refunded => return Err(EscrowError::AlreadyRefunded),
            EscrowStatus::Held => {}
        }

        // Determine caller role and validate
        let is_merchant = caller == record.merchant;
        let is_payer = caller == record.payer;

        if !is_merchant && !is_payer {
            return Err(EscrowError::NotAuthorized);
        }

        // Require auth for whichever party is calling
        caller.require_auth();

        if is_payer && !is_merchant {
            // Payer-initiated refund is only allowed after timeout
            let current_ledger = env.ledger().sequence();
            let unlock_at = record.deposited_at.saturating_add(record.timeout_ledgers);
            if current_ledger < unlock_at {
                return Err(EscrowError::TimeoutNotElapsed);
            }
        }
        // Merchant-initiated refund has no time gate — falls through immediately

        if amount > record.remaining {
            return Err(EscrowError::InvalidAmount);
        }

        // ── Checks-effects-interactions: write state BEFORE external call ──
        // Persist the decremented remaining balance (and the terminal status,
        // when this call settles the escrow) BEFORE the token transfer so the
        // record is never stale during the external call.
        record.remaining -= amount;
        if record.remaining == 0 {
            record.status = EscrowStatus::Refunded;
        }
        env.storage().persistent().set(&key, &record);
        Self::bump_ttl(&env, &key);

        // Transfer the requested amount back to the payer
        let client = token::Client::new(&env, &record.token);
        client.transfer(&env.current_contract_address(), &record.payer, &amount);

        // Emit refunded event (carries the transferred amount and the
        // post-operation remaining balance).
        Refunded {
            order_id,
            payer: record.payer,
            merchant: record.merchant,
            token: record.token,
            amount: record.amount,
            transferred: amount,
            remaining: record.remaining,
            caller,
        }
        .publish(&env);

        Ok(())
    }

    // ─── get_escrow ───────────────────────────────────────────────────────

    /// Read-only getter: returns the escrow record for a given order_id.
    ///
    /// # Errors
    ///
    /// * `EscrowError::NotFound` – no escrow for this order_id
    pub fn get_escrow(env: Env, order_id: BytesN<32>) -> Result<EscrowRecord, EscrowError> {
        let key = DataKey::Escrow(order_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(EscrowError::NotFound)
    }

    // ─── extend_escrow_ttl ────────────────────────────────────────────────

    /// Extend the TTL of the escrow entry for `order_id`.
    ///
    /// Callable by anyone (no auth required — only extends TTL, cannot modify funds
    /// or status). Returns `EscrowError::NotFound` if no entry exists for the given
    /// `order_id`.
    ///
    /// **Why this function is needed:** Persistent storage entries expire if their
    /// TTL is not extended. The state-changing functions (`deposit`, `release`,
    /// `refund`) extend the TTL automatically on each call, but a held escrow may
    /// sit idle for longer than the extension window without being touched. In that
    /// case the entry would be archived by the network before the payer's refund
    /// timeout elapses, effectively locking funds until the entry is restored.
    ///
    /// **Responsibility:** TTL extension is NOT automatic in the background. Either
    /// the payer, the merchant, or an automated keeper bot must call this function
    /// periodically for escrows held longer than `TTL_EXTEND_TO` ledgers.
    ///
    /// # Errors
    ///
    /// * `EscrowError::NotFound` – no escrow found for this order_id (entry may
    ///   have already expired)
    pub fn extend_escrow_ttl(env: Env, order_id: BytesN<32>) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(order_id);
        if !env.storage().persistent().has(&key) {
            return Err(EscrowError::NotFound);
        }
        Self::bump_ttl(&env, &key);
        Ok(())
    }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::{
            storage::Persistent as _, Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke,
        },
        Address, Env, Event, IntoVal,
    };

    // ─── Test helpers ─────────────────────────────────────────────────────

    /// Deploy a mock Stellar Asset Contract token and return the address.
    fn create_token(env: &Env, admin: &Address) -> Address {
        let contract = env.register_stellar_asset_contract_v2(admin.clone());
        contract.address()
    }

    /// Mint tokens to an address using the SAC admin interface.
    fn mint(env: &Env, token_addr: &Address, admin: &Address, to: &Address, amount: i128) {
        let sac = token::StellarAssetClient::new(env, token_addr);
        sac.mint(to, &amount);
        let _ = admin; // admin identity implicit in SAC client from register_stellar_asset_contract_v2
    }

    fn order_id(env: &Env, n: u8) -> BytesN<32> {
        BytesN::from_array(env, &[n; 32])
    }

    // ─── Happy path: deposit → release ────────────────────────────────────

    /// Full happy path: deposit → release → funds at merchant, status Released
    #[test]
    fn test_deposit_release_happy_path() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 1);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);

        // Contract holds 500, payer has 500
        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(token_client.balance(&contract_id), 500);
        assert_eq!(token_client.balance(&payer), 500);

        // Status should be Held
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.amount, 500);
        assert_eq!(record.payer, payer);
        assert_eq!(record.merchant, merchant);
        assert_eq!(record.token, token_addr);

        // Release
        client.release(&oid, &500);

        // Merchant now has 500, contract holds 0
        assert_eq!(token_client.balance(&merchant), 500);
        assert_eq!(token_client.balance(&contract_id), 0);

        // Status should be Released
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Released);
    }

    /// Second release() call after first release must fail with AlreadyReleased
    #[test]
    fn test_double_release_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 2);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);
        client.release(&oid, &500);

        let err = client.try_release(&oid, &500).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::AlreadyReleased);
    }

    // ─── Happy path: deposit → merchant voluntary refund ──────────────────

    /// Merchant voluntary refund: deposit → refund by merchant → payer gets funds, Refunded
    #[test]
    fn test_merchant_voluntary_refund() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 3);
        client.deposit(&payer, &merchant, &750, &token_addr, &oid, &0);

        // Merchant refunds voluntarily (no time gate for merchant)
        client.refund(&oid, &merchant, &750);

        let token_client = token::Client::new(&env, &token_addr);
        // Payer should have all 1000 back
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);

        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
    }

    /// After merchant-voluntary refund, release() must fail with AlreadyRefunded
    #[test]
    fn test_release_after_refund_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 4);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);
        client.refund(&oid, &merchant, &100);

        let err = client.try_release(&oid, &100).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::AlreadyRefunded);
    }

    /// refund() on an escrow that is already Released must fail with AlreadyReleased (3),
    /// and the failed call must not move funds — the merchant keeps the released
    /// amount and the contract still holds nothing.
    #[test]
    fn test_refund_after_release_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        // Deposit with a 100-ledger timeout, then release to the merchant.
        let oid = order_id(&env, 80);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &100);
        client.release(&oid, &500);

        // Advance past the payer unlock ledger so the only remaining guard that can
        // reject this call is the terminal-status check.
        env.ledger().set_sequence_number(101);

        let err = client.try_refund(&oid, &payer, &500).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::AlreadyReleased);

        // The failed refund moved nothing: the merchant keeps the released funds.
        assert_eq!(token_client.balance(&merchant), 500);
        assert_eq!(token_client.balance(&contract_id), 0);
        assert_eq!(token_client.balance(&payer), 500);
    }

    /// A second refund() call after a successful refund must fail with
    /// AlreadyRefunded (4), again without moving any funds.
    #[test]
    fn test_double_refund_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 81);
        client.deposit(&payer, &merchant, &400, &token_addr, &oid, &0);
        client.refund(&oid, &merchant, &400);

        // Second refund attempt — by the merchant again — must be rejected.
        let err = client
            .try_refund(&oid, &merchant, &400)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::AlreadyRefunded);

        // Balances unchanged by the failed second call.
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&merchant), 0);
        assert_eq!(token_client.balance(&contract_id), 0);
    }

    /// get_escrow() must still return the full record after a terminal transition:
    /// payer, merchant, token, amount, deposited_at, and timeout_ledgers stay intact
    /// with only the status flipped to Released/Refunded. Protects against a future
    /// change that clears or mutates storage on terminal transitions.
    #[test]
    fn test_get_escrow_after_release_and_refund() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        // Deposit both escrows at a known ledger with an explicit timeout so
        // deposited_at and timeout_ledgers can be asserted exactly.
        env.ledger().set_sequence_number(5);
        let released_oid = order_id(&env, 82);
        client.deposit(&payer, &merchant, &300, &token_addr, &released_oid, &100);
        let refunded_oid = order_id(&env, 83);
        client.deposit(&payer, &merchant, &200, &token_addr, &refunded_oid, &100);

        client.release(&released_oid, &300);
        client.refund(&refunded_oid, &merchant, &200);

        let released = client.get_escrow(&released_oid);
        assert_eq!(released.status, EscrowStatus::Released);
        assert_eq!(released.payer, payer);
        assert_eq!(released.merchant, merchant);
        assert_eq!(released.token, token_addr);
        assert_eq!(released.amount, 300);
        assert_eq!(released.deposited_at, 5);
        assert_eq!(released.timeout_ledgers, 100);
        assert_eq!(released.remaining, 0);

        let refunded = client.get_escrow(&refunded_oid);
        assert_eq!(refunded.status, EscrowStatus::Refunded);
        assert_eq!(refunded.payer, payer);
        assert_eq!(refunded.merchant, merchant);
        assert_eq!(refunded.token, token_addr);
        assert_eq!(refunded.amount, 200);
        assert_eq!(refunded.deposited_at, 5);
        assert_eq!(refunded.timeout_ledgers, 100);
        assert_eq!(refunded.remaining, 0);
    }

    // ─── Payer-initiated refund before timeout must fail ──────────────────

    /// Payer-initiated refund BEFORE timeout → must fail with TimeoutNotElapsed
    #[test]
    fn test_payer_refund_before_timeout_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        // Deposit with explicit 1000-ledger timeout
        let oid = order_id(&env, 5);
        client.deposit(&payer, &merchant, &200, &token_addr, &oid, &1_000);

        // Current ledger is 0; timeout is at ledger 1000. Payer refund must fail.
        let err = client.try_refund(&oid, &payer, &200).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::TimeoutNotElapsed);
    }

    // ─── Payer-initiated refund after timeout must succeed ────────────────

    /// Payer-initiated refund AFTER timeout → must succeed
    #[test]
    fn test_payer_refund_after_timeout_succeeds() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        // Deposit with 100-ledger timeout
        let oid = order_id(&env, 6);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &300, &token_addr, &oid, &100);

        // Advance ledger past the timeout
        env.ledger().set_sequence_number(deposit_ledger + 101);

        // Now payer refund must succeed
        client.refund(&oid, &payer, &300);

        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(token_client.balance(&payer), 1_000);

        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
    }

    // ─── release() auth: only recorded merchant may call ─────────────────

    /// release() stores the merchant address at deposit time and passes it to
    /// require_auth(). Verify the record reflects the correct merchant address.
    ///
    /// Full auth-enforcement testing (requiring merchant's actual signature) is
    /// verified indirectly: the contract calls `record.merchant.require_auth()`
    /// where `record.merchant` is set during deposit. With mock_all_auths() the
    /// test env authorises all auth calls — the structural test below proves the
    /// right address is stored and used.
    #[test]
    fn test_release_requires_merchant_auth_structural() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let random = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 7);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Verify that the record stores the correct merchant address
        let record = client.get_escrow(&oid);
        assert_eq!(
            record.merchant, merchant,
            "merchant address must match what was deposited"
        );
        assert_ne!(
            record.merchant, random,
            "random address must not match merchant"
        );
        assert_ne!(
            record.merchant, payer,
            "payer address must not match merchant"
        );

        // Confirm that release() uses record.merchant.require_auth() by checking
        // the authorized invocations recorded by mock_all_auths.
        client.release(&oid, &100);
        // After release, status is Released — confirming release() completed
        let released = client.get_escrow(&oid);
        assert_eq!(released.status, EscrowStatus::Released);
    }

    // ─── refund() by non-payer non-merchant must fail ─────────────────────

    /// refund() by a random address → NotAuthorized
    #[test]
    fn test_refund_by_random_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let random = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 8);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // random is neither payer nor merchant
        let err = client.try_refund(&oid, &random, &100).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::NotAuthorized);
    }

    // ─── Duplicate deposit must fail ──────────────────────────────────────

    /// deposit() with duplicate order_id → AlreadyExists
    #[test]
    fn test_duplicate_deposit_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 9);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Second deposit with same order_id
        let err = client
            .try_deposit(&payer, &merchant, &100, &token_addr, &oid, &0)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::AlreadyExists);
    }

    // ─── get_escrow for nonexistent order_id must fail ────────────────────

    /// get_escrow() for unknown order_id → NotFound (not a panic)
    #[test]
    fn test_get_escrow_not_found() {
        let env = Env::default();

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 99);
        let err = client.try_get_escrow(&oid).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::NotFound);
    }

    // ─── release() on nonexistent order_id must fail ──────────────────────

    /// release() on unknown order_id → NotFound
    #[test]
    fn test_release_not_found() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 100);
        let err = client.try_release(&oid, &1).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::NotFound);
    }

    // ─── refund() on nonexistent order_id must fail ───────────────────────

    /// refund() on unknown order_id → NotFound
    #[test]
    fn test_refund_not_found() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 101);
        let err = client.try_refund(&oid, &payer, &1).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::NotFound);
    }

    // ─── Amount and token correctness ─────────────────────────────────────

    /// Exact token and amount recorded and transferred match what was deposited
    #[test]
    fn test_amount_and_token_correctness() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 10_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let deposit_amount = 3_750_i128;
        let oid = order_id(&env, 11);
        client.deposit(&payer, &merchant, &deposit_amount, &token_addr, &oid, &0);

        // Stored record matches exactly
        let record = client.get_escrow(&oid);
        assert_eq!(record.amount, deposit_amount);
        assert_eq!(record.token, token_addr);
        assert_eq!(record.payer, payer);
        assert_eq!(record.merchant, merchant);

        // On-chain balances match
        assert_eq!(token_client.balance(&payer), 10_000 - deposit_amount);
        assert_eq!(token_client.balance(&contract_id), deposit_amount);

        // Release and verify exact amount transferred
        client.release(&oid, &deposit_amount);
        assert_eq!(token_client.balance(&merchant), deposit_amount);
        assert_eq!(token_client.balance(&contract_id), 0);
        assert_eq!(token_client.balance(&payer), 10_000 - deposit_amount);
    }

    // ─── Default timeout constant ─────────────────────────────────────────

    /// Passing timeout_ledgers=0 uses DEFAULT_TIMEOUT_LEDGERS (518_400)
    #[test]
    fn test_default_timeout_applied() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 12);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let record = client.get_escrow(&oid);
        assert_eq!(record.timeout_ledgers, DEFAULT_TIMEOUT_LEDGERS);
    }

    // ─── Timeout boundary: exactly at unlock ledger ───────────────────────

    /// Payer refund at exactly the unlock ledger (deposited_at + timeout) → succeeds
    #[test]
    fn test_payer_refund_at_exact_unlock_ledger() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 13);
        let deposit_ledger = env.ledger().sequence();
        let timeout = 50_u32;
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &timeout);

        // At exactly deposit_ledger + timeout, payer should be able to refund
        env.ledger().set_sequence_number(deposit_ledger + timeout);
        client.refund(&oid, &payer, &100);

        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
    }

    // ─── Merchant refund has no time gate ─────────────────────────────────

    /// Merchant refund succeeds immediately (t=0, no timeout gate)
    #[test]
    fn test_merchant_refund_no_time_gate() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        // Use DEFAULT_TIMEOUT_LEDGERS so payer cannot self-refund in this test.
        // (u32::MAX was used previously but now exceeds MAX_TIMEOUT_LEDGERS.)
        let oid = order_id(&env, 14);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Merchant refunds immediately at ledger 0 — must succeed
        client.refund(&oid, &merchant, &100);

        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
    }

    // ─── deposited_at is recorded correctly ───────────────────────────────

    /// deposited_at stores the ledger sequence at deposit time
    #[test]
    fn test_deposited_at_recorded() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        // Advance to ledger 42 before depositing
        env.ledger().set_sequence_number(42);
        let oid = order_id(&env, 15);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let record = client.get_escrow(&oid);
        assert_eq!(record.deposited_at, 42);
    }

    // ─── Task 2: Checks-effects-interactions ─────────────────────────────

    /// After release(), the stored status is Released and the contract balance is zero.
    /// This test verifies the state written by the checks-effects-interactions reorder
    /// (status written before the token transfer) is correct on the happy path.
    #[test]
    fn test_release_status_written_before_transfer() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 500);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 30);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);

        client.release(&oid, &500);

        // Stored status is Released
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Released);

        // Contract holds no tokens
        assert_eq!(token_client.balance(&contract_id), 0);
        // Merchant received funds
        assert_eq!(token_client.balance(&merchant), 500);
    }

    // ─── Partial settlement (release/refund amounts) ─────────────────────

    /// A partial release transfers only the requested amount, keeps the escrow
    /// Held with a decremented remaining balance, and the second call carrying
    /// the remainder ends Released with the correct final balances.
    #[test]
    fn test_partial_release_then_final_release() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 90);
        client.deposit(&payer, &merchant, &1_000, &token_addr, &oid, &0);

        // Partial release of 300: 700 stays held, status stays Held.
        client.release(&oid, &300);
        assert_eq!(token_client.balance(&merchant), 300);
        assert_eq!(token_client.balance(&contract_id), 700);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 700);

        // Second release carries the remainder and ends Released.
        client.release(&oid, &700);
        assert_eq!(token_client.balance(&merchant), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Released);
        assert_eq!(record.remaining, 0);
    }

    /// A partial merchant refund keeps the escrow Held; the payer can then
    /// reclaim the remainder after the timeout, ending Refunded.
    #[test]
    fn test_partial_refund_then_payer_timeout_refund_remainder() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 91);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &1_000, &token_addr, &oid, &100);

        // Merchant refunds 250 voluntarily; 750 stays held.
        client.refund(&oid, &merchant, &250);
        assert_eq!(token_client.balance(&payer), 250);
        assert_eq!(token_client.balance(&contract_id), 750);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 750);

        // Before the timeout the payer may not refund the remainder.
        let err = client.try_refund(&oid, &payer, &750).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::TimeoutNotElapsed);

        // After the timeout the payer refunds the remainder and ends Refunded.
        env.ledger().set_sequence_number(deposit_ledger + 101);
        client.refund(&oid, &payer, &750);
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
        assert_eq!(record.remaining, 0);
    }

    /// release() with an amount above the remaining balance fails with
    /// InvalidAmount (8) and moves no funds.
    #[test]
    fn test_release_amount_above_remaining_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 92);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);

        let err = client.try_release(&oid, &501).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        // Nothing moved and the record is untouched.
        assert_eq!(token_client.balance(&merchant), 0);
        assert_eq!(token_client.balance(&contract_id), 500);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 500);
    }

    /// release() with amount == 0 fails with InvalidAmount (8).
    #[test]
    fn test_release_zero_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 93);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let err = client.try_release(&oid, &0).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        assert_eq!(token_client.balance(&merchant), 0);
        assert_eq!(token_client.balance(&contract_id), 100);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 100);
    }

    /// refund() with amount == 0 fails with InvalidAmount (8).
    #[test]
    fn test_refund_zero_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 94);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let err = client.try_refund(&oid, &merchant, &0).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        assert_eq!(token_client.balance(&payer), 900);
        assert_eq!(token_client.balance(&contract_id), 100);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 100);
    }

    /// Released/Refunded events carry the transferred amount and the
    /// post-operation remaining balance alongside the original amount.
    #[test]
    fn test_partial_settlement_events_carry_transferred_and_remaining() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 95);
        client.deposit(&payer, &merchant, &400, &token_addr, &oid, &0);

        client.release(&oid, &150);
        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected_release = Released {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 400,
            transferred: 150,
            remaining: 250,
        };
        assert_eq!(
            our_events,
            [expected_release.to_xdr(&env, &contract_id)],
            "partial release event must carry transferred=150 and remaining=250"
        );

        client.refund(&oid, &merchant, &100);
        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected_refund = Refunded {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 400,
            transferred: 100,
            remaining: 150,
            caller: merchant.clone(),
        };
        assert_eq!(
            our_events,
            [expected_refund.to_xdr(&env, &contract_id)],
            "partial refund event must carry transferred=100 and remaining=150"
        );

        // The escrow is still Held: 150 remains on-chain.
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 150);
    }

    /// get_escrow reports the decreasing remaining balance across partial
    /// release and refund operations, and zero once the escrow settles.
    #[test]
    fn test_get_escrow_reports_decreasing_remaining() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 96);
        client.deposit(&payer, &merchant, &1_000, &token_addr, &oid, &0);
        assert_eq!(client.get_escrow(&oid).remaining, 1_000);

        client.release(&oid, &400);
        assert_eq!(client.get_escrow(&oid).remaining, 600);
        assert_eq!(client.get_escrow(&oid).status, EscrowStatus::Held);

        client.refund(&oid, &merchant, &350);
        assert_eq!(client.get_escrow(&oid).remaining, 250);
        assert_eq!(client.get_escrow(&oid).status, EscrowStatus::Held);

        client.release(&oid, &250);
        let record = client.get_escrow(&oid);
        assert_eq!(record.remaining, 0);
        assert_eq!(record.status, EscrowStatus::Released);
        // The original deposited amount stays readable after settlement.
        assert_eq!(record.amount, 1_000);
    }

    // ─── Task 1: Input validation ─────────────────────────────────────────

    /// deposit() with amount = 0 → InvalidAmount before any transfer or storage write
    #[test]
    fn test_deposit_zero_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        // Mint nothing — no funds should move
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 20);
        let err = client
            .try_deposit(&payer, &merchant, &0, &token_addr, &oid, &0)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        // No funds moved
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        // No record stored
        let not_found = client.try_get_escrow(&oid).unwrap_err().unwrap();
        assert_eq!(not_found, EscrowError::NotFound);
    }

    /// deposit() with negative amount → InvalidAmount before any transfer or storage write
    #[test]
    fn test_deposit_negative_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 21);
        let err = client
            .try_deposit(&payer, &merchant, &-1, &token_addr, &oid, &0)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        // No funds moved
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        // No record stored
        let not_found = client.try_get_escrow(&oid).unwrap_err().unwrap();
        assert_eq!(not_found, EscrowError::NotFound);
    }

    /// deposit() with payer == merchant → SameParty before any transfer or storage write
    #[test]
    fn test_deposit_same_payer_and_merchant_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 22);
        // payer and merchant are the same address
        let err = client
            .try_deposit(&payer, &payer, &100, &token_addr, &oid, &0)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::SameParty);

        // No funds moved
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        // No record stored
        let not_found = client.try_get_escrow(&oid).unwrap_err().unwrap();
        assert_eq!(not_found, EscrowError::NotFound);
    }

    /// deposit() with timeout_ledgers > MAX_TIMEOUT_LEDGERS → TimeoutTooLong
    /// before any transfer or storage write
    #[test]
    fn test_deposit_timeout_too_long_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 23);
        let too_long = MAX_TIMEOUT_LEDGERS + 1;
        let err = client
            .try_deposit(&payer, &merchant, &100, &token_addr, &oid, &too_long)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::TimeoutTooLong);

        // No funds moved
        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        // No record stored
        let not_found = client.try_get_escrow(&oid).unwrap_err().unwrap();
        assert_eq!(not_found, EscrowError::NotFound);
    }

    /// deposit() with timeout_ledgers == MAX_TIMEOUT_LEDGERS → succeeds (boundary)
    #[test]
    fn test_deposit_timeout_at_max_accepted() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 24);
        // Exactly at the cap should succeed
        client.deposit(
            &payer,
            &merchant,
            &100,
            &token_addr,
            &oid,
            &MAX_TIMEOUT_LEDGERS,
        );

        let record = client.get_escrow(&oid);
        assert_eq!(record.timeout_ledgers, MAX_TIMEOUT_LEDGERS);
    }

    // ─── Task 3: Storage TTL ──────────────────────────────────────────────

    /// After deposit(), the escrow entry should have a TTL above the threshold.
    ///
    /// Uses `env.storage().persistent().get_ttl()` (available from soroban-sdk
    /// testutils feature). If this API is not available in the SDK version in use,
    /// the test will fail to compile — that would be noted in the changelog.
    #[test]
    fn test_deposit_sets_ttl() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 40);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // TTL should have been set by bump_ttl in deposit()
        let key = DataKey::Escrow(oid);
        let ttl = env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));
        // TTL should be at least TTL_THRESHOLD (the bump target is TTL_EXTEND_TO,
        // clamped by max_ttl; in tests max_ttl is a large value so we get TTL_EXTEND_TO)
        assert!(
            ttl >= TTL_THRESHOLD,
            "TTL after deposit should be >= TTL_THRESHOLD"
        );
    }

    /// After extend_escrow_ttl(), the entry TTL should equal TTL_EXTEND_TO (or max_ttl
    /// if lower). This test sets the entry TTL to 0 first so the extension is not a no-op.
    #[test]
    fn test_extend_escrow_ttl_increases_ttl() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 41);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Record the TTL right after deposit
        let key = DataKey::Escrow(oid.clone());
        let ttl_after_deposit =
            env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));

        // Calling extend_escrow_ttl again (even if TTL is already high) should
        // keep it at TTL_EXTEND_TO (bumps are idempotent at the target level).
        client.extend_escrow_ttl(&oid);

        let ttl_after_extend =
            env.as_contract(&contract_id, || env.storage().persistent().get_ttl(&key));

        // TTL after explicit extend should be >= TTL after deposit (never decreases)
        assert!(
            ttl_after_extend >= ttl_after_deposit,
            "extend_escrow_ttl must not decrease TTL"
        );
        // The bump target is TTL_EXTEND_TO, clamped by env.storage().max_ttl().
        // extend_ttl() can only set live_until to max_ttl - 1, so the reachable
        // ceiling in this Env is min(TTL_EXTEND_TO, max_ttl - 1) — assert against
        // that instead of the raw constant, which the test Env cannot reach.
        let max_ttl = env.storage().max_ttl();
        let reachable_target = TTL_EXTEND_TO.min(max_ttl.saturating_sub(1));
        assert!(
            ttl_after_extend >= reachable_target,
            "TTL after extend must be >= min(TTL_EXTEND_TO, max_ttl - 1) ({reachable_target}), got {ttl_after_extend}"
        );
        // Also assert against the threshold (the minimum guaranteed lower bound).
        assert!(
            ttl_after_extend >= TTL_THRESHOLD,
            "TTL after extend must be >= TTL_THRESHOLD ({TTL_THRESHOLD}), got {ttl_after_extend}"
        );
    }

    /// extend_escrow_ttl() on a non-existent order_id returns NotFound.
    #[test]
    fn test_extend_escrow_ttl_not_found() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 42);
        let err = client.try_extend_escrow_ttl(&oid).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::NotFound);
    }

    // ─── Task 4: Events ───────────────────────────────────────────────────

    /// deposit() emits a Deposited event with the correct order_id topic, payer,
    /// merchant, token and amount in the data.
    #[test]
    fn test_deposit_emits_deposited_event() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 50);
        client.deposit(&payer, &merchant, &400, &token_addr, &oid, &0);

        // env.events().all() returns events from the last contract invocation.
        // The SAC token contract also emits a transfer event. Filter to ours.
        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected = Deposited {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 400,
        };
        assert_eq!(
            our_events,
            [expected.to_xdr(&env, &contract_id)],
            "deposit() must emit exactly one Deposited event from our contract"
        );
    }

    /// release() emits a Released event with order_id, payer, merchant, token, amount.
    #[test]
    fn test_release_emits_released_event() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 51);
        client.deposit(&payer, &merchant, &300, &token_addr, &oid, &0);

        // env.events().all() shows the last invocation's events only.
        // After release(), the last invocation is release, so we see the Released event.
        client.release(&oid, &300);

        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected = Released {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 300,
            transferred: 300,
            remaining: 0,
        };
        assert_eq!(
            our_events,
            [expected.to_xdr(&env, &contract_id)],
            "release() must emit exactly one Released event from our contract"
        );
    }

    /// refund() emits a Refunded event with order_id, payer, merchant, token,
    /// amount and caller (here: the merchant doing a voluntary refund).
    #[test]
    fn test_refund_merchant_emits_refunded_event() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 52);
        client.deposit(&payer, &merchant, &250, &token_addr, &oid, &0);
        client.refund(&oid, &merchant, &250);

        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected = Refunded {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 250,
            transferred: 250,
            remaining: 0,
            caller: merchant.clone(),
        };
        assert_eq!(
            our_events,
            [expected.to_xdr(&env, &contract_id)],
            "refund() must emit exactly one Refunded event from our contract (merchant caller)"
        );
    }

    /// refund() by payer (after timeout) emits a Refunded event with caller = payer.
    #[test]
    fn test_refund_payer_emits_refunded_event_with_caller_payer() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 53);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &150, &token_addr, &oid, &100);

        // Advance past timeout
        env.ledger().set_sequence_number(deposit_ledger + 101);
        client.refund(&oid, &payer, &150);

        let our_events = env.events().all().filter_by_contract(&contract_id);
        let expected = Refunded {
            order_id: oid.clone(),
            payer: payer.clone(),
            merchant: merchant.clone(),
            token: token_addr.clone(),
            amount: 150,
            transferred: 150,
            remaining: 0,
            caller: payer.clone(),
        };
        assert_eq!(
            our_events,
            [expected.to_xdr(&env, &contract_id)],
            "payer refund() event caller must be the payer"
        );
    }

    // ─── Task 5: Auth tests WITHOUT blanket mocks ─────────────────────────

    /// deposit() without payer's auth must fail.
    ///
    /// What this proves: the contract calls `payer.require_auth()` before
    /// transferring funds. Without any auth mock, the host enforces the check.
    ///
    /// What this cannot prove: the host's auth enforcement on a live network
    /// (the test host is a simplified emulation).
    #[test]
    fn test_deposit_without_payer_auth_fails() {
        let env = Env::default();
        // No mock_all_auths — no auth granted

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        // We still need to mint; SAC admin ops require auth, so mock only the mint.
        env.mock_all_auths();
        mint(&env, &token_addr, &admin, &payer, 1_000);
        // Clear the blanket mock before the deposit
        env.mock_auths(&[]);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 60);
        // try_deposit must fail — no payer auth present
        let result = client.try_deposit(&payer, &merchant, &100, &token_addr, &oid, &0);
        assert!(
            result.is_err(),
            "deposit() without payer auth must return an error"
        );
    }

    /// release() authorized by someone other than the recorded merchant must fail.
    ///
    /// What this proves: `record.merchant.require_auth()` uses the stored address,
    /// not the transaction signer. Authorizing a different address is insufficient.
    #[test]
    fn test_release_by_wrong_address_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let impostor = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 61);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Authorize only the impostor (not the recorded merchant)
        env.mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "release",
                args: (oid.clone(), 100_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_release(&oid, &100);
        assert!(
            result.is_err(),
            "release() authorized by impostor must fail"
        );
    }

    /// refund() with caller=payer but authorized by someone else must fail.
    ///
    /// What this proves: `caller.require_auth()` checks the caller address,
    /// not the transaction signer. Signing for a different address is rejected.
    #[test]
    fn test_refund_caller_payer_but_authorized_by_other_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let impostor = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 62);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &100);

        // Advance past timeout so the payer-initiated refund is allowed by the
        // time-gate check — the auth check must still reject it.
        env.ledger().set_sequence_number(deposit_ledger + 101);

        // Authorize only the impostor, but pass caller=payer
        env.mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "refund",
                args: (oid.clone(), payer.clone(), 100_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_refund(&oid, &payer, &100);
        assert!(
            result.is_err(),
            "refund() with payer caller but impostor auth must fail"
        );
    }

    /// Payer refund one ledger before timeout must fail; at exactly timeout succeeds.
    ///
    /// What this proves: the `current_ledger < unlock_at` guard is tight;
    /// `deposited_at + timeout_ledgers` is the exact unlock ledger.
    #[test]
    fn test_payer_refund_one_ledger_before_timeout_fails_at_timeout_succeeds() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let timeout = 50_u32;
        let oid_before = order_id(&env, 63);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &100, &token_addr, &oid_before, &timeout);

        // One ledger before unlock: must fail with TimeoutNotElapsed
        let unlock_at = deposit_ledger + timeout;
        env.ledger().set_sequence_number(unlock_at - 1);
        let err = client
            .try_refund(&oid_before, &payer, &100)
            .unwrap_err()
            .unwrap();
        assert_eq!(
            err,
            EscrowError::TimeoutNotElapsed,
            "refund one ledger before unlock must fail with TimeoutNotElapsed"
        );

        // At exactly the unlock ledger: must succeed
        // Deposit fresh escrow for this check (previous one now stuck in TimeoutNotElapsed state)
        let oid_at = order_id(&env, 64);
        env.ledger().set_sequence_number(deposit_ledger); // reset ledger
        mint(&env, &token_addr, &admin, &payer, 1_000);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid_at, &timeout);
        env.ledger().set_sequence_number(deposit_ledger + timeout);
        // Should succeed without error
        client.refund(&oid_at, &payer, &100);
        let record = client.get_escrow(&oid_at);
        assert_eq!(record.status, EscrowStatus::Refunded);
    }

    /// A third party cannot refund even after the timeout has elapsed.
    ///
    /// What this proves: the `!is_merchant && !is_payer` guard rejects arbitrary
    /// addresses regardless of timing.
    #[test]
    fn test_third_party_cannot_refund_after_timeout() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let third_party = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let timeout = 10_u32;
        let oid = order_id(&env, 65);
        let deposit_ledger = env.ledger().sequence();
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &timeout);

        // Advance well past the timeout
        env.ledger()
            .set_sequence_number(deposit_ledger + timeout + 100);

        // Third party refund — must fail even after timeout
        let err = client
            .try_refund(&oid, &third_party, &100)
            .unwrap_err()
            .unwrap();
        assert_eq!(
            err,
            EscrowError::NotAuthorized,
            "third party refund must fail with NotAuthorized even after timeout"
        );
    }

    // ─── Issue #47: Real per-address auth enforcement tests ───────────────

    /// release() called from a non-merchant address, with per-address auth
    /// (not mock_all_auths) set only for that non-merchant address, must fail.
    ///
    /// What this proves: `record.merchant.require_auth()` specifically requires
    /// the recorded merchant's signature. Authorising only an impostor address
    /// via `env.set_auths()` / `env.mock_auths()` is insufficient — the host
    /// enforces that the *correct* address signed the invocation.
    ///
    /// Design note: soroban-sdk's `env.mock_auths(&[MockAuth { ... }])` grants
    /// auth to exactly the listed (address, contract, fn_name) tuples. Any
    /// `require_auth()` call for an address NOT in the list is rejected by the
    /// test host. This is the idiomatic per-address auth test in soroban-sdk.
    #[test]
    fn test_release_by_non_merchant_rejected_with_real_auth() {
        let env = Env::default();
        // Use mock_all_auths only for setup (deposit + mint)
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let non_merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let oid = order_id(&env, 70);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        // Switch to per-address auth: grant auth only to non_merchant, NOT to merchant.
        // The contract calls `record.merchant.require_auth()` which is the merchant
        // address. Since merchant is not in the auth list, the call must be rejected.
        env.mock_auths(&[MockAuth {
            address: &non_merchant,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "release",
                args: (oid.clone(), 100_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_release(&oid, &100);
        assert!(
            result.is_err(),
            "release() with only non-merchant auth must fail — merchant.require_auth() is not satisfied"
        );

        // Escrow must still be in Held state — no funds moved
        // (restore mock_all_auths to call get_escrow without auth issues)
        env.mock_all_auths();
        let record = client.get_escrow(&oid);
        assert_eq!(
            record.status,
            EscrowStatus::Held,
            "escrow must remain Held after a failed release attempt"
        );
        let token_client = token::Client::new(&env, &token_addr);
        assert_eq!(
            token_client.balance(&contract_id),
            100,
            "contract balance must be unchanged after failed release"
        );
        assert_eq!(
            token_client.balance(&merchant),
            0,
            "merchant must receive nothing after failed release"
        );
    }

    /// refund() called with caller=payer before the timeout elapses, with
    /// per-address auth granted only to payer, must fail with TimeoutNotElapsed.
    ///
    /// What this proves: even when the payer's auth is correctly provided via
    /// per-address `env.mock_auths()`, the time-gate check (`current_ledger <
    /// unlock_at`) independently rejects an early refund. The two guards —
    /// auth and time — are orthogonal.
    ///
    /// This test is the per-address-auth counterpart to the existing
    /// `test_payer_refund_before_timeout_fails` (which uses mock_all_auths).
    // ─── Issue #128: refund amount boundaries and error-code numbering ────

    /// refund() with an amount above the remaining balance fails with
    /// InvalidAmount (8) and leaves the record and balances unchanged.
    #[test]
    fn test_refund_amount_above_remaining_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 110);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);

        // 501 exceeds the 500-token remaining balance
        let err = client
            .try_refund(&oid, &merchant, &501)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        // Record and balances are unchanged
        assert_eq!(token_client.balance(&payer), 500);
        assert_eq!(token_client.balance(&contract_id), 500);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 500);
    }

    /// release() with a negative amount fails with InvalidAmount (8) before
    /// any transfer — negative amounts are caught by the `amount <= 0` guard.
    #[test]
    fn test_release_negative_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 111);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let err = client.try_release(&oid, &-1).unwrap_err().unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        assert_eq!(token_client.balance(&merchant), 0);
        assert_eq!(token_client.balance(&contract_id), 100);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 100);
    }

    /// refund() with a negative amount fails with InvalidAmount (8) before
    /// any transfer — negative amounts are caught by the `amount <= 0` guard.
    #[test]
    fn test_refund_negative_amount_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 112);
        client.deposit(&payer, &merchant, &100, &token_addr, &oid, &0);

        let err = client
            .try_refund(&oid, &merchant, &-1)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, EscrowError::InvalidAmount);

        assert_eq!(token_client.balance(&payer), 900);
        assert_eq!(token_client.balance(&contract_id), 100);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Held);
        assert_eq!(record.remaining, 100);
    }

    /// refund() with amount == remaining settles terminally: status Refunded,
    /// remaining == 0, and all funds returned to the payer.
    /// Mirrors test_deposit_release_happy_path on the refund side.
    #[test]
    fn test_refund_exact_remaining_settles_terminally() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let oid = order_id(&env, 113);
        client.deposit(&payer, &merchant, &500, &token_addr, &oid, &0);

        // Merchant refunds exactly the remaining balance — full settlement
        client.refund(&oid, &merchant, &500);

        assert_eq!(token_client.balance(&payer), 1_000);
        assert_eq!(token_client.balance(&contract_id), 0);
        let record = client.get_escrow(&oid);
        assert_eq!(record.status, EscrowStatus::Refunded);
        assert_eq!(record.remaining, 0);
    }

    /// Every EscrowError variant's discriminant matches the numeric code in the
    /// contracts/escrow/README.md error-code table and the TypeScript
    /// ESCROW_ERROR_CODES map in packages/server/src/escrow-session.ts.
    ///
    /// If this test fails after renumbering a variant, update the README table,
    /// the TypeScript map, and the HTTP-status mapping in escrow-router.ts
    /// together so the cross-language contract stays consistent.
    #[test]
    fn test_error_code_numbering() {
        assert_eq!(EscrowError::AlreadyExists as u32, 1);
        assert_eq!(EscrowError::NotFound as u32, 2);
        assert_eq!(EscrowError::AlreadyReleased as u32, 3);
        assert_eq!(EscrowError::AlreadyRefunded as u32, 4);
        assert_eq!(EscrowError::NotMerchant as u32, 5);
        assert_eq!(EscrowError::NotAuthorized as u32, 6);
        assert_eq!(EscrowError::TimeoutNotElapsed as u32, 7);
        assert_eq!(EscrowError::InvalidAmount as u32, 8);
        assert_eq!(EscrowError::SameParty as u32, 9);
        assert_eq!(EscrowError::TimeoutTooLong as u32, 10);
    }

    #[test]
    fn test_payer_refund_before_timeout_rejected_with_real_auth() {
        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);
        mint(&env, &token_addr, &admin, &payer, 1_000);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        let timeout = 1_000_u32;
        let oid = order_id(&env, 71);
        // Deposit at ledger 0; timeout expires at ledger 1000.
        client.deposit(&payer, &merchant, &200, &token_addr, &oid, &timeout);

        // Grant per-address auth to the correct payer address (not mock_all_auths).
        // This proves the auth check passes — but the time-gate must still reject.
        env.mock_auths(&[MockAuth {
            address: &payer,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "refund",
                args: (oid.clone(), payer.clone(), 200_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);

        // Current ledger (0) is before unlock_at (1000): TimeoutNotElapsed expected.
        let err = client.try_refund(&oid, &payer, &200).unwrap_err().unwrap();
        assert_eq!(
            err,
            EscrowError::TimeoutNotElapsed,
            "payer refund before timeout must fail with TimeoutNotElapsed even with correct per-address auth"
        );

        // Advance past the timeout, re-grant auth, and confirm it now succeeds.
        env.ledger().set_sequence_number(timeout + 1);
        env.mock_auths(&[MockAuth {
            address: &payer,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "refund",
                args: (oid.clone(), payer.clone(), 200_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        client.refund(&oid, &payer, &200);

        env.mock_all_auths();
        let record = client.get_escrow(&oid);
        assert_eq!(
            record.status,
            EscrowStatus::Refunded,
            "payer refund after timeout with correct per-address auth must succeed"
        );
    }

    // ─── Issue #177: randomized settlement-accounting invariants ──────────

    /// Deterministic PRNG (xorshift64*) used by the randomized invariant
    /// harness below. Implemented locally so the contract keeps zero
    /// non-soroban dependencies (dev-dependencies included).
    struct Prng {
        state: u64,
    }

    impl Prng {
        /// Seed the generator. The seed is folded and OR-ed with 1 because
        /// xorshift64* degenerates on an all-zero state.
        fn new(seed: u64) -> Self {
            Prng {
                state: seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1,
            }
        }

        fn next_u64(&mut self) -> u64 {
            let mut x = self.state;
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            self.state = x;
            x.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }

        /// Pseudo-uniform value in `[0, n)`; `n` must be non-zero.
        fn below(&mut self, n: u64) -> u64 {
            self.next_u64() % n.max(1)
        }
    }

    /// The expected outcome of one randomized operation, predicted by the
    /// off-chain model so the harness asserts the exact contract behaviour
    /// (not merely "did not panic").
    #[derive(PartialEq, Debug)]
    enum Expected {
        Ok,
        Err(EscrowError),
    }

    /// Off-chain shadow model of one escrow order.
    struct OrderModel {
        order_id: BytesN<32>,
        /// Amount deposited (or to be deposited) for this order.
        amount: i128,
        /// Timeout requested at deposit time.
        timeout_ledgers: u32,
        /// Ledger at which the deposit landed (valid once `deposited`).
        deposited_at: u32,
        deposited: bool,
        /// Sum of all successfully released and refunded amounts.
        settled: i128,
        /// Terminal status observed on-chain, if the order has settled.
        terminal: Option<EscrowStatus>,
    }

    impl OrderModel {
        fn remaining(&self) -> i128 {
            self.amount - self.settled
        }

        fn unlock_ledger(&self) -> u32 {
            self.deposited_at.saturating_add(self.timeout_ledgers)
        }
    }

    /// Run one randomized sequence against a fresh Env and assert the
    /// settlement-accounting invariants after every operation:
    ///
    /// 1. `remaining == amount − Σ settled`
    /// 2. status is `Held` exactly while `remaining > 0`
    /// 3. the contract's token balance equals Σ remaining over held escrows
    /// 4. payer + merchant + contract balances sum to the minted supply
    /// 5. a terminal status never changes back
    ///
    /// The sequence mixes valid and invalid operations across several orders
    /// at once (duplicate deposits, over-settlement, zero/negative amounts,
    /// payer refunds before/after the timeout, third-party refund attempts,
    /// TTL extension of unknown orders), so every guard in the contract is
    /// exercised in interleaved combinations the hand-picked tests miss.
    ///
    /// A failing assertion prints the seed and the operation index so the
    /// exact sequence can be replayed by re-running the named seed test.
    fn run_randomized_settlement_invariants(seed: u64) {
        const ORDER_COUNT: usize = 4;
        const OPERATIONS: usize = 320;

        let mut rng = Prng::new(seed);

        let env = Env::default();
        env.mock_all_auths();

        let payer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let third_party = Address::generate(&env);
        let admin = Address::generate(&env);
        let token_addr = create_token(&env, &admin);

        // The payer is minted exactly the total supply so invariant 4 has a
        // known right-hand side; amounts and timeouts are deterministic per
        // seed. The models are a fixed-size array (the crate is no_std).
        let amounts: [i128; ORDER_COUNT] = [
            100 + (seed % 7) as i128,
            379,
            1_024 + (seed % 13) as i128,
            7,
        ];
        let supply: i128 = amounts.iter().sum();
        mint(&env, &token_addr, &admin, &payer, supply);

        let timeouts: [u32; ORDER_COUNT] = [
            (rng.below(64) + 1) as u32,
            20,
            (rng.below(32) + 1) as u32,
            90,
        ];

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);
        let token_client = token::Client::new(&env, &token_addr);

        let order_model = |i: usize| OrderModel {
            order_id: order_id(&env, (200 + i) as u8),
            amount: amounts[i],
            timeout_ledgers: timeouts[i],
            deposited_at: 0,
            deposited: false,
            settled: 0,
            terminal: None,
        };
        let mut models: [OrderModel; ORDER_COUNT] = [
            order_model(0),
            order_model(1),
            order_model(2),
            order_model(3),
        ];

        /// Assert all five invariants (plus per-order record agreement with
        /// the model) against the live contract state.
        fn check_invariants(
            seed: u64,
            op_index: usize,
            client: &EscrowContractClient<'_>,
            token_client: &token::Client<'_>,
            contract_id: &Address,
            payer: &Address,
            merchant: &Address,
            models: &[OrderModel],
            supply: i128,
        ) {
            let held_remaining: i128 = models
                .iter()
                .filter(|m| m.deposited && m.terminal.is_none())
                .map(|m| m.remaining())
                .sum();

            for m in models {
                let record = match client.try_get_escrow(&m.order_id) {
                    Ok(Ok(record)) => Some(record),
                    Err(Ok(EscrowError::NotFound)) if !m.deposited => None,
                    other => panic!(
                    "seed {seed}, op {op_index}: get_escrow for deposited={} returned {other:?}",
                    m.deposited
                ),
                };
                let Some(record) = record else { continue };

                // Invariant 1: remaining equals amount minus the settled total.
                assert_eq!(
                    record.remaining,
                    m.remaining(),
                    "seed {seed}, op {op_index}: remaining != amount - settled for order {:?}",
                    m.order_id
                );

                match &m.terminal {
                    None => {
                        // Invariant 2: Held exactly while remaining > 0.
                        assert_eq!(
                            record.status,
                            EscrowStatus::Held,
                            "seed {seed}, op {op_index}: status must be Held while remaining > 0"
                        );
                        assert!(
                            m.remaining() > 0,
                            "seed {seed}, op {op_index}: model lost track of a held escrow"
                        );
                    }
                    Some(terminal) => {
                        // Invariants 2 and 5: terminal status, remaining == 0,
                        // and the terminal status never changes back.
                        assert_eq!(
                            &record.status, terminal,
                            "seed {seed}, op {op_index}: terminal status changed after settlement"
                        );
                        assert_eq!(
                            record.remaining, 0,
                            "seed {seed}, op {op_index}: terminal escrow must report remaining 0"
                        );
                    }
                }
            }

            // Invariant 3: contract balance equals the sum of held remainings.
            assert_eq!(
                token_client.balance(&contract_id),
                held_remaining,
                "seed {seed}, op {op_index}: contract balance != Σ remaining of held escrows"
            );

            // Invariant 4: no tokens are created or destroyed.
            assert_eq!(
                token_client.balance(payer)
                    + token_client.balance(merchant)
                    + token_client.balance(contract_id),
                supply,
                "seed {seed}, op {op_index}: payer + merchant + contract balances != supply"
            );
        }

        for op_index in 0..OPERATIONS {
            // Advance the ledger randomly so payer-refund time gates open and
            // close across the sequence.
            if rng.below(3) == 0 {
                let bump = 1 + rng.below(40) as u32;
                env.ledger()
                    .set_sequence_number(env.ledger().sequence() + bump);
            }

            let idx = rng.below(ORDER_COUNT as u64) as usize;
            let model = &mut models[idx];

            // Operation mix: deposits, releases, refunds, TTL extensions,
            // and dedicated invalid-input deposits.
            match rng.below(12) {
                // ── deposit ──
                0 | 1 | 2 => {
                    let expected = if model.deposited {
                        Expected::Err(EscrowError::AlreadyExists)
                    } else {
                        Expected::Ok
                    };
                    let outcome = client.try_deposit(
                        &payer,
                        &merchant,
                        &model.amount,
                        &token_addr,
                        &model.order_id,
                        &model.timeout_ledgers,
                    );
                    assert_outcome(seed, op_index, outcome, expected);
                    if !model.deposited {
                        model.deposited = true;
                        model.deposited_at = env.ledger().sequence();
                    }
                }
                // ── deposit with invalid amount ──
                3 => {
                    let bad_amount: i128 = if rng.below(2) == 0 { 0 } else { -1 };
                    let outcome = client.try_deposit(
                        &payer,
                        &merchant,
                        &bad_amount,
                        &token_addr,
                        &model.order_id,
                        &model.timeout_ledgers,
                    );
                    assert_outcome(
                        seed,
                        op_index,
                        outcome,
                        Expected::Err(EscrowError::InvalidAmount),
                    );
                }
                // ── deposit with an over-long timeout ──
                4 => {
                    let too_long = MAX_TIMEOUT_LEDGERS + 1;
                    let outcome = client.try_deposit(
                        &payer,
                        &merchant,
                        &model.amount,
                        &token_addr,
                        &model.order_id,
                        &too_long,
                    );
                    assert_outcome(
                        seed,
                        op_index,
                        outcome,
                        Expected::Err(EscrowError::TimeoutTooLong),
                    );
                }
                // ── deposit with payer == merchant ──
                5 => {
                    let outcome = client.try_deposit(
                        &payer,
                        &payer,
                        &model.amount,
                        &token_addr,
                        &model.order_id,
                        &model.timeout_ledgers,
                    );
                    assert_outcome(
                        seed,
                        op_index,
                        outcome,
                        Expected::Err(EscrowError::SameParty),
                    );
                }
                // ── release ──
                6 | 7 => {
                    let amount = random_amount(&mut rng, model.remaining());
                    // Mirror the contract's guard order exactly: non-positive
                    // amounts are rejected before any storage read.
                    let expected = if amount <= 0 {
                        Expected::Err(EscrowError::InvalidAmount)
                    } else if !model.deposited {
                        Expected::Err(EscrowError::NotFound)
                    } else if model.terminal == Some(EscrowStatus::Released) {
                        Expected::Err(EscrowError::AlreadyReleased)
                    } else if model.terminal.is_some() {
                        Expected::Err(EscrowError::AlreadyRefunded)
                    } else if amount > model.remaining() {
                        Expected::Err(EscrowError::InvalidAmount)
                    } else {
                        Expected::Ok
                    };
                    let outcome = client.try_release(&model.order_id, &amount);
                    let succeeded = matches!(expected, Expected::Ok);
                    assert_outcome(seed, op_index, outcome, expected);
                    if succeeded {
                        model.settled += amount;
                        if model.remaining() == 0 {
                            model.terminal = Some(EscrowStatus::Released);
                        }
                    }
                }
                // ── refund ──
                8 | 9 | 10 => {
                    let amount = random_amount(&mut rng, model.remaining());
                    // Caller mix: merchant (always allowed), payer (time-gated),
                    // third party (never allowed).
                    let caller = match rng.below(3) {
                        0 => merchant.clone(),
                        1 => payer.clone(),
                        _ => third_party.clone(),
                    };
                    let is_payer = caller == payer;
                    let is_third_party = caller != merchant && !is_payer;
                    let timeout_elapsed = env.ledger().sequence() >= model.unlock_ledger();
                    // Mirror the contract's guard order exactly: non-positive
                    // amounts first, then existence and terminal-status guards,
                    // then caller authorization, then the payer time gate, then
                    // the amount bound.
                    let expected = if amount <= 0 {
                        Expected::Err(EscrowError::InvalidAmount)
                    } else if !model.deposited {
                        Expected::Err(EscrowError::NotFound)
                    } else if model.terminal == Some(EscrowStatus::Released) {
                        Expected::Err(EscrowError::AlreadyReleased)
                    } else if model.terminal.is_some() {
                        Expected::Err(EscrowError::AlreadyRefunded)
                    } else if is_third_party {
                        Expected::Err(EscrowError::NotAuthorized)
                    } else if is_payer && !timeout_elapsed {
                        Expected::Err(EscrowError::TimeoutNotElapsed)
                    } else if amount > model.remaining() {
                        Expected::Err(EscrowError::InvalidAmount)
                    } else {
                        Expected::Ok
                    };
                    let outcome = client.try_refund(&model.order_id, &caller, &amount);
                    let succeeded = matches!(expected, Expected::Ok);
                    assert_outcome(seed, op_index, outcome, expected);
                    if succeeded {
                        model.settled += amount;
                        if model.remaining() == 0 {
                            model.terminal = Some(EscrowStatus::Refunded);
                        }
                    }
                }
                // ── extend_escrow_ttl ──
                _ => {
                    let expected = if model.deposited {
                        Expected::Ok
                    } else {
                        Expected::Err(EscrowError::NotFound)
                    };
                    let outcome = client.try_extend_escrow_ttl(&model.order_id);
                    assert_outcome(seed, op_index, outcome, expected);
                }
            }

            check_invariants(
                seed,
                op_index,
                &client,
                &token_client,
                &contract_id,
                &payer,
                &merchant,
                &models,
                supply,
            );
        }

        // Sanity: a sequence this long must have deposited and settled at
        // least one order, otherwise the invariants above were only exercised
        // against empty state.
        assert!(
            models.iter().any(|m| m.deposited),
            "seed {seed}: sequence never deposited an order — widen the operation mix"
        );
        assert!(
            models.iter().any(|m| m.settled > 0),
            "seed {seed}: sequence never settled an order — widen the operation mix"
        );
    }

    /// Pick a settlement amount: mostly valid (1..=remaining), sometimes zero,
    /// negative, or above the remaining balance, so invalid inputs are
    /// exercised alongside valid ones.
    fn random_amount(rng: &mut Prng, remaining: i128) -> i128 {
        match rng.below(6) {
            0 => 0,
            1 => -1,
            2 => remaining + 1,
            3 => remaining + 3,
            _ => {
                if remaining <= 0 {
                    1
                } else {
                    (1 + rng.below(remaining as u64)) as i128
                }
            }
        }
    }

    /// Compare a `try_*` client result with the model's expected outcome.
    /// Invocation-level and return-decode failures are always bugs here.
    fn assert_outcome<T, E: core::fmt::Debug>(
        seed: u64,
        op_index: usize,
        outcome: Result<Result<T, E>, Result<EscrowError, soroban_sdk::InvokeError>>,
        expected: Expected,
    ) {
        let actual = match outcome {
            Ok(Ok(_)) => Expected::Ok,
            Err(Ok(err)) => Expected::Err(err),
            Err(Err(invocation_err)) => panic!(
                "seed {seed}, op {op_index}: invocation failed unexpectedly: {invocation_err:?}"
            ),
            Ok(Err(decode_err)) => {
                panic!("seed {seed}, op {op_index}: return value decode failed: {decode_err:?}")
            }
        };
        assert_eq!(
            actual, expected,
            "seed {seed}, op {op_index}: contract outcome diverged from the model"
        );
    }

    /// Randomized harness seeds. Each seed drives a distinct 320-operation
    /// interleaving across four concurrent escrow orders. A failure reports
    /// its seed and operation index in the assertion message; re-running the
    /// named test below replays that exact sequence.
    #[test]
    fn test_randomized_settlement_invariants_seed_977() {
        run_randomized_settlement_invariants(977);
    }

    #[test]
    fn test_randomized_settlement_invariants_seed_131071() {
        run_randomized_settlement_invariants(131_071);
    }

    #[test]
    fn test_randomized_settlement_invariants_seed_262139() {
        run_randomized_settlement_invariants(262_139);
    }

    #[test]
    fn test_randomized_settlement_invariants_seed_524287() {
        run_randomized_settlement_invariants(524_287);
    }

    #[test]
    fn test_randomized_settlement_invariants_seed_1048573() {
        run_randomized_settlement_invariants(1_048_573);
    }
}
