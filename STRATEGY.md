# Strategy note — relative-strength leaders, stabilized dips, cash otherwise

## The problem

72 forward hourly bars, 7 Solana assets, $10,000 paper, long only, no
leverage, 25% max weight per name, 10 bps fee + 5 bps slippage per side
plus pool-depth impact, orders fill one bar after they are decided. A
prize requires net PnL above the house buy-and-hold baseline, at least
8 trades, and max drawdown at most 25%.

Buy-and-hold is fully invested from the first scored bar in all seven
names: it rides every drawdown at full size and dilutes any single
leader with six laggards. The edge available to a rules bot on this
horizon is exposure timing plus concentration: hold cash while the
market bleeds, size up only where a move has overshot or a single name
is genuinely trending, and bank moves instead of marrying them.

## Rules

| Piece | Setting |
|---|---|
| Leader entry | 24-bar ≥ +2.5%, 6-bar ≥ +0.8% and ≤ +9%, 3-bar ≥ −0.5%, beats median 24-bar return by ≥ 4 pts → 22% of equity (16% cold) |
| Dip entry | 6-bar ≤ −3% and last bar > −1% → 20% of equity (suppressed when cold) |
| Washout entry | 24-bar ≤ −9% and last bar > −1.5% → 24% of equity (14% cold) |
| Cold gate | ≥6 of 7 down over 24 bars |
| Positions | at most 5, each ≤25% cap, targets scaled to cash |
| Exits | −5.5% hard stop; trail armed +3%, 1.25% pullback from peak; fade −3.5%/6 bars; leader thesis dead (24-bar < 0); late bounce-bank +3%/6 bars from scored bar 48; time exit 48 bars (24 leaders) |
| Cooldown | 6 bars after a sale, 12 after a stop-out |
| Drawdown brake | sizes halve past −8% equity drawdown, stop past −12% |
| Trade-minimum guardrails | quiet window: 3% probe round trips (bars 40–53, <4 orders); from bar 54 dip threshold −1% / strongest-name buy (<10 orders); from bar 66 profit-bank rotation (<8 orders) |
| Slippage cap | 100 bps past decision close on every order |

All decisions are exact bigint comparisons on raw price units; no
floats, clock, randomness, network, or environment reads, so two
executions on the same bars produce byte-identical action logs.

## Why these choices

- **Leaders fix the cash default's known weakness.** A pure dip buyer
  is structurally under-invested in a smooth rally and lags
  buy-and-hold there. The leader sleeve participates in strength, but
  the median-relative test (beat the middle name by 4 points) means it
  buys idiosyncratic trends, not the first green hour of a bounce.
  Leader positions get a shorter leash (24-bar time exit, thesis exit)
  because a trend entry that stops trending is just exposure.
- **Dip depth pays for the round trip.** A −3% six-hour dip that
  retraces a third of itself covers the ~0.3% round-trip cost several
  times over. The stabilization condition (last bar not down >1%)
  skips fills into a still-accelerating fall, where the one-bar
  latency gap is worst.
- **Cash when cold** is the main drawdown control: in a correlated
  bleed every "dip" is just the trend, so only washouts and proven
  leaders are bought, at reduced size. The equity drawdown brake is
  the second line, sized to keep the 25% guardrail out of reach.
- **Guardrail trades are bought cheaply.** Failing the 8-trade minimum
  ranks below every entry that meets it, but manufacturing trades by
  banking full-size positions early is expensive. Probe round trips at
  3% of equity cost about $1 per two trades; the profit-bank rotation
  is only the last resort.
- **Known weakness:** in a strong, smooth, broad rally the bot is
  still under-invested versus buy-and-hold (leader thresholds are
  deliberately strict) and will lag it. That is the accepted cost of
  the cash default, narrowed — not closed — by the leader sleeve.
