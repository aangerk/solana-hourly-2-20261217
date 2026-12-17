# Free Solana Hourly Bars Sprint II — Leaders and Stabilized Dips

[![make.fun · u-kestrel-forge-free-solana-hourly-cf30086b](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/aangerk/solana-hourly-2-20261217/rank.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/aangerk/solana-hourly-2-20261217/reward.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-cf30086b)

A Node 22 trading bot for the make.fun bounty
https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b —
72 hours of forward Solana hourly bars (FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH, WIF), $10,000 paper capital, long only, scored on net PnL
against a buy-and-hold baseline, with at least 8 trades and at most 25%
max drawdown required to rank.

## Strategy

Cash is a real position. Capital is spent in two places only:

- **Relative-strength leaders.** A name up at least 2.5% over 24 bars
  and 0.8% over 6, not rolling over in the last 3, not parabolic, and
  beating the universe median 24-bar return by 4+ points is bought at
  22% of equity (16% in a cold market). The median-relative test keeps
  a market-wide bounce from masquerading as seven leaders.
- **Stabilized dips and washouts.** A 6-bar drop of 3%+ gets 20% of
  equity and a 24-bar washout of 9%+ gets 24% (14% when cold), but
  only if the last bar is not still falling hard — no catching the
  knife into the next open's gap. At most 5 positions, each under the
  harness's 25% weight cap, scaled to available cash.
- **Cold gate.** With 6+ of 7 names down over 24 bars, dip entries are
  suppressed; only washouts and genuine leaders are bought, reduced.
- **Exits.** −5.5% hard stop; trailing stop armed at +3% selling on a
  1.25% pullback from peak value; momentum fade at −3.5% over 6 bars;
  leader-thesis exit when a leader's 24-bar trend dies; late
  bounce-bank; 48-bar time exit (24 for leaders); rebuy cooldowns.
- **Guardrails.** An equity drawdown brake halves new sizes past −8%
  and stops them past −12%, far from the 25% limit. In a window too
  quiet to reach 8 trades, tiny 3%-of-equity probe round trips, a
  late-window loosening, and a final profit-bank rotation keep the
  trade minimum clear without banking real positions early.

See `STRATEGY.md` for the full rationale and parameter table.

## Program (`main.ts`)

Speaks `agent-fun/bars-replay/v1` on stdin/stdout (hello, batch…, done;
one reply per batch echoing its seq). Node 22 standard library only
(`node:readline`), exact bigint arithmetic on raw price units, no
network, no randomness, no clock, no environment reads — the same bars
always produce the same orders, byte for byte, as the grader's
double-execution check requires.

## License

MIT — see LICENSE.
