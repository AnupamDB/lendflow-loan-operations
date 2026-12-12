import unittest
from unittest.mock import patch
from uuid import uuid4

import fitz
from fastapi.testclient import TestClient

import financial_checks as fc
import main


def statement_pdf(rows, opening=None, closing=None, period=None):
    """rows: (date, description, withdrawal, deposit, balance); blank cells are empty strings."""
    with fitz.open() as document:
        page = document.new_page()
        y = 60

        def put(cells):
            nonlocal y
            for x, text in cells:
                page.insert_text((x, y), text, fontsize=9)
            y += 14

        if period:
            put([(40, f"Statement period from {period[0]} to {period[1]}")])
        put([(40, "Date"), (120, "Narration"), (300, "Withdrawal"), (380, "Deposit"), (460, "Balance")])
        if opening:
            put([(120, "Opening Balance"), (460, opening)])
        for day, description, withdrawal, deposit, balance in rows:
            cells = [(40, day), (120, description), (460, balance)]
            if withdrawal:
                cells.append((300, withdrawal))
            if deposit:
                cells.append((380, deposit))
            put(cells)
        if closing:
            put([(120, "Closing Balance"), (460, closing)])
        return document.tobytes()


def slip_pdf(month, gross, deductions, net):
    with fitz.open() as document:
        page = document.new_page()
        for index, text in enumerate([
            f"Salary slip for the month of {month}",
            "Basic 30,000.00",
            f"Gross Earnings {gross}",
            f"Total Deductions {deductions}",
            f"Net Pay {net}",
        ]):
            page.insert_text((60, 80 + index * 18), text, fontsize=10)
        return document.tobytes()


def doc(document_type, content, name=None):
    return fc.DocumentInput(str(uuid4()), document_type, name or ("statement.pdf" if document_type == "BANK_STATEMENTS" else "slip.pdf"), content)


def analyze(*inputs, ocr=None):
    return [payload for _, payload in fc.analyze_application(list(inputs), ocr)]


MARCH_ROWS = [
    ("02/03/2026", "UPI GROCERY STORE", "1,500.00", "", "8,500.00"),
    ("05/03/2026", "ATM CASH WITHDRAWAL", "2,000.00", "", "6,500.00"),
    ("15/03/2026", "UPI ELECTRICITY BILL", "1,200.00", "", "5,300.00"),
    ("31/03/2026", "NEFT SALARY ACME LTD", "", "45,000.00", "50,300.00"),
]


class BankStatementCheckTests(unittest.TestCase):
    def test_consistent_statement_has_no_flags(self):
        [result] = analyze(doc("BANK_STATEMENTS", statement_pdf(MARCH_ROWS, opening="10,000.00", closing="50,300.00")))

        self.assertFalse(result["suspicious"], result["evidenceDetails"])
        self.assertEqual(result["findingCodes"], ["NO_SUSPICIOUS_INDICATORS"])
        self.assertEqual(result["legibility"], "CLEAR")
        self.assertEqual(result["documentTypeMatch"], "MATCH")
        self.assertEqual(result["recommendation"], "READY_FOR_HUMAN_REVIEW")

    def test_tampered_running_balance_is_flagged_with_row_evidence(self):
        rows = list(MARCH_ROWS)
        rows[2] = ("15/03/2026", "UPI ELECTRICITY BILL", "1,200.00", "", "15,300.00")
        rows[3] = ("31/03/2026", "NEFT SALARY ACME LTD", "", "45,000.00", "60,300.00")
        [result] = analyze(doc("BANK_STATEMENTS", statement_pdf(rows, opening="10,000.00")))

        self.assertEqual(result["severity"], "HIGH")
        self.assertIn("BALANCE_MISMATCH", result["findingCodes"])
        detail = next(d for d in result["evidenceDetails"] if d["code"] == "BALANCE_MISMATCH")
        self.assertIn("15/03/2026", detail["message"])
        self.assertIn("₹15,300.00", detail["message"])
        self.assertEqual(detail["pages"], [1])

    def test_newest_first_statements_are_reordered_before_checking(self):
        rows = list(reversed(MARCH_ROWS))
        [result] = analyze(doc("BANK_STATEMENTS", statement_pdf(rows, opening="10,000.00")))

        self.assertFalse(result["suspicious"], result["evidenceDetails"])

    def test_duplicate_transaction_is_flagged(self):
        rows = [
            ("02/03/2026", "UPI GROCERY STORE", "1,500.00", "", "8,500.00"),
            ("02/03/2026", "UPI GROCERY STORE", "1,500.00", "", "7,000.00"),
            ("15/03/2026", "UPI ELECTRICITY BILL", "1,200.00", "", "5,800.00"),
        ]
        [result] = analyze(doc("BANK_STATEMENTS", statement_pdf(rows, opening="10,000.00")))

        self.assertIn("POSSIBLE_DUPLICATE_TRANSACTION", result["findingCodes"])
        self.assertNotIn("BALANCE_MISMATCH", result["findingCodes"])

    def test_large_non_salary_transaction_is_flagged(self):
        rows = list(MARCH_ROWS) + [("31/03/2026", "IMPS TRANSFER IN", "", "4,00,000.00", "4,50,300.00")]
        [result] = analyze(doc("BANK_STATEMENTS", statement_pdf(rows, opening="10,000.00")))

        detail = next(d for d in result["evidenceDetails"] if d["code"] == "UNEXPLAINED_LARGE_TRANSACTION")
        self.assertIn("₹4,00,000.00 credit", detail["message"])
        self.assertNotIn("45,000.00", " ".join(d["message"] for d in result["evidenceDetails"]))

    def test_unreadable_file_is_recorded_for_manual_review(self):
        [result] = analyze(doc("BANK_STATEMENTS", b"not a pdf"))

        self.assertTrue(result["suspicious"])
        self.assertEqual(result["legibility"], "UNREADABLE")
        self.assertEqual(result["findingCodes"], ["UNCLEAR_OR_UNVERIFIABLE"])

    def test_pages_without_text_layer_use_local_ocr(self):
        with fitz.open() as document:
            document.new_page()
            scanned = document.tobytes()
        calls = []

        def fake_ocr(page):
            calls.append(page.number)
            return []

        [result] = analyze(doc("BANK_STATEMENTS", scanned), ocr=fake_ocr)

        self.assertEqual(calls, [0])
        self.assertEqual(result["legibility"], "UNREADABLE")
        self.assertEqual(result["recommendation"], "REQUEST_BETTER_COPY")


