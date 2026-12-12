"""Deterministic, local financial checks for bank statements and salary slips.

Nothing in this module calls an external service. Text is read from the PDF text layer
when one exists and from local OCR otherwise. Extracted values stay inside the platform
and are used to give employees row-level evidence for every flag.

All flags are suggestions for human review, never fraud findings or credit decisions.
"""
from __future__ import annotations

import bisect
import calendar
import re
import statistics
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Callable

import fitz

ENGINE_PROVIDER = "Local rules engine"
ENGINE_VERSION = "financial-rules-v1"
SUPPORTED_TYPES = {"BANK_STATEMENTS", "SALARY_SLIPS"}
MAX_LOCAL_PAGES = 40
MAX_EVIDENCE_DETAILS = 25
MAX_EVIDENCE_PAGES = 20
MAX_MESSAGES_PER_CHECK = 5

BALANCE_TOLERANCE = 0.01
PAYSLIP_TOLERANCE = 1.0
LARGE_TRANSACTION_FLOOR = 50_000
LARGE_TRANSACTION_MEDIAN_MULTIPLE = 5
DUPLICATE_MIN_AMOUNT = 1_000
SALARY_VARIATION_THRESHOLD = 0.15
SALARY_CREDIT_TOLERANCE = 0.01
STATEMENT_GAP_DAYS = 7

SEVERITY_RANK = {"NONE": 0, "LOW": 1, "MEDIUM": 2, "HIGH": 3}

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
_MONTH_ALT = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec"

NUMERIC_DATE = re.compile(r"(?<![\d.,])(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?!\d)")
TEXT_DATE = re.compile(
    rf"(?<!\d)(\d{{1,2}})(?:st|nd|rd|th)?[\s\-/.,]{{1,3}}({_MONTH_ALT})[a-z]*\.?[\s\-/.,']{{1,3}}(\d{{4}}|\d{{2}})(?!\d)",
    re.IGNORECASE,
)
MONTH_YEAR = re.compile(rf"\b({_MONTH_ALT})[a-z]*\.?\s?[-/,']?\s?(\d{{4}}|\d{{2}})(?!\d)", re.IGNORECASE)
NUMERIC_MONTH_YEAR = re.compile(r"(?<![\d/.\-])(0?[1-9]|1[0-2])\s?[-/]\s?(20\d{2})(?![\d/])")

# Statement amounts almost always carry two decimals; requiring them avoids reading
# reference numbers and cheque numbers as money.
STRICT_AMOUNT = re.compile(r"(?<![\d.,/])((?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2})(?![\d])(?:\s?(cr|dr)\b)?", re.IGNORECASE)
LOOSE_AMOUNT = re.compile(r"(?<![\d.,/])((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)(?![\d,/])")

OPENING_RE = re.compile(r"opening\s*balance|balance\s*(?:b/?f|brought\s*forward)|\bb/f\b", re.IGNORECASE)
CLOSING_RE = re.compile(r"closing\s*balance|balance\s*(?:c/?f|carried\s*forward)|\bc/f\b", re.IGNORECASE)
PERIOD_HINT = re.compile(r"\b(period|from|between|statement)\b", re.IGNORECASE)
SALARY_HINT = re.compile(r"\b(salary|sal|payroll|wages|stipend)\b")

GROSS_RE = re.compile(r"\b(gross(?!\s*deduct)\s*(?:earnings?|salary|pay|wages|total)?|total\s*earnings?)\b", re.IGNORECASE)
DEDUCTIONS_RE = re.compile(r"\b(total\s*deductions?|gross\s*deductions?)\b", re.IGNORECASE)
NET_RE = re.compile(
    r"\b(net\s*(?:pay(?:able)?|salary|amount|earnings|take\s*home)|take\s*home(?:\s*pay)?)\b",
    re.IGNORECASE,
)
PAYSLIP_PERIOD_HINT = re.compile(r"\b(month|period|pay\s*slip|payslip|salary\s*slip|for)\b", re.IGNORECASE)


# --------------------------------------------------------------------------------------
# Data structures
# --------------------------------------------------------------------------------------

@dataclass
class Line:
    page: int
    y: float
    words: list[tuple[float, float, str]]
    text: str = ""
    starts: list[int] = field(default_factory=list)

    def __post_init__(self):
        parts, offset = [], 0
        for _, _, word in self.words:
            self.starts.append(offset)
            parts.append(word)
            offset += len(word) + 1
        self.text = " ".join(parts)

    def x_at(self, offset: int) -> float:
        index = max(0, bisect.bisect_right(self.starts, offset) - 1)
        x0, x1, _ = self.words[index]
        return (x0 + x1) / 2


