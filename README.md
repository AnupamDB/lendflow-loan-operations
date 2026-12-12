# Digital Loan Platform

A microservices MVP for home, personal, and business loan applications.

## Services

| Service | Port | Responsibility |
|---|---:|---|
| React frontend | 5173 | Bank employee loan operations portal |
| API gateway | 8080 | Routes requests to backend services |
| Application service | 8081 | Loan products, applications, lifecycle status |
| Document service | 8082 | Document upload and document metadata |
| Assessment service | 8083 | Spring-based eligibility and risk assessment |
| Intelligence service | 8084 | Python/FastAPI assessment rules and hosted Qwen document screening |

## Run locally

Prerequisites:

- Java 21
- Maven 3.9+
- Node.js 20+
- Python 3.12+
- The intelligence-service Python dependencies for local OCR/redaction (`pip install -r requirements.txt`)

Start local infrastructure (the single Kafka broker is for development, not high availability):

```powershell
docker compose up -d postgres kafka zookeeper minio
```

Build Java services:

```powershell
mvn clean package
```

Run services in separate terminals:

```powershell
mvn -pl gateway-service spring-boot:run
mvn -pl application-service spring-boot:run
mvn -pl document-service spring-boot:run
mvn -pl assessment-service spring-boot:run
```

Run intelligence:

```powershell
cd intelligence-service
python -m venv .venv
.\\.venv\\Scripts\\activate
pip install -r requirements.txt
uvicorn main:app --port 8084 --reload
```

The intelligence service loads `HF_TOKEN`, `HF_MODEL`, and `HF_CHAT_COMPLETIONS_URL` from the project-root `.env` file (`NEWPROJ/.env`) when it starts. Keep this file local and uncommitted; never put the token in the frontend or share it. The service uses Hugging Face Inference Providers, routed to Featherless AI. Restart the intelligence service after changing `.env`; `GET /api/intelligence/document-screening/status` reports whether screening is configured without returning the token.

Run the employee portal:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The workspace supports loan intake, a searchable application queue, applicant and loan details, multiple bank-statement and salary-slip uploads, manual document review, replacement requests with issue messages, downloadable files, and application/document review history. Financial document screening results appear in a separate dashboard with employee confirmation or correction.

## API examples

Create an application:

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8081/api/applications `
  -ContentType "application/json" `
  -Body '{"loanType":"PERSONAL","applicantName":"Ananya Rao","requestedAmount":500000,"tenureMonths":36}'
```

Assess risk:

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8083/api/assessments `
  -ContentType "application/json" `
  -Body '{"applicationId":"00000000-0000-0000-0000-000000000001","requestedAmount":500000,"tenureMonths":36,"monthlyIncome":50000,"creditScore":720}'
```

## Employee application and document workflow

The employee portal supports home, personal, and business loan case files with tailored document checklists:

- Personal loans: identity, income, bank statements, and salaried or self-employed supporting documents.
- Home loans: identity and income documents, property papers, and optional valuation.
- Business loans: identity, bank statements, registration, financial statements, and GST returns where applicable.

Each loan application is the case file: it groups the applicant and loan details, requested documents, reviews, issues, status updates, and history. Document uploads and employee review decisions automatically synchronize the application status: the case remains in `DOCUMENTS_PENDING` while required documents are missing or awaiting approval; it moves to `UNDER_REVIEW` when every required document is approved; and replacement/rejection requests raise `actionRequired`. Optional documents do not block progress. Automatic tracking never approves or rejects the loan. Employees can manually correct the status; that override remains until a required document's workflow state changes, at which point automatic tracking resumes. Final loan statuses (`APPROVED`/`REJECTED`) are never changed by document events.

### Kafka document workflow

Document service writes each workflow snapshot to its database outbox in the same transaction as the document upload or review. A scheduled publisher sends pending outbox rows to `loan.document.workflow.changed`; the application service consumes them and maintains a per-document versioned projection before recalculating the application status. The HTTP upload/review request does not wait for Kafka or the application service, so status changes are eventually consistent and catch up after an outage.