class SalarySlipCheckTests(unittest.TestCase):
    def test_payslip_arithmetic_mismatch(self):
        [result] = analyze(doc("SALARY_SLIPS", slip_pdf("March 2026", "50,000.00", "5,000.00", "47,000.00")))

        self.assertIn("PAYSLIP_ARITHMETIC_MISMATCH", result["findingCodes"])
        self.assertEqual(result["severity"], "HIGH")
        self.assertIn("₹45,000.00", result["evidenceDetails"][0]["message"])

    def test_consistent_payslip_has_no_flags(self):
        [result] = analyze(doc("SALARY_SLIPS", slip_pdf("March 2026", "50,000.00", "5,000.00", "45,000.00")))

        self.assertFalse(result["suspicious"], result["evidenceDetails"])
        self.assertEqual(result["documentTypeMatch"], "MATCH")

    def test_statement_uploaded_as_salary_slip_is_a_type_mismatch(self):
        [result] = analyze(doc("SALARY_SLIPS", statement_pdf(MARCH_ROWS, opening="10,000.00")))

        self.assertEqual(result["documentTypeMatch"], "MISMATCH")
        self.assertIn("WRONG_DOCUMENT_TYPE", result["issueCodes"])


class CrossDocumentCheckTests(unittest.TestCase):
    def test_salary_credit_matching_net_pay_is_accepted(self):
        results = analyze(
            doc("BANK_STATEMENTS", statement_pdf(MARCH_ROWS, opening="10,000.00", period=("01/03/2026", "15/04/2026"))),
            doc("SALARY_SLIPS", slip_pdf("March 2026", "50,000.00", "5,000.00", "45,000.00")),
        )

        self.assertTrue(all(not r["suspicious"] for r in results), [r["evidenceDetails"] for r in results])

    def test_net_pay_missing_from_bank_statement_is_flagged_on_the_slip(self):
        _, slip = analyze(
            doc("BANK_STATEMENTS", statement_pdf(MARCH_ROWS, opening="10,000.00", period=("01/03/2026", "15/04/2026"))),
            doc("SALARY_SLIPS", slip_pdf("March 2026", "60,000.00", "5,000.00", "55,000.00")),
        )

        detail = next(d for d in slip["evidenceDetails"] if d["code"] == "SALARY_CREDIT_NOT_FOUND")
        self.assertIn("₹55,000.00", detail["message"])
        self.assertIn("closest salary credit is ₹45,000.00 on 31/03/2026", detail["message"])

    def test_salary_check_is_skipped_when_statements_do_not_cover_the_pay_window(self):
        _, slip = analyze(
            doc("BANK_STATEMENTS", statement_pdf(MARCH_ROWS, opening="10,000.00")),
            doc("SALARY_SLIPS", slip_pdf("June 2026", "60,000.00", "5,000.00", "55,000.00")),
        )

        self.assertNotIn("SALARY_CREDIT_NOT_FOUND", slip["findingCodes"])

    def test_gap_between_statements_is_flagged_on_both(self):
        may_rows = [
            ("03/05/2026", "UPI GROCERY STORE", "1,000.00", "", "49,300.00"),
            ("10/05/2026", "UPI FUEL", "2,000.00", "", "47,300.00"),
            ("20/05/2026", "UPI RENT", "10,000.00", "", "37,300.00"),
        ]
        results = analyze(
            doc("BANK_STATEMENTS", statement_pdf(MARCH_ROWS, opening="10,000.00", period=("01/03/2026", "31/03/2026")), "march.pdf"),
            doc("BANK_STATEMENTS", statement_pdf(may_rows, opening="50,300.00", period=("01/05/2026", "31/05/2026")), "may.pdf"),
        )

        for result in results:
            detail = next(d for d in result["evidenceDetails"] if d["code"] == "STATEMENT_PERIOD_GAP")
            self.assertIn("01/04/2026 to 30/04/2026", detail["message"])

    def test_salary_variation_and_missing_month_across_slips(self):
        results = analyze(
            doc("SALARY_SLIPS", slip_pdf("January 2026", "50,000.00", "5,000.00", "45,000.00")),
            doc("SALARY_SLIPS", slip_pdf("February 2026", "50,000.00", "5,000.00", "45,000.00")),
            doc("SALARY_SLIPS", slip_pdf("April 2026", "70,000.00", "5,000.00", "65,000.00")),
        )

        self.assertIn("SALARY_AMOUNT_VARIATION", results[2]["findingCodes"])
        gap = next(d for d in results[2]["evidenceDetails"] if d["code"] == "STATEMENT_PERIOD_GAP")
        self.assertIn("Mar 2026", gap["message"])
        self.assertFalse(results[0]["suspicious"])