@dataclass
class ExtractedDocument:
    lines: list[Line]
    total_pages: int
    ocr_pages: list[int]
    unreadable_pages: list[int]


@dataclass
class Amount:
    start: int
    end: int
    value: float
    marker: str | None
    x: float


@dataclass
class Transaction:
    page: int
    date: date
    amount: float
    direction: str | None
    balance: float | None
    description_key: str
    salary_like: bool


@dataclass
class BankStatement:
    transactions: list[Transaction]
    opening: tuple[float, int] | None
    closing: tuple[float, int] | None
    period: tuple[date, date] | None

    @property
    def coverage(self) -> tuple[date, date] | None:
        if self.period:
            return self.period
        if self.transactions:
            dates = [t.date for t in self.transactions]
            return min(dates), max(dates)
        return None


@dataclass
class SalarySlip:
    period: date | None
    period_page: int | None
    gross: tuple[float, int] | None
    deductions: tuple[float, int] | None
    net: tuple[float, int] | None


@dataclass
class Finding:
    code: str
    severity: str
    pages: list[int]
    message: str


@dataclass
class DocumentInput:
    id: str
    document_type: str
    file_name: str
    content: bytes | None
    load_error: str | None = None


@dataclass
class AnalyzedDocument:
    source: DocumentInput
    extracted: ExtractedDocument | None
    statement: BankStatement | None = None
    slip: SalarySlip | None = None
    findings: list[Finding] = field(default_factory=list)
    error: str | None = None


# --------------------------------------------------------------------------------------
# Formatting
# --------------------------------------------------------------------------------------

def format_inr(value: float) -> str:
    whole, fraction = f"{abs(value):.2f}".split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups + [tail])
    return f"{'-' if value < 0 else ''}₹{whole}.{fraction}"


def format_date(value: date) -> str:
    return value.strftime("%d/%m/%Y")


def format_month(value: date) -> str:
    return value.strftime("%b %Y")


# --------------------------------------------------------------------------------------
# Text extraction
# --------------------------------------------------------------------------------------

def open_document(file_bytes: bytes, file_name: str) -> fitz.Document:
    extension = file_name.lower().rsplit(".", 1)[-1] if "." in file_name else ""
    signatures = {
        "pdf": b"%PDF-",
        "png": b"\x89PNG\r\n\x1a\n",
        "jpg": b"\xff\xd8\xff",
        "jpeg": b"\xff\xd8\xff",
    }
    if extension not in signatures:
        raise ValueError("Only PDF, PNG, and JPEG files can be analyzed.")
    if not file_bytes.startswith(signatures[extension]):
        raise ValueError(f"The file is not a valid {extension.upper()}.")
    try:
        return fitz.open(stream=file_bytes, filetype="pdf" if extension == "pdf" else extension)
    except (fitz.FileDataError, RuntimeError) as error:
        raise ValueError("The file could not be opened.") from error


def group_lines(page_number: int, words: list[tuple]) -> list[Line]:
    items = sorted(
        (
            (float(w[0]), float(w[1]), float(w[2]), float(w[3]), str(w[4]).strip())
            for w in words
            if str(w[4]).strip()
        ),
        key=lambda w: ((w[1] + w[3]) / 2, w[0]),
    )
    rows: list[tuple[float, list[tuple[float, float, str]]]] = []
    for x0, y0, x1, y1, text in items:
        center = (y0 + y1) / 2
        tolerance = max(2.5, (y1 - y0) * 0.45)
        if rows and abs(rows[-1][0] - center) <= tolerance:
            rows[-1][1].append((x0, x1, text))
        else:
            rows.append((center, [(x0, x1, text)]))
    return [Line(page_number, center, sorted(row, key=lambda w: w[0])) for center, row in rows]


def extract_document(
    file_bytes: bytes,
    file_name: str,
    ocr_words: Callable[[fitz.Page], list[tuple]] | None,
) -> ExtractedDocument:
    """Read every page, preferring the embedded text layer and falling back to local OCR."""
    with open_document(file_bytes, file_name) as document:
        total_pages = len(document)
        if total_pages < 1:
            raise ValueError("The document contains no pages.")
        if total_pages > MAX_LOCAL_PAGES:
            raise ValueError(f"The document has {total_pages} pages; local checks are limited to {MAX_LOCAL_PAGES}.")
        lines: list[Line] = []
        ocr_pages: list[int] = []
        unreadable: list[int] = []
        for page_number, page in enumerate(document, start=1):
            words = page.get_text("words")
            if sum(1 for word in words if any(char.isdigit() for char in word[4])) < 3:
                if ocr_words is None:
                    unreadable.append(page_number)
                    continue
                try:
                    words = ocr_words(page)
                except Exception:
                    unreadable.append(page_number)
                    continue
                ocr_pages.append(page_number)
            page_lines = group_lines(page_number, words)
            if not any(any(char.isdigit() for char in line.text) for line in page_lines):
                unreadable.append(page_number)
            lines.extend(page_lines)
        return ExtractedDocument(lines, total_pages, ocr_pages, unreadable)


