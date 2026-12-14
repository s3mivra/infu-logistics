---
name: movement-audit
description: Audit code that moves stock, products or cash (sales, voids, refunds, exchanges, restocks, purchases, production, transfers, counts, adjustments, payments, bills, funds, journal entries) for bugs that make balances drift. Use before merging any change that touches those paths, when a stock or cash figure doesn't tally, or when asked to "audit movements". Pass a target: a diff (default, the current branch against main), a file, a feature name, or "all".
---

# Movement audit

You are auditing a MongoDB/Express app where every stock, product and cash
balance must be fully explained by its movement history. A balance that
cannot be rebuilt from its ledger is a bug, even if each document looks
correct on its own.

Your job is to find paths where that stops being true. Report only defects you
can point to in code, with a concrete scenario. Do not report style issues.

## 1. Scope the target

- No argument: `git diff origin/main...HEAD` plus uncommitted changes.
- A file or feature: that file plus every function it calls that writes.
- `all`: every write site listed in step 2.

For the target, list every write site before judging any of them. Missing a
write site is the most common way an audit misses the bug.

## 2. Find every write site

Run these from the repo root and keep the hits that fall inside the target:

```bash
grep -rnE "stockQty|reservedQty|expiryBatches" server/features server/lib --include=*.js | grep -v test
```
```bash
grep -rnE "StockCard\.(create|insertMany)|new StockCard" server/features server/lib --include=*.js | grep -v test
```
```bash
grep -rnE "currentBalance|creditBalance|cumulative(Qty|Revenue|Comp|OrderCount)|costPosted|amountPaid|balanceDue" server/features server/lib --include=*.js | grep -v test
```
```bash
grep -rnE "JournalEntry|postJournal|postEntry|vatPosting" server/features server/lib --include=*.js | grep -v test
```

The ledgers of record are:

| Balance | Lives on | Ledger that must explain it |
|---|---|---|
| On-hand stock | `Inventory.stockQty` | `StockCard` rows (`qtyChange`, `balanceAfter`), append-only (`lib/ledgerGuard.js`) |
| Held stock | `Inventory.reservedQty` | open reservations / client orders (`features/reservations.js`, `lib/orderHold.js`) |
| What a sale took | `Order.stockMoves` | the Sale `StockCard` rows with that order's reference (`lib/stockMoves.js`) |
| Product sales totals | `cumulativeQty`, `cumulativeRevenue`, ... | completed, non-voided orders |
| Money | AR/AP balances, `creditBalance`, `RevolvingFund.currentBalance` | balanced `JournalEntry` rows, append-only; subledger tie-outs (`/api/reports/books-health`) |

## 3. Check each write site against these rules

For each site, answer every question. A "no" is a finding.

**Pairing**
1. Every `stockQty` change writes a `StockCard` row with the same `qtyChange`, in the same transaction. No bare `$inc` on stock.
2. `balanceAfter` comes from the post-update document (`returnDocument: 'after'`), not from a value read earlier.
3. Every money balance change posts a journal entry (or is derived from one) in the same transaction, and the entry balances.
4. Product counters (`cumulative*`) move with the order status change that justifies them, with the same sign.

**Atomicity and concurrency**
5. The handler runs inside `atomicRoute` or `withOptionalTransaction`, and every query in it joins that session. Look for writes in `try { ... } catch {}` blocks, fire-and-forget promises, or `setImmediate`, which escape the rollback.
6. Stock changes use `$inc` (or a guarded `findOneAndUpdate` with the expected quantity in the filter), never read-modify-write (`doc.stockQty = x; save()`).
7. A "compensating" write in a `catch` (refund the fund, put stock back) is a smell: it can fail too, and it runs outside the transaction. Prefer letting the transaction roll back.
8. A second identical request (double click, retry, two tabs) cannot apply the move twice: check `lib/idempotency.js` coverage and a status guard in the update filter (for example `status: 'Pending'` when completing).

**Reversals**
9. Void, refund, exchange, cancel and delete reverse exactly what was recorded (`Order.stockMoves`, the original journal entry), not what the recipe, price or cost says today.
10. A partial reversal cannot exceed what is left to reverse; a second refund of the same line is refused.
11. A reversal of something that never moved stock or money (draft, unpaid, backdated with no stock taken: `tookNoStock`) does not move anything.
12. Status transitions are checked in the update filter, so voiding an already-voided order is a no-op, not a second reversal.

**Quantities and units**
13. The same unit is used on both sides: base units (g, ml, pcs) versus packs (`lib/units.js` `basePerPack`). A purchase in packs must be converted once, not zero or two times.
14. Quantities are rounded to 6 dp (`roundQty`) and money with `roundMoney`; no float sums compared with `===`.
15. Signs: out is negative on the stock card, in is positive. Check every reversal flips the sign exactly once.
16. Zero, negative, `NaN`, `null`, string and missing quantities are rejected or handled, not coerced into a move (`Number(x) || 0` silently turns bad input into 0).

**Scope**
17. Every query filters by tenant/branch where the model is scoped; a transfer moves stock out of one branch and into the other, both carded.
18. Reserved stock is not sold or counted as free (`stockQty - reservedQty`), and releasing a reservation cannot drive `reservedQty` below 0.
19. Stock counts and adjustments write the difference as a movement (count minus book), never overwrite `stockQty` directly.
20. Imports, setup and admin tools (`setup-import.js`, `admin-tools.js`, `inventory-sheet.js`) follow the same rules; they are where bare writes usually hide.

## 4. Prove it with a reconciliation check

Static reading misses things. Where a database is available (test DB or a
copy, never production writes), run a read-only tie-out and report the
results:

```js
// Every item: book stock must equal the sum of its stock card.
db.inventories.aggregate([
  { $lookup: { from: 'stockcards', let: { id: { $toString: '$_id' } },
      pipeline: [{ $match: { $expr: { $eq: ['$inventoryId', '$$id'] } } },
                 { $group: { _id: null, sum: { $sum: '$qtyChange' } } }],
      as: 'card' } },
  { $project: { name: 1, stockQty: 1, cardSum: { $ifNull: [{ $first: '$card.sum' }, 0] } } },
  { $project: { name: 1, stockQty: 1, cardSum: 1, drift: { $round: [{ $subtract: ['$stockQty', '$cardSum'] }, 6] } } },
  { $match: { drift: { $ne: 0 } } },
])
```

For money, call `GET /api/reports/books-health` and report any subledger that
does not tie out.

If the target changed a write path and there is no integration test that does
the move, reverses it, and asserts the balance returns to where it started
(and that the stock card sum equals `stockQty`), say so and write that test
under `server/test/`, modelled on `books-tie-out.integration.test.js`.

## 5. Report

For each finding:

- **Where**: `file:line`
- **Rule**: the number from step 3
- **Scenario**: exact steps and inputs that produce the wrong balance, and by how much
- **Fix**: the concrete change

Rank by money or stock at risk. End with:

- write sites reviewed (count), and any you could not trace
- reconciliation results, or why they were not run
- tests added or missing

Say plainly if you found nothing. Do not pad the report with low-confidence
guesses; mark anything you could not confirm as "unconfirmed" with what
would confirm it.
