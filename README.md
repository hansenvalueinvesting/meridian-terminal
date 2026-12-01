# Meridian

A keyboard-driven market terminal for personal use: type a security and a function code, press Enter. Black screen, amber text, four panels.

It uses free public data only, so quotes are delayed. It is a personal project, not affiliated with or endorsed by Bloomberg or any data provider, and nothing in it is investment advice.

## Install

You need a Mac and [Node.js](https://nodejs.org) 20 or newer. Everything runs on your own machine.

**Get Meridian**

    git clone https://github.com/hansenvalueinvesting/meridian-terminal.git
    cd meridian-terminal
    npm install

**Start it**

    npm start

**Update later**

    npm run update

Your settings and watchlist are kept in a separate folder and are never touched. Meridian checks for a newer version when it starts and tells you in the status bar; `UPDATE` inside the app shows what changed.

### Command list

Run these in the `meridian-terminal` folder.

| Command | What it does |
|---|---|
| `npm install` | Install Meridian, once, after downloading it |
| `npm start` | Start Meridian |
| `npm run update` | Update to the latest version. Quit and start Meridian again afterwards |
| `npm run package` | Build a double-clickable `Meridian.app` in `dist/` |
| `node server.js 7780` | Serve Meridian to browsers instead (phones, other computers) |
| `npm test` | Check every data feed |

### Without git or Node: the packaged app (Apple silicon)

    curl -fsSL https://raw.githubusercontent.com/hansenvalueinvesting/meridian-terminal/main/install.sh | bash

This downloads the newest release, checks it against its published checksum, puts Meridian in your Applications folder and opens it. You can also get `Meridian-darwin-arm64.zip` from the [latest release](https://github.com/hansenvalueinvesting/meridian-terminal/releases/latest) by hand; a copy downloaded in a browser is blocked on first launch until you choose **Open Anyway** in System Settings → Privacy & Security. The packaged app updates itself: type `UPDATE` and pick option 1.

## Functions

| Type | What you get |
|---|---|
| `AAPL` | Description: price, valuation, returns, company details |
| `AAPL GP 5Y` | Price chart (1D 5D 1M 3M 6M YTD 1Y 5Y MAX; `CANDLE`, `LINE`, `MA`) |
| `GIP`, `HP` | Intraday chart, historical price table |
| `FA` | Financial statements and ratios, annual or quarterly |
| `CF`, `CN` | SEC filings, company news |
| `WEI`, `FXC`, `GLCO` | World indices, currencies with cross rates, commodities |
| `W`, `W + NVDA`, `W - NVDA` | Watchlist |
| `COMP AAPL MSFT SPX 5Y` | Compare returns |
| `GC`, `ECO`, `ECST UNRATE` | Treasury curve, US indicators, any FRED series |
| `TOP`, `NI <words>` | Top news, news search |
| `SECF <name>`, `SET`, `UPDATE`, `HELP` | Find a company, settings, update, function list |

Securities: `AAPL US EQUITY`, `SPX INDEX`, `EURUSD CURNCY`, `CL1 COMDTY`, or a foreign listing with its exchange suffix (`VOD.L`).

Keys: Esc = back · a number + Enter picks a numbered option · Cmd+1…4 switches panel · Cmd+G shows all four.

## Data sources and limits

- Prices: Yahoo Finance chart feed. Delayed and unofficial; it can change or stop without notice.
- Fundamentals and filings: SEC EDGAR. US filers reporting under US GAAP only; figures are as reported and not split-adjusted.
- Macro and rates: FRED.
- News: Google News RSS.

Settings and cached filings are kept in `~/Library/Application Support/Meridian`.

## More

### Web mode (phones, other computers)

    node server.js 7780

serves the same terminal to browsers, with a phone layout. The first start writes an access key to `~/Library/Application Support/Meridian/server-key`; open `http://<host>:7780/?k=<key>` once per device. Keep it on a private network.

### Releasing

Set the version in `package.json`, commit, then push a matching tag (`v0.2.0`). The workflow in `.github/workflows/release.yml` builds the app and publishes the release that the in-app updater reads.