# --------------------------------------------------------------------------------------
# Token parsing
# --------------------------------------------------------------------------------------

def _make_date(year: int, month: int, day: int) -> date | None:
    if year < 100:
        year += 2000
    try:
        return date(year, month, day)
    except ValueError:
        return None


def find_dates(text: str) -> list[tuple[int, int, date]]:
    found = []
    for match in NUMERIC_DATE.finditer(text):
        parsed = _make_date(int(match[4]), int(match[3]), int(match[1]))
        if parsed:
            found.append((match.start(), match.end(), parsed))
    for match in TEXT_DATE.finditer(text):
        parsed = _make_date(int(match[3]), MONTHS[match[2][:3].lower()], int(match[1]))
        if parsed:
            found.append((match.start(), match.end(), parsed))
    found.sort()
    result: list[tuple[int, int, date]] = []
    for item in found:
        if not result or item[0] >= result[-1][1]:
            result.append(item)
    return result


def find_month_years(text: str) -> list[tuple[int, int, date]]:
    found = []
    for match in MONTH_YEAR.finditer(text):
        parsed = _make_date(int(match[2]), MONTHS[match[1][:3].lower()], 1)
        if parsed:
            found.append((match.start(), match.end(), parsed))
    for match in NUMERIC_MONTH_YEAR.finditer(text):
        parsed = _make_date(int(match[2]), int(match[1]), 1)
        if parsed:
            found.append((match.start(), match.end(), parsed))
    return sorted(found)


def mask(text: str, spans: list[tuple[int, int]]) -> str:
    characters = list(text)
    for start, end in spans:
        characters[start:end] = " " * (end - start)
    return "".join(characters)


def _to_float(raw: str) -> float:
    return float(raw.replace(",", ""))


def find_amounts(masked_text: str, line: Line, pattern: re.Pattern = STRICT_AMOUNT) -> list[Amount]:
    amounts = []
    for match in pattern.finditer(masked_text):
        marker = match.group(2).lower() if pattern is STRICT_AMOUNT and match.group(2) else None
        amounts.append(Amount(match.start(), match.end(), _to_float(match.group(1)), marker, line.x_at(match.start(1))))
    return amounts


def _signed_balance(amount: Amount) -> float:
    return -amount.value if amount.marker == "dr" else amount.value


def _detect_header(line: Line) -> dict[str, float] | None:
    columns: dict[str, float] = {}
    for x0, x1, word in line.words:
        token = re.sub(r"[^a-z]", "", word.lower())
        center = (x0 + x1) / 2
        if token.startswith("withdraw") or token.startswith("debit") or token == "dr":
            columns.setdefault("debit", center)
        elif token.startswith("deposit") or token.startswith("credit") or token == "cr":
            columns.setdefault("credit", center)
        elif token.startswith("balance"):
            columns.setdefault("balance", center)
    if "balance" in columns and ("debit" in columns or "credit" in columns):
        return columns
    return None


def _normalize_description(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z]+", " ", text.lower())).strip()


# --------------------------------------------------------------------------------------
# Document parsers
# --------------------------------------------------------------------------------------

