# Meridian Terminal

A keyboard-driven market terminal for personal use: type a security and a function code, press Enter. Black screen, amber text, four panels.

![commands run, worldwide](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fuhnvmozjjjgpgaltsbwz.supabase.co%2Frest%2Fv1%2Frpc%2Fmeridian_stats%3Fapikey%3Dsb_publishable_0GmClbONuhRyEoH588ArXQ__IxXW3YS&query=%24.commands&label=commands%20run&color=ffa028) ![installs](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fuhnvmozjjjgpgaltsbwz.supabase.co%2Frest%2Fv1%2Frpc%2Fmeridian_stats%3Fapikey%3Dsb_publishable_0GmClbONuhRyEoH588ArXQ__IxXW3YS&query=%24.installs&label=installs&color=ffa028)

**Website:** https://hansenvalueinvesting.github.io/meridian-terminal/

It uses free public data only, so quotes are delayed unless you add your own free Finnhub key (crypto is real time without one). It is a personal project, not affiliated with or endorsed by Bloomberg or any data provider, and nothing in it is investment advice.

## Install

You need a Mac and [Node.js](https://nodejs.org) 20 or newer. Everything runs on your own machine.

**Get Meridian Terminal**

    git clone https://github.com/hansenvalueinvesting/meridian-terminal.git
    cd meridian-terminal
    npm install

**Start it**

    npm start

**Update later**

    npm run update

Your settings and watchlist are kept in a separate folder and are never touched. Meridian Terminal checks for a newer version when it starts and tells you in the status bar; `UPDATE` inside the app shows the two version numbers.

### Command list

Run these in the `meridian-terminal` folder.

| Command | What it does |
|---|---|
| `npm install` | Install Meridian Terminal, once, after downloading it |
| `npm start` | Start Meridian Terminal |
| `npm run update` | Update to the latest version. Quit and start Meridian Terminal again afterwards |
| `npm run package` | Build a double-clickable `Meridian.app` in `dist/` |
| `node server.js 7780` | Serve Meridian Terminal to browsers instead (phones, other computers) |
| `npm start -- --no-stats` | Start without adding to the global count of commands run |
| `npm test` | Check every data feed |

## Functions

| Type | What you get |
|---|---|
| `AAPL` | Description: price, valuation, returns, company details |
| `AAPL GP 5Y` | Price chart (1D 5D 1M 3M 6M YTD 1Y 5Y MAX; `CANDLE`, `LINE`, `MA`) |
| `GIP`, `HP` | Intraday chart, historical price table |
| `FA` | Financial statements and ratios: up to 20 years, a trailing-twelve-month column, quarterly view |
| `DVD` | Dividend history: payments, yearly totals, growth, payout, splits |
| `DCF`, `DCF G 8 R 9 TG 2.5` | Discounted cash flow: value per share from your growth and discount rates, the growth today's price implies, and a sensitivity table |
| `RV` | Peers: the largest companies in the same industry, side by side, with medians |
| `CF`, `CN` | SEC filings, company news |
| `WEI`, `FXC`, `GLCO` | World indices, currencies with cross rates, commodities |
| `W`, `W + NVDA`, `W - NVDA` | Watchlist |
| `COMP AAPL MSFT SPX 5Y` | Compare returns |
| `KDIFF`, `KDIFF 7` | What changed since last year's 10-K: new, reworded and dropped paragraphs in Business, Risk Factors, Legal, MD&A and Market Risk |
| `INS` | Insider trades from SEC Form 4: buys, sells, price, shares held after, pre-arranged plans |
| `HDS` | Holders of 5% or more, from Schedule 13D and 13G filings |
| `FUND BERKSHIRE HATHAWAY` | A fund manager's quarterly 13F portfolio, with the change since the quarter before |
| `EQS ROE>20 NM>15 REVG>10` | Screen about 5,000 US companies on size, growth, margins, returns, debt and price ratios (`SORT`, `SIC`) |
| `GC`, `ECO`, `ECST UNRATE` | Treasury curve, US indicators, any FRED series |
| `WECO`, `WECO DEU` | World economies: GDP, growth, inflation, unemployment, current account for 24 countries and regions, with 30 years of history each |
| `ECAL` | Calendar of upcoming US economic releases (needs a free FRED key) |
| `TOP`, `NI <words>` | Top news, news search |
| `SECF <name>`, `SET`, `UPDATE`, `HELP` | Find a company, settings, update, function list |
| `SET KEY FINNHUB <key>`, `SET KEY FRED <key>` | Optional free keys: real-time US stock quotes, release calendar |

Securities: `AAPL US EQUITY`, `SPX INDEX`, `EURUSD CURNCY`, `CL1 COMDTY`, or a foreign listing with its exchange suffix (`VOD.L`).

Keys: Esc = back · a number + Enter picks a numbered option · Cmd+1…4 switches panel · Cmd+G shows all four.

## What Meridian Terminal sends

One thing: how many commands were run, as a number added to a shared total, and a single count the first time it starts on a computer. No tickers, no watchlist, no names, no install id, no version.

Turn it off with `SET STATS OFF` inside the app, by starting with `npm start -- --no-stats`, or by setting `MERIDIAN_NO_STATS=1`.

## Data sources and limits

- Prices: Yahoo Finance chart feed. Delayed and unofficial; it can change or stop without notice.
- Fundamentals and filings: SEC EDGAR. Covers US GAAP filers and foreign filers that report under IFRS (shown in their own currency, per ordinary share, annual only). Per-share figures of US GAAP filers are adjusted for later stock splits; everything else is as reported.
- Screening and peers: SEC EDGAR "frames" (one figure for every filer), latest fiscal year, US GAAP filers with a ticker. Price ratios use the delayed quote and are worked out only for the companies shown or, when you filter on them, the 200 largest matches.
- Macro and rates: FRED. World figures: World Bank open data, yearly.
- Optional, with your own free keys: Finnhub for real-time US stock quotes (60 requests a minute; beyond that prices fall back to delayed), the FRED API for the release calendar. Crypto prices come in real time from Coinbase's public feed, no key needed. Keys stay in your settings folder and go only to the service they belong to.
- News: Google News RSS.

Settings and cached filings are kept in `~/Library/Application Support/Meridian`.

## More

### Web mode (phones, other computers)

    node server.js 7780

serves the same terminal to browsers, with a phone layout. The first start writes an access key to `~/Library/Application Support/Meridian/server-key`; open `http://<host>:7780/?k=<key>` once per device. Keep it on a private network.

## Licence

MIT. See [LICENSE](LICENSE).
