"""Money, VAT and Ethiopian payroll maths. All amounts are integer santim.

Pure functions only — no database access — so they are trivially testable.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass

SANTIM = 100  # 1 ETB = 100 santim


def etb(birr: float | int | str) -> int:
    """Convert a birr amount (e.g. 12.5 or "12.50") to santim."""
    return int(round(float(birr) * SANTIM))


def div_round(n: int, d: int) -> int:
    """Integer division rounded half away from zero."""
    if d == 0:
        raise ZeroDivisionError
    q, r = divmod(abs(n), abs(d))
    if 2 * r >= abs(d):
        q += 1
    return q if (n >= 0) == (d > 0) else -q


def bp_of(amount: int, bp: int) -> int:
    """`bp` basis points of `amount` (1500 bp = 15 %)."""
    return div_round(amount * bp, 10_000)


def vat_from_inclusive(gross: int, rate_bp: int) -> int:
    """VAT contained in a VAT-inclusive shelf price. 15 % -> gross * 15/115."""
    if rate_bp <= 0:
        return 0
    return div_round(gross * rate_bp, 10_000 + rate_bp)


def split_proportional(total: int, weights: list[int]) -> list[int]:
    """Split `total` across `weights` so the parts always sum exactly to total."""
    wsum = sum(weights)
    if wsum == 0:
        return [0] * len(weights)
    parts, acc_w, acc_p = [], 0, 0
    for w in weights:
        acc_w += w
        cum = div_round(total * acc_w, wsum)
        parts.append(cum - acc_p)
        acc_p = cum
    return parts


# ---------------------------------------------------------------------------
# Ethiopian payroll — Income Tax (Amendment) Proclamation No. 1395/2025
# Monthly employment income brackets (ETB), applied from July 2025:
#   0–2,000 0 % | 2,001–4,000 15 % | 4,001–7,000 20 % | 7,001–10,000 25 %
#   10,001–14,000 30 % | over 14,000 35 %
# Expressed as (upper bound, rate bp, deduction) so tax = gross*rate - deduction.
# Pension (Proclamation 1268/2022, private organisations): employee 7 %,
# employer 11 % of basic salary. PAYE is computed on gross taxable salary;
# the employee pension contribution is not deducted before PAYE.
# ---------------------------------------------------------------------------
PAYE_BRACKETS: list[tuple[int | None, int, int]] = [
    (etb(2_000), 0, 0),
    (etb(4_000), 1500, etb(300)),
    (etb(7_000), 2000, etb(500)),
    (etb(10_000), 2500, etb(850)),
    (etb(14_000), 3000, etb(1_350)),
    (None, 3500, etb(2_050)),
]
EMPLOYEE_PENSION_BP = 700
EMPLOYER_PENSION_BP = 1100


def paye(gross: int) -> int:
    for upper, rate, deduction in PAYE_BRACKETS:
        if upper is None or gross <= upper:
            return max(0, bp_of(gross, rate) - deduction)
    raise AssertionError("unreachable")


@dataclass(frozen=True)
class Payslip:
    gross: int
    employee_pension: int
    employer_pension: int
    paye: int
    net_pay: int
    employer_cost: int

    def as_dict(self) -> dict:
        return asdict(self)


def payslip(gross: int) -> Payslip:
    emp_p = bp_of(gross, EMPLOYEE_PENSION_BP)
    er_p = bp_of(gross, EMPLOYER_PENSION_BP)
    tax = paye(gross)
    return Payslip(
        gross=gross,
        employee_pension=emp_p,
        employer_pension=er_p,
        paye=tax,
        net_pay=gross - emp_p - tax,
        employer_cost=gross + er_p,
    )