def parse_bank_statement(lines: list[Line]) -> BankStatement:
    header: dict[str, float] | None = None
    transactions: list[Transaction] = []
    opening = closing = None
    period = None

    for line in lines:
        text = line.text
        dates = find_dates(text)
        masked = mask(text, [(start, end) for start, end, _ in dates])
        amounts = find_amounts(masked, line)

        if not dates and not amounts:
            detected = _detect_header(line)
            if detected:
                header = detected
            continue

        opening_match = OPENING_RE.search(masked)
        closing_match = CLOSING_RE.search(masked)
        if opening_match or closing_match:
            if opening_match and opening is None:
                after = [a for a in amounts if a.start >= opening_match.end()]
                if after:
                    opening = (_signed_balance(after[0]), line.page)
            if closing_match:
                after = [a for a in amounts if a.start >= closing_match.end()]
                if after:
                    closing = (_signed_balance(after[0]), line.page)
            continue

        if period is None and len(dates) >= 2 and not amounts and PERIOD_HINT.search(text):
            start, end = sorted((dates[0][2], dates[1][2]))
            period = (start, end)
            continue

        if not dates or dates[0][0] > 14:
            continue
        row_amounts = [a for a in amounts if a.start >= dates[0][1]]
        if not row_amounts:
            continue

        amount: Amount | None = None
        direction: str | None = None
        balance: Amount | None = None
        if header:
            assigned: dict[str, list[Amount]] = defaultdict(list)
            for item in row_amounts:
                column = min(header, key=lambda name: abs(header[name] - item.x))
                assigned[column].append(item)
            debit = [a for a in assigned.get("debit", []) if a.value > 0]
            credit = [a for a in assigned.get("credit", []) if a.value > 0]
            balance = assigned["balance"][-1] if assigned.get("balance") else None
            if debit and not credit:
                amount, direction = debit[-1], "DR"
            elif credit and not debit:
                amount, direction = credit[-1], "CR"
        if amount is None:
            if len(row_amounts) >= 2:
                balance = row_amounts[-1]
                candidates = [a for a in row_amounts[:-1] if a.value > 0]
                amount = candidates[-1] if candidates else None
            else:
                amount, balance = row_amounts[0], None
            if amount is not None:
                direction = amount.marker.upper() if amount.marker else None
        if amount is None or amount.value <= 0:
            continue

        description = _normalize_description(masked[dates[0][1]:row_amounts[0].start])
        transactions.append(Transaction(
            page=line.page,
            date=dates[0][2],
            amount=amount.value,
            direction=direction,
            balance=_signed_balance(balance) if balance else None,
            description_key=description,
            salary_like=bool(SALARY_HINT.search(description)),
        ))

    if len(transactions) >= 2 and transactions[0].date > transactions[-1].date:
        transactions.reverse()
    return BankStatement(transactions, opening, closing, period)


def _label_amount(lines: list[Line], index: int, label: re.Pattern) -> tuple[float, int] | None:
    line = lines[index]
    spans = [(s, e) for s, e, _ in find_dates(line.text)] + [(s, e) for s, e, _ in find_month_years(line.text)]
    masked = mask(line.text, spans)
    match = label.search(masked)
    if not match:
        return None
    after = [a for a in find_amounts(masked, line, LOOSE_AMOUNT) if a.start >= match.end()]
    if after:
        return after[0].value, line.page
    if index + 1 < len(lines) and lines[index + 1].page == line.page:
        following = lines[index + 1]
        if re.match(r"^\W*(?:rs\.?|inr|₹)?\s*\d", following.text, re.IGNORECASE):
            values = find_amounts(following.text, following, LOOSE_AMOUNT)
            if values:
                return values[0].value, following.page
    return None


def parse_salary_slip(lines: list[Line]) -> SalarySlip:
    gross = deductions = net = None
    period = period_page = None
    fallback_period = None

    for index, line in enumerate(lines):
        if deductions is None:
            deductions = _label_amount(lines, index, DEDUCTIONS_RE)
        if gross is None:
            gross = _label_amount(lines, index, GROSS_RE)
        if net is None:
            net = _label_amount(lines, index, NET_RE)
        month_years = find_month_years(line.text)
        if month_years:
            if period is None and PAYSLIP_PERIOD_HINT.search(line.text):
                period, period_page = month_years[0][2], line.page
            if fallback_period is None:
                fallback_period = (month_years[0][2], line.page)

    if period is None and fallback_period:
        period, period_page = fallback_period
    return SalarySlip(period, period_page, gross, deductions, net)


# --------------------------------------------------------------------------------------
# Single-document checks
# --------------------------------------------------------------------------------------

def _capped(findings: list[Finding], code: str, severity: str, items: list[tuple[list[int], str]]) -> None:
    for pages, message in items[:MAX_MESSAGES_PER_CHECK]:
        findings.append(Finding(code, severity, pages, message))
    if len(items) > MAX_MESSAGES_PER_CHECK:
        extra_pages = sorted({page for pages, _ in items[MAX_MESSAGES_PER_CHECK:] for page in pages})
        findings.append(Finding(
            code, severity, extra_pages,
            f"{len(items) - MAX_MESSAGES_PER_CHECK} more similar item(s) on page(s) {', '.join(map(str, extra_pages))}.",
        ))


