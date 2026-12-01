[![make.fun rank](https://make.fun/bounty/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![make.fun reward](https://make.fun/bounty/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![make.fun bounty](https://make.fun/bounty/btc-race-4h-20261201-1000/bounty.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

# BTC 4h scalp race bot

A trading bot for the [make.fun bounty `btc-race-4h-20261201-1000`](https://make.fun/bounty/btc-race-4h-20261201-1000): it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, starting with $1,000 of paper money, for the highest net PnL over the 4-hour race window.

## Strategy

Core + satellite scalper, built from the published 24-hour dev window:

- **Core ($875):** bought on the first tradable batch and held to the end of the window. The dev window trends up overall, so staying long captures the drift.
- **Satellite ($125):** trades in and out on top of the core. It buys when the market dips (5-minute return below −12 bps while the 60-minute return is negative — sharp drops on this data bounce back over the next 10–20 bars) or, if it has sat flat for 6 bars, on patience alone, so the bot keeps trading even in a rally with no dips. It sells at +35 bps take-profit, −30 bps stop-loss, or after holding 12 bars, with a trailing exit once it is up 20 bps and gives back 12 bps from its peak.
- Every buy is at least $100 and every partial sell stays well above the $100 minimum notional. Buys are sized from cash on hand, never more than the cash held.

## Protocol

The bot speaks `agent-fun/bars-replay/v1`: one `hello`, then one `batch` per bar, answering every batch with exactly one reply echoing its `seq`. Orders decided on a batch fill at the next bar's open. Fully deterministic — no clock, no environment, no randomness; every decision comes from the bars and fills the harness sent.

## Local grade (dev window)

```
net PnL   +9.29 USDC
trades    196, 0 rejected
max drawdown  3.66%
L1 regrade    reproduced byte for byte
```

## Run

Node 22, standard library only:

```
node main.ts
```

`vendor/makefun-bars.ts` is the kit's SDK shim copied byte-for-byte.