class FinancialChecksEndpointTests(unittest.TestCase):
    def test_runs_all_financial_documents_and_records_each_result(self):
        application_id = uuid4()
        statement_id, slip_id, pan_id = uuid4(), uuid4(), uuid4()
        files = {
            str(statement_id): statement_pdf(MARCH_ROWS, opening="10,000.00", period=("01/03/2026", "15/04/2026")),
            str(slip_id): slip_pdf("March 2026", "60,000.00", "5,000.00", "55,000.00"),
        }
        posted = {}

        class Response:
            def __init__(self, status_code, payload=None, content=b""):
                self.status_code, self._payload, self.content = status_code, payload, content

            def json(self):
                return self._payload

        class Client:
            def __init__(self, timeout=None):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return None

            async def get(self, url):
                if url.endswith(f"/api/documents?applicationId={application_id}"):
                    return Response(200, [
                        {"id": str(statement_id), "documentType": "BANK_STATEMENTS", "fileName": "statement.pdf"},
                        {"id": str(slip_id), "documentType": "SALARY_SLIPS", "fileName": "slip.pdf"},
                        {"id": str(pan_id), "documentType": "PAN", "fileName": "pan.pdf"},
                    ])
                for document_id, content in files.items():
                    if url.endswith(f"/api/documents/{document_id}/content"):
                        return Response(200, content=content)
                return Response(404)

            async def post(self, url, json=None, headers=None):
                document_id = url.split("/api/documents/")[1].split("/")[0]
                posted[document_id] = json
                return Response(201, {"id": str(uuid4()), **json})

        with patch("main.httpx.AsyncClient", Client):
            response = TestClient(main.app).post(f"/api/intelligence/applications/{application_id}/financial-checks")

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["documentsAnalyzed"], 2)
        self.assertEqual(response.json()["documentsFlagged"], 1)
        self.assertEqual(set(posted), {str(statement_id), str(slip_id)})
        self.assertEqual(posted[str(slip_id)]["analysisMode"], "LOCAL_RULES")
        self.assertIn("SALARY_CREDIT_NOT_FOUND", posted[str(slip_id)]["findingCodes"])


class DocumentPreviewTests(unittest.TestCase):
    def test_renders_page_count_and_png_pages(self):
        document_id = uuid4()
        content = statement_pdf(MARCH_ROWS, opening="10,000.00")

        class Response:
            def __init__(self, status_code, payload=None, body=b""):
                self.status_code, self._payload, self.content = status_code, payload, body

            def json(self):
                return self._payload

        class Client:
            def __init__(self, timeout=None):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return None

            async def get(self, url):
                if url.endswith(f"/api/documents/{document_id}"):
                    return Response(200, {"fileName": "statement.pdf"})
                if url.endswith(f"/api/documents/{document_id}/content"):
                    return Response(200, body=content)
                return Response(404)

        main._preview_cache.clear()
        with patch("main.httpx.AsyncClient", Client):
            client = TestClient(main.app)
            info = client.get(f"/api/intelligence/documents/{document_id}/preview")
            image = client.get(f"/api/intelligence/documents/{document_id}/preview/1")
            missing = client.get(f"/api/intelligence/documents/{document_id}/preview/2")

        self.assertEqual(info.json(), {"pages": 1})
        self.assertEqual(image.headers["content-type"], "image/png")
        self.assertTrue(image.content.startswith(b"\x89PNG"))
        self.assertEqual(missing.status_code, 404)


class FormattingTests(unittest.TestCase):
    def test_indian_rupee_grouping(self):
        self.assertEqual(fc.format_inr(1234567.5), "₹12,34,567.50")
        self.assertEqual(fc.format_inr(999), "₹999.00")


if __name__ == "__main__":
    unittest.main()