def check_bank_statement(statement: BankStatement, extracted: ExtractedDocument) -> list[Finding]:
    findings: list[Finding] = []
    txns = statement.transactions
    ocr_note = " Read with OCR; verify against the original." if extracted.ocr_pages else ""

    if len(txns) < 3:
        findings.append(Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "LOW", list(range(1, extracted.total_pages + 1))[:MAX_EVIDENCE_PAGES],
            f"Only {len(txns)} transaction row(s) could be read, so the statement could not be checked. Review it manually.",
        ))
        return findings

    order_issues = [
        ([cur.page], f"Transaction dated {format_date(cur.date)} on page {cur.page} comes after one dated {format_date(prev.date)}.")
        for prev, cur in zip(txns, txns[1:])
        if cur.date < prev.date
    ]
    _capped(findings, "INCONSISTENT_DOCUMENT_PERIOD", "MEDIUM", order_issues)

    balance_issues: list[tuple[list[int], str]] = []
    checked = 0
    if statement.opening and txns[0].balance is not None:
        checked += 1
        opening_value, opening_page = statement.opening
        if abs(abs(txns[0].balance - opening_value) - txns[0].amount) > BALANCE_TOLERANCE:
            balance_issues.append((
                sorted({opening_page, txns[0].page}),
                f"Opening balance {format_inr(opening_value)} and the first transaction ({format_inr(txns[0].amount)} on "
                f"{format_date(txns[0].date)}) do not produce the stated balance {format_inr(txns[0].balance)}.",
            ))
    for prev, cur in zip(txns, txns[1:]):
        if prev.balance is None or cur.balance is None:
            continue
        checked += 1
        if abs(abs(cur.balance - prev.balance) - cur.amount) > BALANCE_TOLERANCE:
            balance_issues.append((
                sorted({prev.page, cur.page}),
                f"Page {cur.page}, {format_date(cur.date)}: balance moves from {format_inr(prev.balance)} to "
                f"{format_inr(cur.balance)}, but the transaction amount is {format_inr(cur.amount)}.",
            ))
    if statement.closing and txns[-1].balance is not None:
        checked += 1
        closing_value, closing_page = statement.closing
        if abs(txns[-1].balance - closing_value) > BALANCE_TOLERANCE:
            balance_issues.append((
                sorted({closing_page, txns[-1].page}),
                f"Stated closing balance {format_inr(closing_value)} differs from the last running balance {format_inr(txns[-1].balance)}.",
            ))
    if checked >= 3 and len(balance_issues) / checked > 0.5:
        findings.append(Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "LOW", sorted({t.page for t in txns})[:MAX_EVIDENCE_PAGES],
            "The balance column could not be read consistently, so running balances were not verified. Review it manually.",
        ))
    elif balance_issues:
        severity = "MEDIUM" if extracted.ocr_pages else "HIGH"
        _capped(findings, "BALANCE_MISMATCH", severity, [(pages, message + ocr_note) for pages, message in balance_issues])

    groups: dict[tuple, list[Transaction]] = defaultdict(list)
    for txn in txns:
        if txn.amount >= DUPLICATE_MIN_AMOUNT and txn.description_key:
            groups[(txn.date, round(txn.amount, 2), txn.direction, txn.description_key)].append(txn)
    duplicates = [
        (
            sorted({t.page for t in group}),
            f"{format_inr(group[0].amount)} on {format_date(group[0].date)} appears {len(group)} times with the same "
            f"description (page {', '.join(str(p) for p in sorted({t.page for t in group}))}).",
        )
        for group in groups.values()
        if len(group) > 1
    ]
    _capped(findings, "POSSIBLE_DUPLICATE_TRANSACTION", "LOW", duplicates)

    median_amount = statistics.median(t.amount for t in txns)
    threshold = max(LARGE_TRANSACTION_FLOOR, LARGE_TRANSACTION_MEDIAN_MULTIPLE * median_amount)
    large = sorted((t for t in txns if t.amount >= threshold and not t.salary_like), key=lambda t: -t.amount)
    _capped(findings, "UNEXPLAINED_LARGE_TRANSACTION", "LOW", [
        (
            [t.page],
            f"{format_inr(t.amount)} {'credit' if t.direction == 'CR' else 'debit' if t.direction == 'DR' else 'transaction'} on "
            f"{format_date(t.date)} (page {t.page}) is {t.amount / median_amount:.0f}× the statement's median transaction.",
        )
        for t in large
    ])
    return findings


