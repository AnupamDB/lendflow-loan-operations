import base64
import json as jsonlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import fitz
import groq
import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient

import main


class FakeResponse:
    def __init__(self, status_code, payload=None, content=b""):
        self.status_code = status_code
        self._payload = payload
        self.content = content

    def json(self):
        return self._payload


class FakeAsyncClient:
    document_id = None
    document_type = "BANK_STATEMENTS"
    pdf_bytes = b""
    audit_request = None

    def __init__(self, timeout=None):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def get(self, url):
        if url.endswith(f"/api/documents/{self.document_id}"):
            return FakeResponse(200, {
                "id": str(self.document_id),
                "documentType": self.document_type,
                "fileName": "statement.pdf",
                "applicantName": "Borrower Name",
            })
        if url.endswith(f"/api/documents/{self.document_id}/content"):
            return FakeResponse(200, content=self.pdf_bytes)
        return FakeResponse(404)

    async def post(self, url, headers=None, json=None):
        if url.endswith(f"/api/documents/{self.document_id}/screenings"):
            type(self).audit_request = json
            return FakeResponse(201, {
                "id": "screening-event",
                **json,
                "employeeReviewStatus": "PENDING",
                "createdAt": "2026-01-01T00:00:00Z",
            })
        return FakeResponse(404)


class FakeGroqError(groq.APIStatusError):
    def __init__(self, status_code):
        request = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
        super().__init__("provider error", response=httpx.Response(status_code, request=request), body=None)


class FakeGroqClient:
    """Stands in for groq.AsyncGroq; records the request that would be sent to Groq."""
    request = None
    status = 200

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    @property
    def chat(self):
        return SimpleNamespace(completions=SimpleNamespace(create=self.create))

    async def create(self, **kwargs):
        type(self).request = kwargs
        if self.status != 200:
            raise FakeGroqError(self.status)
        content = jsonlib.dumps({
            "suspicious": True,
            "severity": "MEDIUM",
            "findings": ["POSSIBLE_DUPLICATE_TRANSACTION"],
            "evidencePages": [1],
            "legibility": "CLEAR",
        })
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


class DocumentScreeningTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        self.document_id = uuid4()
        FakeAsyncClient.document_id = self.document_id
        FakeAsyncClient.document_type = "BANK_STATEMENTS"
        FakeAsyncClient.audit_request = None
        FakeGroqClient.request = None
        FakeGroqClient.status = 200
        main.GROQ_API_KEY = "test-key"
        self.groq_patch = patch("main.get_groq_client", FakeGroqClient)
        self.groq_patch.start()

        with fitz.open() as document:
            page = document.new_page()
            page.insert_text((72, 72), "Sensitive source PDF")
            FakeAsyncClient.pdf_bytes = document.tobytes()

    def tearDown(self):
        self.groq_patch.stop()
        main.GROQ_API_KEY = ""

    def test_only_bank_statements_and_salary_slips_can_be_screened(self):
        FakeAsyncClient.document_type = "PROPERTY_VALUATION"
        with patch("main.httpx.AsyncClient", FakeAsyncClient):
            response = self.client.post(f"/api/intelligence/documents/{self.document_id}/screen")

        self.assertEqual(response.status_code, 400)
        self.assertIsNone(FakeGroqClient.request)

    def test_sends_redacted_page_and_saves_human_review_suggestion(self):
        safe_page = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII="
        )
        with (
            patch("main.httpx.AsyncClient", FakeAsyncClient),
            patch("main.render_redacted_financial_pages", return_value=([("image/png", safe_page)], 1)),
        ):
            response = self.client.post(f"/api/intelligence/documents/{self.document_id}/screen")

        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["suspicious"])
        self.assertEqual(response.json()["severity"], "MEDIUM")
        self.assertTrue(FakeAsyncClient.audit_request["redactionApplied"])
        self.assertNotIn("Borrower Name", str(FakeGroqClient.request))
        self.assertNotIn(FakeAsyncClient.pdf_bytes, str(FakeGroqClient.request).encode())
        self.assertEqual(FakeGroqClient.request["model"], main.GROQ_MODEL)
        self.assertEqual(FakeGroqClient.request["response_format"], {"type": "json_object"})
        self.assertEqual(FakeGroqClient.request["reasoning_effort"], "none")
        self.assertEqual(FakeAsyncClient.audit_request["provider"], "Groq")
        content = FakeGroqClient.request["messages"][1]["content"]
        image_item = next(item for item in content if item.get("type") == "image_url")
        sent_image = image_item["image_url"]["url"].split(",", 1)[1]
        self.assertEqual(base64.b64decode(sent_image), safe_page)
        self.assertNotEqual(base64.b64decode(sent_image), FakeAsyncClient.pdf_bytes)

    def test_redaction_keeps_only_financial_labels_dates_and_short_amounts(self):
        words = [
            (10, 10, 50, 20, "Account", 0, 0, 0),
            (55, 10, 120, 20, "123456789012", 0, 0, 1),
            (10, 28, 70, 38, "9876543210", 0, 1, 0),
            (10, 60, 35, 70, "Credit", 0, 2, 0),
            (40, 60, 70, 70, "2,500.00", 0, 2, 1),
            (80, 60, 120, 70, "05/04/2026", 0, 2, 2),
            (130, 60, 180, 70, "Ananya", 0, 2, 3),
        ]

        redacted = main.redact_financial_words(words)

        self.assertEqual([word[4] for word in redacted], ["Credit", "2,500.00", "05/04/2026"])

    def test_missing_local_ocr_fails_closed(self):
        with patch.object(main, "extract_ocr_words", side_effect=HTTPException(503, "OCR unavailable")):
            with self.assertRaises(HTTPException) as raised:
                main.render_redacted_financial_pages(FakeAsyncClient.pdf_bytes, "statement.pdf")

        self.assertEqual(raised.exception.status_code, 503)

    def test_provider_http_error_is_visible_and_not_a_success_result(self):
        FakeGroqClient.status = 429
        with (
            patch("main.httpx.AsyncClient", FakeAsyncClient),
            patch("main.render_redacted_financial_pages", return_value=([("image/png", b"redacted")], 1)),
        ):
            response = self.client.post(f"/api/intelligence/documents/{self.document_id}/screen")

        self.assertEqual(response.status_code, 502)
        self.assertIn("HTTP 429", response.json()["detail"])
        self.assertIsNone(FakeAsyncClient.audit_request)

    def test_documents_over_page_limit_are_rejected(self):
        with fitz.open() as document:
            for _ in range(main.MAX_SCREENING_PAGES + 1):
                document.new_page()
            with patch.object(main, "extract_ocr_words", return_value=[]):
                with self.assertRaises(HTTPException) as raised:
                    main.render_redacted_financial_pages(document.tobytes(), "long.pdf")

        self.assertEqual(raised.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
