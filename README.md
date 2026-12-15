# Onshare

Compare **tokenized stocks and RWAs** side by side: price, **premium/discount vs. the real stock**, liquidity and token rights, and swap on the best route. Built for the **Coingecko API × Solana hackathon (Trading track)**.

> **Track fit:** *Tokenized-asset premium tracker* + execution on Solana. The focus is **numbers that are right and risk that is visible**: no premium is shown unless the token price comes from a fresh pool, and every Solana token is audited on-chain and test-bought before it can be swapped.

| | |
|---|---|
| **Live app** | `[https://mediumblue-dog-387714.hostingersite.com/](https://mediumblue-dog-387714.hostingersite.com/)` |
| **Demo video (≤ 3 min)** | `[https://youtu.be/0ckJB5H1kEE](https://youtu.be/0ckJB5H1kEE)` |

![Market: premium vs. stock](docs/screenshot-1.png)
![Premium history at the NYSE close](docs/screenshot-2.png)
![Swap with route comparison and price guard](docs/screenshot-3.png)

---

## Installation

Onshare needs **PHP 8.1+ with the `curl` extension**. To run the full project, PHP is needed (static servers such as Live Server cannot run it). No build step, database or Node is required.

### Windows (XAMPP)

1. Install [XAMPP](https://www.apachefriends.org) with PHP 8.1 or newer.
2. Clone or unzip this repository into `C:\xampp\htdocs\onshare`.
3. Create `php/pricescall.config.php` (not included in the repository, because it holds your keys):

   ```php
   <?php return [
       'cg_plan' => 'pro',   // 'demo' for a free Demo key
       'keys'    => ['coingecko' => 'YOUR_KEY', 'helius' => 'YOUR_HELIUS_KEY'],
   ];
   ```
4. Replace the placeholders with your own keys. XAMPP does not read `.env`.
5. Start **Apache** in the XAMPP Control Panel.
6. Open <http://localhost/onshare/>.

### macOS / Linux (PHP built-in server)

```bash
git clone <this-repo> onshare && cd onshare
cp .env.example .env     # put your Coingecko key in CG_API_KEY
./run.sh                 # http://localhost:8000
```

### Quick preview with Live Server (no PHP to install)

Open the project folder in VS Code and start the **Live Server** extension on port 5500. The front end runs locally and calls our hosted PHP API (set in `js/core/dev-config.js`), so no Coingecko key is needed. This mode depends on our server being online and does not run the PHP code in this repository; use XAMPP or `run.sh` for that. The optional synced Portfolio may not work in this mode.

### Solana RPC (Helius)

`php/solana-rpc.php` keeps the Helius key on the server. Set `HELIUS_API_KEY` in `.env` (`run.sh`) or `keys` → `helius` in `php/pricescall.config.php` (XAMPP, hosting). Without it, the app tries public Solana RPCs, which may refuse browser requests.

### Check that it works

Open `php/pricescall.php` under your local address (for XAMPP, <http://localhost/onshare/php/pricescall.php>). It should return JSON, not PHP source code.

### Configuration

| What | Where |
|---|---|
| Coingecko key | `CG_API_KEY` in `.env`, plus `CG_PLAN`: `pro` (default; Analyst/Lite/Pro key, host `pro-api.coingecko.com`) or `demo` (free Demo key, host `api.coingecko.com`). No key = public GeckoTerminal fallback for on-chain prices |
| Stock closes for Premium history | Stooq now requires a free API key (see below). Without it the app falls back to Yahoo Finance |
| Optional config | `php/pricescall.config.php` (see Windows step 3) |
| Different API host | edit `js/core/dev-config.js` (by default the app calls the PHP next to it) |
| Keep Solana prices warm (optional) | `php php/pricescall_warm.php loop` (cron on a server) |

**Stooq key (optional, recommended).** Open `https://stooq.com/q/d/?s=spy.us&get_apikey`, solve the captcha and copy the `apikey` value from the CSV link at the bottom. Put it in `php/pricescall.config.php`:

```php
<?php return [ 'keys' => ['coingecko' => 'YOUR_KEY', 'stooq' => 'YOUR_STOOQ_KEY'] ];
```

**Optional, synced Portfolio.** `php/pf-sync.php` / `php/pf-public.php` need MySQL. Create `php/pf-config.php` defining `DB_DSN`, `DB_USER` and `DB_PASS`; tables are created automatically. Without it, Portfolio still works and is stored in the browser. Market, Stock assets, Premium history and swaps need no database.

**Never commit** `.env`, `pricescall.config.php` or `pf-config.php` (all in `.gitignore`). Only `.env.example`, with empty values, is in the repo.

### Deploy on shared hosting (cPanel)

Shared hosting does not read `.env`, so use the config file:

1. Upload everything to `public_html` (do not upload `run.sh` or `tests/`).
2. cPanel → **MultiPHP Manager**: PHP 8.1+ (`curl` is normally on).
3. Create `pricescall.config.php` with the content below and place it in `php/` (`.htaccess` blocks direct access):

   ```php
   <?php return [
       'keys'    => ['coingecko' => 'YOUR_KEY', 'stooq' => 'YOUR_STOOQ_KEY', 'helius' => 'YOUR_HELIUS_KEY'],
       'cg_plan' => 'pro',        // 'demo' for the free Demo key
   ];
   ```
4. Optional cache warmer (cron, every minute): `php /home/USER/public_html/php/pricescall_warm.php` (not with a Demo key).

---

## How Coingecko API is used

`php/pricescall.php` is the price server: it queries sources in parallel, caches each with its own TTL and serves the browser one JSON. The API key is only ever sent as a header, never in a URL, log or response (covered by a test).

**On-chain prices (core).** `php/pricescall_multi.php` reads token price, liquidity (`total_reserve_in_usd`), 24h volume, 24h change of the deepest pool and the `coingecko_coin_id` from:

- `GET /onchain/networks/{network}/tokens/multi/{addresses}?include=top_pools` (up to 50 addresses per call with a Pro/Analyst key; 30 with Demo).

**Premium history (new).** `php/pricescall_history.php`:

- `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token={mint}`: 1-hour pool candles, used to price the token **exactly at the NYSE close**.
- Fallback for that call only: `GET api.geckoterminal.com/api/v2/networks/solana/pools/{pool}/ohlcv/hour` (same data, public, no key), used when the Coingecko call fails. The UI then says the candles came from GeckoTerminal instead of crediting CoinGecko API.

**Other endpoints.**

- `GET /simple/price`: ETH / BNB reference prices.
- `GET /simple/token_price/{platform}`: price by contract for tokens with no usable pool (shown as *no pool · price by contract*, never used for a premium).
- `GET /coins/{platform}/contract/{address}`: finds the token's Coingecko page for the CoinGecko button on each token.

**Behaviour.**

- Own rate budget per plan: `pro` up to 300 calls/min (Analyst is 500 RPM) with a 2-minute cache; `demo` 10 calls/min with a 15-minute cache.
- Fallback: no key, or a 401/403/429, pauses Coingecko for 60 s and retries on GeckoTerminal's public API, then DexScreener, then Coingecko by contract. Each item carries its real `src` and the UI labels it, so **a price is never attributed to Coingecko when another source served it**.
- A source that fails (HTTP error, timeout) is never treated as "no pool" and never produces a number.

Check it with your key:

```bash
# XAMPP: use localhost/onshare/ instead of localhost:8000/
curl -s "localhost:8000/php/pricescall_multi.php?i=solana:<MINT_FROM_tokens3.js>" | head -c 600
# expect:  "src":"coingecko"   and   "info":{... "cg_enabled":true, "cg_plan":"pro" ...}
```

**Attribution.** "Powered by CoinGecko API" appears in the sidebar and next to the data in Market and Premium history; on-chain figures are also credited to GeckoTerminal, as in the [attribution guide](https://brand.coingecko.com/resources/attribution-guide).

## How Solana is used

- **Catalog:** 621 Solana tokens (Ondo, xStocks, Backpack and others) in `js/data/tokens3.js`.
- **On-chain audit** (`js/solana/solana-verify.js`): the mint exists, is SPL or Token-2022, and its authorities and extensions are read via JSON-RPC (with RPC fallback).
- **Liquidity check:** below `minLiqUsd` a token is hidden; below `thinLiqUsd` it gets a thin-pool warning.
- **Test buy** (`js/solana/solana.js`): a US$ 50 Jupiter quote must return at least 70% of what the reference price implies, otherwise the token is not offered.
- **Swap:** Jupiter Swap API v1 (Raydium, Orca, Meteora…), signed with Phantom / Solflare / Backpack or WalletConnect.
- **No app fees, no contracts of our own:** no `platformFeeBps` / `feeAccount`; the only costs are network gas and the DEX pricing.
- **Price guard:** warns at 15% and blocks at 30% deviation from the reference.

## Swaps on other networks (BNB Chain, Ethereum, Base, Robinhood Chain)

The wallet signs a call to the **official router** (`js/swap/swap-evm.js`); no project contract and no app fee. Sources for every address are in the comments of that file.

| Network | V3 router | V2 router |
|---|---|---|
| BNB Chain | PancakeSwap Smart Router `0x13f4EA83D0bd40E75C8222255bc855a974568Dd4` | PancakeSwap V2 Router `0x10ED43C718714eb63d5aA57B78B54704E256024E` |
| Ethereum | Uniswap SwapRouter02 `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | Uniswap V2 Router02 `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D` |
| Base | Uniswap SwapRouter02 `0x2626664c2603336E57B271c5C0b26F421741e481` | Uniswap V2 Router02 `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` |
| Robinhood Chain | Uniswap SwapRouter02 `0xCaf681a66D020601342297493863E78C959E5cb2` | not configured |

- **Best price:** for the selected token and amount the app discovers the on-chain pools (V3 at every fee tier, V2 pairs, direct or through the WETH/USDC or WBNB/USDT bridge), quotes them all (V3 via QuoterV2, V2 from reserves) and executes the best output. The UI shows the chosen route and the alternatives.
- **Safety:** exact-amount `approve` (never infinite), `amountOutMinimum` from the chosen slippage, 10-minute deadline, `eth_call` simulation before sending, block above 15% price impact, balance and gas checks.
- **Robinhood Chain:** Uniswap V3 pools execute; V4 pools are quote-only.
- **Example transactions:** `<TX_LINK_SOLANA>` · `<TX_LINK_EVM>`

## Premium history

In the **Market** tab, expand any Solana token row and press **Premium history**: a panel plots the premium/discount **at the close of each NYSE session** for the last 30 sessions (median, mean, min, max, skipped days, and a per-day table). The UI is `js/market/market-compare.js`; the data comes from the endpoint below.

```
GET /php/pricescall_history.php?mint=<mint>&pool=<pool address>&sym=<TICKER>&days=30     (days: 5–40)
```

- **Token price:** Coingecko on-chain pool OHLCV, 1-hour candles (if the Coingecko API is rate-limited or down, the same candles are fetched from GeckoTerminal's public API in a separate call that never carries the Coingecko key; the response and the panel state which source served them); the candle whose hour **ends at the NYSE close** (16:00 New York, 13:00 on early-close days); its `close`.
- **Stock price:** official daily close from Stooq (needs `keys.stooq`), falling back to Yahoo Finance.
- `premium % = (pool close ÷ stock close − 1) × 100`.
- **No filling:** a day with no pool trade in that last hour is **skipped** and listed, never interpolated. Weekends and holidays never appear.
- Flags: `thin` (that hour's pool volume < US$ 1,000) and `check_split_or_dividend` (|premium| > 25%).
- **Never an error when a good result exists.** Only successes are saved to disk and kept fresh for 30 min. If Coingecko, GeckoTerminal and the stock source are all down, the panel serves the last saved result (up to 14 days old) marked as such, with its date and the reason, instead of an error. Past closes never change; only the newest sessions can be missing. After a live failure the server does not retry for 2 min (fast answers, no hammering of the APIs). With no saved copy the answer is an explicit error, never an invented series.
- **Pre-warm before judging:** `php php/pricescall_history_warm.php` fills that saved copy for the most liquid Solana tokens (or `php php/pricescall_history_warm.php NVDA TSLA AAPL`). Cron suggestion: every 30 min.
- **Timestamp convention verified live (12 Dec 2026):** the OHLCV `timestamp` is the **start** of the candle. Rebuilding each hourly candle from 1-minute candles (high, low and volume within 0.5%) matched in 44 of 44 hourly candles under the "start" hypothesis and in 0 under "end" (pool `39WocYEPr94xTaR7xpc9phndeH7cm1mBzQTkg7aHh1cZ`). The candle that ends at the NYSE close is therefore the one stamped `close − 3600`.

## How the premium is computed (and when it is *not* shown)

`premium % = (pool price ÷ stock reference price − 1) × 100`

- Only computed when the token price comes from a **fresh pool**; otherwise the app would compare the stock with itself.
- Pools below the depth threshold are labelled **thin / indicative**.
- |premium| above 25% raises a flag (split, dividend, multiplier or a skewed pool).
- A banner warns when the NY session may be closed (weekends, hours, NYSE holidays and early closes for 2026–2027).
- Nothing is estimated: with no reliable data the cell shows "—".

## Limitations and how risk is handled

- **Stock reference:** the close may be split-adjusted but not dividend-adjusted; |premium| > 25% is flagged instead of trusted.
- **Thin pools:** a pool below the depth threshold is labelled *thin / indicative*; below the minimum it is hidden.
- **No pool, no premium:** a price by contract (`/simple/token_price`) is shown as such and never used to compute a premium.
- **Market hours:** outside the NYSE session the stock price is stale, so the app shows a banner and the premium is indicative.
- **Uniswap V4 / PancakeSwap Infinity** pools are quote-only; execution uses V3/V2 routes.
- **Key expiry:** the hackathon Coingecko key ends on 31 Dec 2026. After that the app runs on the GeckoTerminal fallback (each price is labelled with its real source) unless a new key is set.
- **Stooq quota:** Stooq has an undisclosed daily limit; when it is hit, the app falls back to Yahoo Finance and says so.
- Not investment advice.

## Tests

```bash
./tests/run-all.sh
php tests/test_multi.php          # price server: plans, batches, 401/429 fallback, fallback chain, key never leaked
php tests/test_pricescall_cfg.php # host and auth header per plan
php tests/test_history.php        # close alignment (EST/EDT/early close), no filling, flags, stock-source and pool-source fallback (Coingecko 429 -> GeckoTerminal, key never sent there), saved-copy serving when every source is down, retry cooldown, 14-day limit
node tests/test_nyse.js           # NYSE holidays and early closes (2026–2027)
node tests/test_market_dom.js     # Market tab with a simulated DOM (needs `npm i jsdom`)
```

These run offline (HTTP is simulated): they prove the logic, not that the live API answers. Check that with the `curl` above.

## Built during the hackathon

This project was built entirely during the hackathon, from 1 Dec 2026 onwards (iterations v1 to v5 over about ten days). First commit: `<first commit link>`.

## Project layout

```
index.html, index-staking.html                 pages
.htaccess, .env.example, run.sh                server config / local dev server (php -S)
css/      style.css
img/      logos and network/token icons
js/       core, app, swap, routes, solana, market, wallet, vendor, data
php/      price server, multi-chain prices, history, test buy, cache warmer, optional portfolio sync
docs/     notes and screenshots
tests/    offline tests
```

Languages: English, Português, Español.

---

Price data powered by [CoinGecko API](https://www.coingecko.com/en/api). On-chain data powered by [GeckoTerminal](https://www.geckoterminal.com). Not investment advice.