def check_salary_slip(slip: SalarySlip, extracted: ExtractedDocument) -> list[Finding]:
    findings: list[Finding] = []
    all_pages = list(range(1, extracted.total_pages + 1))[:MAX_EVIDENCE_PAGES]
    if slip.net is None:
        findings.append(Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "LOW", all_pages,
            "Net pay could not be read, so the payslip could not be checked. Review it manually.",
        ))
        return findings
    if slip.period is None:
        findings.append(Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "LOW", all_pages,
            "The pay period could not be read, so this payslip was left out of the month-by-month checks.",
        ))
    if slip.gross and slip.deductions:
        expected = slip.gross[0] - slip.deductions[0]
        if abs(expected - slip.net[0]) > PAYSLIP_TOLERANCE:
            ocr_note = " Read with OCR; verify against the original." if extracted.ocr_pages else ""
            findings.append(Finding(
                "PAYSLIP_ARITHMETIC_MISMATCH", "MEDIUM" if extracted.ocr_pages else "HIGH",
                sorted({slip.gross[1], slip.deductions[1], slip.net[1]}),
                f"Gross {format_inr(slip.gross[0])} minus deductions {format_inr(slip.deductions[0])} is "
                f"{format_inr(expected)}, but net pay is shown as {format_inr(slip.net[0])}.{ocr_note}",
            ))
    return findings


# --------------------------------------------------------------------------------------
# Cross-document checks
# --------------------------------------------------------------------------------------

def _month_end(value: date) -> date:
    return value.replace(day=calendar.monthrange(value.year, value.month)[1])


def _next_month(value: date) -> date:
    return (value.replace(day=28) + timedelta(days=4)).replace(day=1)


def _covered(ranges: list[tuple[date, date]], start: date, end: date) -> bool:
    cursor = start
    for range_start, range_end in sorted(ranges):
        if range_start > cursor:
            return False
        if range_end >= cursor:
            cursor = range_end + timedelta(days=1)
        if cursor > end:
            return True
    return cursor > end


def _first_page(document: AnalyzedDocument) -> list[int]:
    return [1] if document.extracted and document.extracted.total_pages else []


