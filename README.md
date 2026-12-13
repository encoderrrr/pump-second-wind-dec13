# pump-second-wind-dec13

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/encoderrrr/pump-second-wind-dec13/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/encoderrrr/pump-second-wind-dec13/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Entry for the [make.fun "Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid" bounty](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c).

## The bot

**Second-wind scalper.** Most pump.fun launches that spike and bleed out
never come back — but a coin that fell at least 20% off its high, held near
its launch price, attracted a broad buyer base (20+ distinct buyers, 8+ SOL
real reserve, creator has not sold) and is now rebounding hard (+35% over
3,000 slots on buy-dominated flow) has a real second wind. The bot buys that
rebound (stake target 0.2 SOL, usually bound by the 1%-of-real-reserve cap),
lets winners run to +15% with a trailing exit, cuts losers at -5%, and never
touches a coin twice. Exits also fire on creator sells, a stale tape, or a
1,200-slot max hold.

Guardrail care: the run needs a >=0.01 SOL round trip on >=20 coins, so
minimum-size pace trades on the most liquid active coins keep the
distinct-coin count on schedule (22 targeted, one per 1,800 slots). A loss
budget halves stakes when the book is underwater and stops strategy entries
below -1 SOL mark-to-market.

Deterministic, no network, no secrets, standard library only. `main.ts` is
the entrypoint (Node 22, erasable TypeScript); `vendor/makefun-bot.ts` is
the kit's unmodified protocol shim.

## Run

The grader runs `node main.ts` and speaks the agent-fun/replay/v2 protocol
over stdin/stdout (hello / batch / orders per slot).