The producer waits for broker acknowledgements (`acks=all`), enables idempotent publishing, and retries failed sends through the durable outbox with capped exponential backoff. The consumer disables auto-commit and commits each record only after successful processing. Failed records are retried with exponential backoff and then published to `loan.document.workflow.changed.DLT`; inspect and replay dead-letter records operationally after correcting their cause. Event payloads contain document IDs, types, statuses, and versions only—not filenames, applicant data, or file contents. Replays and duplicate delivery are safe: the application service merges each document independently by version.

Both topics are created with three partitions. The included Docker Compose Kafka broker has replication factor one and no broker redundancy; it is suitable only for local development. Production requires a secured multi-broker Kafka cluster, replication and ISR settings matched to the cluster, monitoring/alerting for outbox age and DLT volume, and an operational DLT replay procedure. Set `KAFKA_BOOTSTRAP_SERVERS` when Kafka is not available at `localhost:9092`.

Employees create an application on the applicant's behalf, upload documents, review each document, request a replacement with a reason, and manually correct status when needed. The activity feed identifies system, automatic, and employee updates. The queue, document state, and audit history refresh every 10 seconds. This MVP does not yet include case assignment, staff roles, or service-level tracking.

Hosted Qwen screening is restricted in both the UI and API to `BANK_STATEMENTS` and `SALARY_SLIPS`. Before any provider request, the intelligence service uses the locally installed RapidOCR runtime to rebuild each page from a conservative allowlist of financial labels, dates, and short amounts. OCR tokens outside the allowlist and the original page pixels are excluded; rows with sensitive labels are omitted. OCR can misrecognize content, so this is not a guarantee of complete PII removal. If local OCR is unavailable or any page has no verifiable financial content, screening fails closed and the employee must use manual review. Install the intelligence-service dependencies and restart the service; the screening status endpoint reports local redaction readiness.

The model may flag possible duplicate transactions, irregular income, unexplained large transactions, statement-period gaps, salary variation, arithmetic mismatches, inconsistent periods, or content it cannot verify. Findings include severity and evidence page numbers, but no free-text model explanation or exact values are stored. These are preliminary suggestions, not fraud determinations or credit decisions; employees must review, confirm, or mark a concern not suspicious. Screening never changes document or application status. Multiple files can be uploaded for both supported categories, and each file is screened separately. All required files of a document type must be approved before automatic application tracking advances.

The redaction is a local allowlist, not a guarantee that every OCR error or sensitive value is detected. Derived financial dates and amounts are still sent to Hugging Face Inference Providers / Featherless AI. Review provider privacy, retention, residency, and regulatory terms before using real borrower documents; hosted screening also requires `HF_TOKEN`. Continue with manual/private review whenever redaction or interpretation is uncertain. This development MVP does not yet include employee authentication, authorization, encryption at rest, or production-grade document protection; do not use real identity or financial documents until those controls are implemented.

Useful endpoints:

```text
GET   /api/applications/{id}/updates
GET   /api/documents?applicationId={id}
POST  /api/documents                         multipart: applicationId, documentType, file
GET   /api/documents/{documentId}/content
GET   /api/documents/{documentId}/reviews
PATCH /api/documents/{documentId}/review     JSON: {"status":"NEEDS_REUPLOAD","issue":"Upload a clearer copy","reviewMode":"MANUAL_PRIVATE"}
PUT   /api/applications/{id}/status?status=UNDER_REVIEW&actionRequired=true&message=Please%20upload%20a%20clearer%20copy
GET   /api/intelligence/document-screening/status
POST  /api/intelligence/documents/{documentId}/screen   bank statements and salary slips only; local redaction required
GET   /api/documents/{documentId}/screenings
GET   /api/documents/screening-findings
PATCH /api/documents/{documentId}/screenings/{eventId}/review  JSON: {"status":"CONFIRMED","note":"Reviewed with applicant"}
```

For local development, application and document metadata can use PostgreSQL by setting `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`, and `SPRING_DATASOURCE_PASSWORD` before starting those services. Uploaded files currently use the local `uploads/` directory; MinIO integration, employee authentication/authorization, encryption, and malware scanning are not yet configured. The employee portal and file download/screening endpoints are not access-controlled. Do not use real identity or financial documents until those production controls are implemented.