def check_application(documents: list[AnalyzedDocument]) -> None:
    statements = [d for d in documents if d.statement and d.statement.coverage]
    slips = [d for d in documents if d.slip and d.slip.net and d.slip.period]

    # Gaps between bank statements.
    ordered = sorted(statements, key=lambda d: d.statement.coverage[0])
    for previous, current in zip(ordered, ordered[1:]):
        previous_end = previous.statement.coverage[1]
        current_start = current.statement.coverage[0]
        gap = (current_start - previous_end).days - 1
        if gap > STATEMENT_GAP_DAYS:
            message = (
                f"No uploaded statement covers {format_date(previous_end + timedelta(days=1))} to "
                f"{format_date(current_start - timedelta(days=1))} ({gap} days) between "
                f"{previous.source.file_name} and {current.source.file_name}."
            )
            for document in (previous, current):
                document.findings.append(Finding("STATEMENT_PERIOD_GAP", "MEDIUM", _first_page(document), message))

    # Salary slip months: duplicates and gaps.
    by_month: dict[date, list[AnalyzedDocument]] = defaultdict(list)
    for document in slips:
        by_month[document.slip.period].append(document)
    for month, group in by_month.items():
        if len(group) > 1:
            names = ", ".join(d.source.file_name for d in group)
            for document in group:
                document.findings.append(Finding(
                    "INCONSISTENT_DOCUMENT_PERIOD", "MEDIUM", [document.slip.period_page or 1],
                    f"{len(group)} salary slips are for {format_month(month)}: {names}.",
                ))
    months = sorted(by_month)
    for previous, current in zip(months, months[1:]):
        missing = []
        cursor = _next_month(previous)
        while cursor < current:
            missing.append(format_month(cursor))
            cursor = _next_month(cursor)
        if missing:
            for document in by_month[current]:
                document.findings.append(Finding(
                    "STATEMENT_PERIOD_GAP", "LOW", [document.slip.period_page or 1],
                    f"No salary slip uploaded for {', '.join(missing)} (between {format_month(previous)} and {format_month(current)}).",
                ))

    # Net pay variation across slips.
    if len(slips) >= 2:
        median_net = statistics.median(d.slip.net[0] for d in slips)
        if median_net > 0:
            for document in slips:
                deviation = (document.slip.net[0] - median_net) / median_net
                if abs(deviation) > SALARY_VARIATION_THRESHOLD:
                    document.findings.append(Finding(
                        "SALARY_AMOUNT_VARIATION", "MEDIUM", [document.slip.net[1]],
                        f"Net pay {format_inr(document.slip.net[0])} for {format_month(document.slip.period)} is "
                        f"{abs(deviation) * 100:.0f}% {'above' if deviation > 0 else 'below'} the median "
                        f"{format_inr(median_net)} across {len(slips)} salary slips.",
                    ))

    if not statements:
        return
    coverage = [d.statement.coverage for d in statements]
    credits = [
        (t, d) for d in statements for t in d.statement.transactions if t.direction in ("CR", None)
    ]

    # Each payslip's net pay should arrive in the bank account.
    for document in slips:
        net_value, net_page = document.slip.net
        window_start = document.slip.period.replace(day=20)
        window_end = _next_month(document.slip.period).replace(day=10)
        if not _covered(coverage, window_start, window_end):
            continue
        in_window = [(t, d) for t, d in credits if window_start <= t.date <= window_end]
        tolerance = max(PAYSLIP_TOLERANCE, net_value * SALARY_CREDIT_TOLERANCE)
        if any(abs(t.amount - net_value) <= tolerance for t, _ in in_window):
            continue
        message = (
            f"No bank credit within {format_inr(tolerance)} of the net pay {format_inr(net_value)} for "
            f"{format_month(document.slip.period)} was found between {format_date(window_start)} and {format_date(window_end)}."
        )
        salary_credits = [(t, d) for t, d in in_window if t.salary_like]
        if salary_credits:
            closest, source = min(salary_credits, key=lambda item: abs(item[0].amount - net_value))
            message += (
                f" The closest salary credit is {format_inr(closest.amount)} on {format_date(closest.date)} "
                f"({source.source.file_name}, page {closest.page})."
            )
        document.findings.append(Finding("SALARY_CREDIT_NOT_FOUND", "MEDIUM", [net_page], message))

    # Salary credits should arrive every fully covered month.
    salary_months: dict[date, list[tuple[Transaction, AnalyzedDocument]]] = defaultdict(list)
    for txn, document in credits:
        if txn.salary_like:
            salary_months[txn.date.replace(day=1)].append((txn, document))
    if len(salary_months) >= 2:
        first, last = min(salary_months), max(salary_months)
        cursor = _next_month(first)
        while cursor < last:
            if cursor not in salary_months and _covered(coverage, cursor, _month_end(cursor)):
                for document in statements:
                    start, end = document.statement.coverage
                    if start <= _month_end(cursor) and end >= cursor:
                        pages = sorted({t.page for t in document.statement.transactions if t.date.replace(day=1) == cursor})
                        document.findings.append(Finding(
                            "IRREGULAR_INCOME_PATTERN", "MEDIUM", pages[:MAX_EVIDENCE_PAGES] or _first_page(document),
                            f"No salary credit found in {format_month(cursor)}, although salary credits appear in "
                            f"{format_month(first)} and {format_month(last)}.",
                        ))
            cursor = _next_month(cursor)
        monthly_totals = {month: sum(t.amount for t, _ in items) for month, items in salary_months.items()}
        median_salary = statistics.median(monthly_totals.values())
        for month, total in sorted(monthly_totals.items()):
            if median_salary > 0 and abs(total - median_salary) / median_salary > 0.25:
                txn, document = salary_months[month][0]
                document.findings.append(Finding(
                    "IRREGULAR_INCOME_PATTERN", "LOW", sorted({t.page for t, d in salary_months[month] if d is document}),
                    f"Salary credits in {format_month(month)} total {format_inr(total)}, versus a monthly median of "
                    f"{format_inr(median_salary)}.",
                ))


# --------------------------------------------------------------------------------------
# Entry point and result payloads
# --------------------------------------------------------------------------------------

def analyze_application(
    inputs: list[DocumentInput],
    ocr_words: Callable[[fitz.Page], list[tuple]] | None,
) -> list[tuple[DocumentInput, dict]]:
    analyzed: list[AnalyzedDocument] = []
    for source in inputs:
        if source.load_error or source.content is None:
            analyzed.append(AnalyzedDocument(source, None, error=source.load_error or "The file could not be loaded."))
            continue
        try:
            extracted = extract_document(source.content, source.file_name, ocr_words)
        except ValueError as error:
            analyzed.append(AnalyzedDocument(source, None, error=str(error)))
            continue
        document = AnalyzedDocument(source, extracted)
        if source.document_type == "BANK_STATEMENTS":
            document.statement = parse_bank_statement(extracted.lines)
            document.findings.extend(check_bank_statement(document.statement, extracted))
        else:
            document.slip = parse_salary_slip(extracted.lines)
            document.findings.extend(check_salary_slip(document.slip, extracted))
        analyzed.append(document)

    check_application(analyzed)
    return [(document.source, build_payload(document)) for document in analyzed]


def _document_type_match(document: AnalyzedDocument) -> str:
    lines = document.extracted.lines
    if document.statement is not None:
        if len(document.statement.transactions) >= 3:
            return "MATCH"
        return "MISMATCH" if parse_salary_slip(lines).net else "UNCERTAIN"
    if document.slip is not None:
        if document.slip.net:
            return "MATCH"
        return "MISMATCH" if len(parse_bank_statement(lines).transactions) >= 3 else "UNCERTAIN"
    return "UNCERTAIN"


def build_payload(document: AnalyzedDocument) -> dict:
    if document.extracted is None:
        return {
            "provider": ENGINE_PROVIDER,
            "modelId": ENGINE_VERSION,
            "analysisMode": "LOCAL_RULES",
            "redactionApplied": False,
            "suspicious": True,
            "severity": "LOW",
            "findingCodes": ["UNCLEAR_OR_UNVERIFIABLE"],
            "evidencePages": [],
            "evidenceDetails": [{
                "code": "UNCLEAR_OR_UNVERIFIABLE", "severity": "LOW", "pages": [],
                "message": f"Not analyzed: {document.error} Review it manually."[:300],
            }],
            "documentTypeMatch": "UNCERTAIN",
            "legibility": "UNREADABLE",
            "recommendation": "MANUAL_REVIEW",
            "issueCodes": ["UNKNOWN"],
            "pagesAnalyzed": 0,
            "totalPages": 0,
        }

    extracted = document.extracted
    findings = sorted(document.findings, key=lambda f: -SEVERITY_RANK[f.severity])
    total_pages = extracted.total_pages
    type_match = _document_type_match(document)
    if type_match == "MISMATCH":
        findings.insert(0, Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "MEDIUM", [1],
            "This file looks like a "
            f"{'salary slip' if document.statement is not None else 'bank statement'}, not the document type it was uploaded as.",
        ))

    parsed_nothing = (
        (document.statement is not None and not document.statement.transactions)
        or (document.slip is not None and document.slip.net is None)
    )
    if len(extracted.unreadable_pages) == total_pages or parsed_nothing:
        legibility = "UNREADABLE"
    elif extracted.unreadable_pages or extracted.ocr_pages or (
        document.statement is not None and len(document.statement.transactions) < 3
    ):
        legibility = "PARTIAL"
    else:
        legibility = "CLEAR"

    if extracted.unreadable_pages:
        findings.append(Finding(
            "UNCLEAR_OR_UNVERIFIABLE", "LOW", extracted.unreadable_pages[:MAX_EVIDENCE_PAGES],
            f"Page(s) {', '.join(map(str, extracted.unreadable_pages))} had no readable text and were not checked.",
        ))

    codes: list[str] = []
    for finding in findings:
        if finding.code not in codes:
            codes.append(finding.code)
    suspicious = bool(findings)
    severity = max((f.severity for f in findings), key=lambda s: SEVERITY_RANK[s], default="NONE")
    pages = sorted({p for f in findings for p in f.pages if 1 <= p <= total_pages})[:MAX_EVIDENCE_PAGES]

    issue_codes = []
    if type_match == "MISMATCH":
        issue_codes.append("WRONG_DOCUMENT_TYPE")
    if legibility != "CLEAR":
        issue_codes.append("LOW_RESOLUTION" if extracted.ocr_pages else "UNKNOWN")
    return {
        "provider": ENGINE_PROVIDER,
        "modelId": ENGINE_VERSION,
        "analysisMode": "LOCAL_RULES",
        "redactionApplied": False,
        "suspicious": suspicious,
        "severity": severity,
        "findingCodes": codes or ["NO_SUSPICIOUS_INDICATORS"],
        "evidencePages": pages,
        "evidenceDetails": [
            {
                "code": f.code,
                "severity": f.severity,
                "pages": [p for p in f.pages if 1 <= p <= total_pages][:MAX_EVIDENCE_PAGES],
                "message": f.message[:300],
            }
            for f in findings[:MAX_EVIDENCE_DETAILS]
        ],
        "documentTypeMatch": type_match,
        "legibility": legibility,
        "recommendation": "REQUEST_BETTER_COPY" if legibility == "UNREADABLE" else "MANUAL_REVIEW" if suspicious else "READY_FOR_HUMAN_REVIEW",
        "issueCodes": issue_codes or ["NO_ISSUES"],
        "pagesAnalyzed": total_pages,
        "totalPages": total_pages,
    }
